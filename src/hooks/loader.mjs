import { readCredential } from "../account.mjs"
import { MODEL_BASE, PROVIDER, PROVIDER_NAME } from "../context.mjs"
import { noteCandidateQuota, noteCandidateSuccess, orderedCandidates } from "../credential-pool.mjs"
import { getOrLoginPasswordToken, passwordCredential } from "../password-login.mjs"

function errorResponse(status, code, message) {
  return new Response(JSON.stringify({ error: { type: "upstream_error", code, message } }), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function mergeToolCalls(accumulator, deltas) {
  if (!Array.isArray(deltas)) return
  for (const delta of deltas) {
    const idx = Number.isInteger(delta?.index) ? delta.index : accumulator.length
    let entry = accumulator.find((item) => item._index === idx)
    if (!entry) {
      entry = {
        _index: idx,
        id: "",
        type: "function",
        function: { name: "", arguments: "" },
      }
      accumulator.push(entry)
    }
    if (typeof delta?.id === "string" && delta.id) entry.id = delta.id
    if (typeof delta?.type === "string" && delta.type) entry.type = delta.type
    if (typeof delta?.function?.name === "string" && delta.function.name) {
      entry.function.name += delta.function.name
    }
    if (typeof delta?.function?.arguments === "string") {
      entry.function.arguments += delta.function.arguments
    }
  }
}

export function parseSseMessage(text) {
  const content = []
  const reasoning = []
  const toolCalls = []
  let model = ""
  let finishReason = ""
  let usage = null
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === "[DONE]") continue
    let parsed
    try {
      parsed = JSON.parse(payload)
    } catch {
      continue
    }
    if (parsed.error) return { error: parsed.error }
    model ||= parsed.model ?? ""
    const choice = parsed.choices?.[0]
    const delta = choice?.delta ?? {}
    if (typeof delta.content === "string") content.push(delta.content)
    if (typeof delta.reasoning_content === "string") reasoning.push(delta.reasoning_content)
    if (typeof delta.reasoning === "string") reasoning.push(delta.reasoning)
    if (Array.isArray(delta.tool_calls)) mergeToolCalls(toolCalls, delta.tool_calls)
    if (choice?.finish_reason) finishReason = choice.finish_reason
    if (parsed.usage) usage = parsed.usage
  }
  const message = { role: "assistant", content: content.join("") }
  if (reasoning.length > 0) message.reasoning_content = reasoning.join("")
  if (toolCalls.length > 0) {
    toolCalls.sort((a, b) => a._index - b._index)
    message.tool_calls = toolCalls.map(({ _index, ...rest }) => rest)
  }
  return {
    model,
    choices: [{ index: 0, message, finish_reason: finishReason || (toolCalls.length > 0 ? "tool_calls" : "stop") }],
    ...(usage ? { usage } : {}),
  }
}

function quotaFailure(status, text) {
  return status === 402 || status === 429 || /insufficient_quota|Insufficient quota|积分不足/i.test(text)
}

function authFailure(status, text) {
  return status === 401 || status === 403 || /invalid_api_key|unauthorized|token.*(?:expired|invalid)|登录态无效/i.test(text)
}

function buildUpstreamHeaders(baseHeaders, accessToken, userId) {
  const headers = new Headers(baseHeaders)
  headers.set("authorization", `Bearer ${accessToken}`)
  if (userId) headers.set("x-uid", userId)
  else headers.delete("x-uid")
  headers.set("content-type", "application/json")
  headers.delete("host")
  headers.delete("content-length")
  return headers
}

export function loaderHook({ fetchImpl = fetch, storePath } = {}) {
  return async (getAuth) => {
    const auth = await getAuth()
    const pc = passwordCredential(auth)
    const current = readCredential(auth)
    if (!pc.account && !current.accessToken) return {}

    return {
      baseURL: MODEL_BASE,
      apiKey: "placeholder",
      fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (!/\/chat\/completions\b/.test(url)) return fetchImpl(input, init)

        let wantsStream = false
        let body = init?.body
        if (typeof body === "string" || body instanceof Uint8Array) {
          const text = typeof body === "string" ? body : new TextDecoder().decode(body)
          try {
            const parsed = JSON.parse(text)
            wantsStream = parsed.stream === true
            if (parsed.stream !== true) parsed.stream = true
            body = JSON.stringify(parsed)
          } catch {}
        }

        const candidates = orderedCandidates(PROVIDER, auth, { storePath })
        let sawQuotaError = false
        let sawAuthError = false
        let lastQuotaText = ""
        let lastAuthText = ""

        const finishResponse = async (upstream, candidateKey) => {
          if (wantsStream) {
            noteCandidateSuccess(PROVIDER, candidateKey)
            return upstream
          }
          const text = await upstream.text()
          const message = parseSseMessage(text)
          if (message?.error) {
            const errMsg = String(message.error.message ?? "")
            if (/quota|积分不足/i.test(errMsg)) {
              sawQuotaError = true
              lastQuotaText = errMsg
              noteCandidateQuota(candidateKey)
              return null
            }
            if (/unauthorized|token|invalid_api_key/i.test(errMsg)) {
              sawAuthError = true
              lastAuthText = errMsg
              return null
            }
          }
          noteCandidateSuccess(PROVIDER, candidateKey)
          return new Response(JSON.stringify(message), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }

        for (const candidate of candidates) {
          let activeToken = candidate.accessToken
          if (candidate.isPasswordAccount) {
            const resolved = await getOrLoginPasswordToken(candidate.account, candidate.password, {
              savedToken: candidate.accessToken,
              signal: init?.signal,
              fetchImpl,
            })
            if (!resolved.ok || !resolved.accessToken) {
              sawAuthError = true
              lastAuthText = String(resolved.error ?? "密码登录失败")
              continue
            }
            activeToken = resolved.accessToken
          }

          let upstream = await fetchImpl(`${MODEL_BASE}/chat/completions`, {
            method: "POST",
            headers: buildUpstreamHeaders(init?.headers, activeToken, candidate.userId),
            body,
            signal: init?.signal,
          })

          if (!upstream.ok) {
            const text = await upstream.text()
            if (quotaFailure(upstream.status, text)) {
              sawQuotaError = true
              lastQuotaText = text
              noteCandidateQuota(candidate.key)
              continue
            }
            if (authFailure(upstream.status, text)) {
              if (candidate.isPasswordAccount) {
                const relogin = await getOrLoginPasswordToken(candidate.account, candidate.password, {
                  forceRefresh: true,
                  failedToken: activeToken,
                  signal: init?.signal,
                  fetchImpl,
                })
                if (relogin.ok && relogin.accessToken) {
                  activeToken = relogin.accessToken
                  upstream = await fetchImpl(`${MODEL_BASE}/chat/completions`, {
                    method: "POST",
                    headers: buildUpstreamHeaders(init?.headers, activeToken, candidate.userId),
                    body,
                    signal: init?.signal,
                  })
                  if (upstream.ok) {
                    const done = await finishResponse(upstream, candidate.key)
                    if (done) return done
                    continue
                  }
                  const retryText = await upstream.text()
                  if (quotaFailure(upstream.status, retryText)) {
                    sawQuotaError = true
                    lastQuotaText = retryText
                    noteCandidateQuota(candidate.key)
                    continue
                  }
                  if (authFailure(upstream.status, retryText)) {
                    sawAuthError = true
                    lastAuthText = retryText
                    continue
                  }
                  return errorResponse(upstream.status, "upstream_error", retryText.slice(0, 400) || `上游 HTTP ${upstream.status}`)
                }
                sawAuthError = true
                lastAuthText = String(relogin.error ?? text)
                continue
              }
              sawAuthError = true
              lastAuthText = text
              continue
            }
            return errorResponse(upstream.status, "upstream_error", text.slice(0, 400) || `上游 HTTP ${upstream.status}`)
          }

          const done = await finishResponse(upstream, candidate.key)
          if (done) return done
        }

        if (sawQuotaError) {
          return errorResponse(
            402,
            "quota_exceeded",
            `${PROVIDER_NAME} 积分不足，已尝试 ${candidates.length} 个账号。${lastQuotaText.slice(0, 120)}`,
          )
        }
        if (sawAuthError) {
          return errorResponse(
            401,
            "invalid_auth",
            `${PROVIDER_NAME} 登录态已失效或认证失败，已尝试 ${candidates.length} 个账号。${lastAuthText.slice(0, 120)}`,
          )
        }
        return errorResponse(502, "upstream_error", `${PROVIDER_NAME} 无可用凭证，请重新登录。`)
      },
    }
  }
}
