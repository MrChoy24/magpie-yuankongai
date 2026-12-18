import { randomUUID } from "node:crypto"
import { browserLogin } from "./browser-login.mjs"
import { fetchUserInfo, readCredential } from "./account.mjs"
import { buildChatEnvelopeHeaders, invalidateEnvelopeKey } from "./chat-envelope.mjs"
import { configureProvider } from "../hooks/config.mjs"
import { extractAccessToken, MANUAL_PROMPTS } from "../manual-token.mjs"
import {
  API_BASE,
  AGENT_BASE,
  LOGIN_URL,
  MODEL_ID,
  modelsTable,
  PROVIDER,
  PROVIDER_NAME,
  PROVIDER_WEBSITE,
  WEB_BASE,
} from "./context.mjs"

function errorResponse(status, code, message) {
  return new Response(JSON.stringify({ error: { type: "upstream_error", code, message } }), {
    status,
    headers: { "content-type": "application/json" },
  })
}

export function configHook() {
  return async (providerConfig) => {
    configureProvider(providerConfig, {
      id: PROVIDER,
      name: PROVIDER_NAME,
      website: PROVIDER_WEBSITE,
      api: API_BASE,
      models: modelsTable(),
    })
  }
}

export function modelsHook() {
  return async () => {
    const entries = {}
    for (const [id, model] of Object.entries(modelsTable())) {
      entries[id] = {
        id,
        name: model.name,
        apiId: id,
        api: { id, url: API_BASE, npm: "@ai-sdk/openai-compatible" },
        status: "active",
        capabilities: {
          reasoning: model.reasoning,
          attachment: model.attachment,
          toolcall: model.tool_call,
          input: { text: true, image: true, audio: false, video: false, pdf: false },
          output: { text: true },
        },
        limit: model.limit,
      }
    }
    return entries
  }
}

async function verifyToken(token, { signal } = {}) {
  const result = await fetchUserInfo({ accessToken: token }, { signal })
  if (!result.ok) return { ok: false, retryable: result.reason !== "auth", message: result.error }
  return {
    ok: true,
    account: result.data,
    metadata: { userId: String(result.data.id ?? result.data.user_id ?? ""), email: String(result.data.email ?? "") },
  }
}

export function methodsHook() {
  return [
    {
      type: "api",
      label: "输入 Token / Cookie / 网址（推荐）",
      prompts: MANUAL_PROMPTS,
      authorize: async (inputs, { signal } = {}) => {
        const token = extractAccessToken(inputs?.loginInput ?? inputs?.token)
        if (!token) return { type: "failed", error: "没找到 access_token，请粘贴登录后的完整网址、Cookie 或 token。" }
        const verification = await verifyToken(token, { signal })
        if (!verification.ok) return { type: "failed", error: verification.message }
        return {
          type: "success",
          key: token,
          access: token,
          accountId: String(verification.metadata?.email || verification.metadata?.userId || PROVIDER_NAME),
          metadata: verification.metadata,
        }
      },
    },
    {
      type: "oauth",
      label: "浏览器登录",
      authorize: async () => ({
        url: LOGIN_URL,
        method: "auto",
        opened: true,
        instructions: `在弹出的浏览器里登录 ${PROVIDER_NAME}。登录成功后窗口会自动关闭。`,
        async callback(_value, { signal } = {}) {
          const result = await browserLogin({ url: LOGIN_URL, verifyToken, signal })
          if (result.type !== "success") return { type: "failed", error: result.error }
          return {
            type: "success",
            access: result.access,
            accountId: String(result.metadata?.email || result.metadata?.userId || PROVIDER_NAME),
            metadata: result.metadata,
          }
        },
      }),
    },
  ]
}

export function usageHook({ fetchImpl = fetch } = {}) {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.accessToken) return { error: `未登录 ${PROVIDER_NAME}` }
    const result = await fetchUserInfo(credential, { fetchImpl })
    if (!result.ok) return { error: result.error }
    const data = result.data
    const remaining = Number(data.remaining_points ?? 0)
    const total = Math.max(1, Number(data.available_points ?? remaining))
    const used = Math.min(100, Math.max(0, ((total - remaining) / total) * 100))
    return {
      plan: data.is_vip ? "VIP" : "免费",
      user: String(data.email || data.name || ""),
      windows: [
        {
          name: "积分",
          used,
          limit: total,
          amount: Math.max(0, total - remaining),
          unit: "积分",
          display: `剩余 ${remaining} 积分`,
        },
      ],
    }
  }
}

export function parseEvents(text) {
  let content = ""
  let reasoning = ""
  let snapshot = ""
  let error = null
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === "[DONE]") continue
    let event
    try {
      event = JSON.parse(payload)
    } catch {
      continue
    }
    if (event.type === "llm_message") {
      if (typeof event.content === "string") content = event.content
      if (typeof event.thinking_content === "string") reasoning = event.thinking_content
    }
    if (event.type === "turn_snapshot" && typeof event.content === "string") snapshot = event.content
    if (event.type === "error" || event.type === "failed") error = event
  }
  return { content: snapshot || content, reasoning, error }
}

function openAiPayload(model, content, reasoning) {
  const message = { role: "assistant", content }
  if (reasoning) message.reasoning_content = reasoning
  return { model, choices: [{ index: 0, message, finish_reason: "stop" }] }
}

function messageTextAndImages(message) {
  const texts = []
  const images = []
  if (typeof message?.content === "string") {
    const trimmed = message.content.trim()
    if (trimmed) texts.push(trimmed)
  } else if (Array.isArray(message?.content)) {
    for (const part of message.content) {
      if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
        texts.push(part.text.trim())
      } else if (part?.type === "image_url") {
        const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
        if (url) images.push(String(url))
      }
    }
  }
  return { text: texts.join("\n").trim(), images }
}

// 保留 system / assistant / user 多轮上下文；单轮纯用户消息保持原始纯文本透传
export function extractPromptAndImages(messages) {
  const turns = []
  const images = []
  let hasContextRoles = false
  let userCount = 0

  for (const message of messages) {
    const role = String(message?.role ?? "").toLowerCase()
    const { text, images: msgImages } = messageTextAndImages(message)
    if (role === "user" && msgImages.length > 0) images.push(...msgImages)
    if (!text) continue
    if (role === "system" || role === "developer") {
      hasContextRoles = true
      turns.push({ label: "System", text })
    } else if (role === "assistant") {
      hasContextRoles = true
      turns.push({ label: "Assistant", text })
    } else if (role === "user") {
      userCount += 1
      turns.push({ label: "User", text })
    }
  }

  if (turns.length === 0) return { prompt: "", images }
  if (!hasContextRoles && userCount === 1 && turns.length === 1) {
    return { prompt: turns[0].text, images }
  }
  const prompt = turns.map((turn) => `[${turn.label}]\n${turn.text}`).join("\n\n")
  return { prompt, images }
}

const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
}

function extensionForMime(mimeType) {
  const normalized = String(mimeType ?? "").split(";")[0].trim().toLowerCase()
  return MIME_TO_EXT[normalized] ?? "png"
}

export function parseImageDataUrl(url) {
  if (!String(url ?? "").startsWith("data:")) return null
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url)
  if (!match) return null
  const mimeType = (match[1] || "image/png").trim().toLowerCase()
  const buffer = match[2]
    ? Buffer.from(match[3] ?? "", "base64")
    : Buffer.from(decodeURIComponent(match[3] ?? ""), "utf8")
  return { buffer, mimeType, ext: extensionForMime(mimeType) }
}

async function resolveImageBinary(url, { fetchImpl = fetch, signal } = {}) {
  const parsed = parseImageDataUrl(url)
  if (parsed) return parsed
  if (/^https?:\/\//i.test(String(url ?? ""))) {
    const res = await fetchImpl(url, { signal })
    if (!res.ok) throw new Error(`下载远程图片失败：HTTP ${res.status}`)
    const mimeType = (res.headers.get("content-type") || "image/png").split(";")[0].trim().toLowerCase()
    const buffer = Buffer.from(await res.arrayBuffer())
    return { buffer, mimeType, ext: extensionForMime(mimeType) }
  }
  throw new Error(`不支持的图片地址格式：${String(url).slice(0, 60)}`)
}

export async function uploadImages({ credential, sessionId, images, signal, fetchImpl = fetch }) {
  const uploads = images.map(async (url, index) => {
    const { buffer, mimeType, ext } = await resolveImageBinary(url, { fetchImpl, signal })
    const form = new FormData()
    form.append("uid", credential.userId)
    form.append("access_token", credential.accessToken)
    form.append("files", new Blob([buffer], { type: mimeType }), `image-${index}.${ext}`)
    const response = await fetchImpl(`${AGENT_BASE}/sessions/${encodeURIComponent(sessionId)}/files`, {
      method: "POST",
      body: form,
      signal,
    })
    const text = await response.text()
    let payload = null
    try {
      payload = JSON.parse(text)
    } catch {}
    const fileId = payload?.data?.files?.[0]?.file_id
    if (!fileId) throw new Error(`图片上传失败：${text.slice(0, 200)}`)
    return fileId
  })
  return (await Promise.all(uploads)).filter(Boolean)
}

const encoder = new TextEncoder()

function sseChunk(model, delta, finishReason = null) {
  return `data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
}

export function streamEvents(eventsResponse, model, signal) {
  const reader = eventsResponse.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let contentSent = false
  let reasoningSent = false
  let finished = false
  return new Response(
    new ReadableStream({
      async start(controller) {
        const send = (delta, finishReason = null) => {
          if (finished) return
          controller.enqueue(encoder.encode(sseChunk(model, delta, finishReason)))
        }
        const finish = () => {
          if (finished) return
          send({}, "stop")
          finished = true
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        }
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let index
            while ((index = buffer.indexOf("\n")) >= 0) {
              const line = buffer.slice(0, index).replace(/\r$/, "")
              buffer = buffer.slice(index + 1)
              if (!line.startsWith("data:")) continue
              const payload = line.slice(5).trim()
              if (!payload || payload === "[DONE]") continue
              let event
              try {
                event = JSON.parse(payload)
              } catch {
                continue
              }
              if (event.type === "llm_thinking_token" && typeof event.content === "string") {
                reasoningSent = true
                send({ reasoning_content: event.content })
              } else if (event.type === "llm_token" && typeof event.content === "string") {
                contentSent = true
                send({ content: event.content })
              } else if (event.type === "llm_message") {
                if (!reasoningSent && typeof event.thinking_content === "string" && event.thinking_content) {
                  reasoningSent = true
                  send({ reasoning_content: event.thinking_content })
                }
                if (!contentSent && typeof event.content === "string" && event.content) {
                  contentSent = true
                  send({ content: event.content })
                }
              } else if (event.type === "final_response" && !contentSent && typeof event.content === "string") {
                contentSent = true
                send({ content: event.content })
              } else if (event.type === "error" || event.type === "failed") {
                send({ content: `\n[${PROVIDER_NAME} 错误] ${String(event.message ?? event.msg ?? "任务失败")}` })
                finish()
              } else if (event.type === "done") {
                finish()
              }
            }
          }
          finish()
        } catch (error) {
          if (signal?.aborted) {
            try {
              controller.error(error)
            } catch {}
            return
          }
          try {
            send({ content: `\n[${PROVIDER_NAME} 错误] ${String(error?.message ?? error)}` })
            finish()
          } catch {}
        } finally {
          try {
            reader.releaseLock()
          } catch {}
        }
      },
      cancel() {
        reader.cancel().catch(() => {})
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } },
  )
}

function isAuthError(status, payload) {
  return status === 401 || status === 403 || payload?.code === 10005
}

export function loaderHook({ fetchImpl = fetch } = {}) {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.accessToken || !credential.userId) return {}
    return {
      baseURL: API_BASE,
      apiKey: "placeholder",
      fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (!/\/chat\/completions\b/.test(url)) return fetchImpl(input, init)
        let body = null
        try {
          body = JSON.parse(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body))
        } catch {
          return errorResponse(400, "invalid_request", "请求体不是合法 JSON")
        }
        const messages = Array.isArray(body?.messages) ? body.messages : []
        const { prompt, images } = extractPromptAndImages(messages)
        if (!prompt && images.length === 0) return errorResponse(400, "empty_message", "messages 里没有可用消息")

        const sessionForm = new URLSearchParams({
          uid: credential.userId,
          access_token: credential.accessToken,
          title: (prompt || "图片").slice(0, 30),
          selected_items: "[]",
        })
        const sessionResponse = await fetchImpl(`${AGENT_BASE}/sessions`, {
          method: "POST",
          body: sessionForm,
          signal: init?.signal,
        })
        const sessionText = await sessionResponse.text()
        let sessionPayload = null
        try {
          sessionPayload = JSON.parse(sessionText)
        } catch {}
        const sessionId = sessionPayload?.data?.session_id
        if (!sessionResponse.ok || !sessionId) {
          const authFailed = isAuthError(sessionResponse.status, sessionPayload)
          return errorResponse(
            authFailed ? 401 : 502,
            authFailed ? "e2sci_auth_failed" : "e2sci_session_failed",
            `${PROVIDER_NAME} 创建会话失败：${sessionText.slice(0, 300)}`,
          )
        }

        let fileIds = []
        if (images.length > 0) {
          try {
            fileIds = await uploadImages({ credential, sessionId, images, signal: init?.signal, fetchImpl })
          } catch (error) {
            return errorResponse(502, "image_upload_failed", String(error?.message ?? error))
          }
        }

        const buildTurnForm = () => {
          const form = new FormData()
          form.set("uid", credential.userId)
          form.set("access_token", credential.accessToken)
          form.set("client_type", "PC")
          form.set("language", "zh_CN")
          form.set("timestamp", String(Date.now()))
          form.set("message", prompt || "请分析这张图片")
          form.set("idempotency_key", randomUUID())
          form.set("reasoning_effort", ["low", "high", "max"].includes(body.reasoning_effort) ? body.reasoning_effort : "max")
          if (fileIds.length > 0) form.set("input_file_ids", JSON.stringify(fileIds))
          return form
        }

        const sendTurn = async (form, headers) => {
          form.set("timestamp", String(Date.now()))
          const res = await fetchImpl(`${AGENT_BASE}/v1/sessions/${encodeURIComponent(sessionId)}/turns`, {
            method: "POST",
            body: form,
            headers,
            signal: init?.signal,
          })
          const text = await res.text()
          let payload = null
          try {
            payload = JSON.parse(text)
          } catch {}
          return { res, text, payload }
        }

        const turnForm = buildTurnForm()
        let envelopeHeaders
        try {
          envelopeHeaders = await buildChatEnvelopeHeaders({
            agentBase: AGENT_BASE,
            sessionId,
            form: turnForm,
            signal: init?.signal,
            fetchImpl,
          })
        } catch (error) {
          return errorResponse(502, "e2sci_envelope_failed", `${PROVIDER_NAME} 生成对话信封失败：${String(error?.message ?? error)}`)
        }

        let { res: turnResponse, text: turnText, payload: turnPayload } = await sendTurn(turnForm, envelopeHeaders)
        const errCode = String(turnPayload?.data?.error_code ?? "")
        if (
          (!turnResponse.ok || !turnPayload?.data?.events_url) &&
          (errCode === "ChatEnvelopeMissing" ||
            errCode === "ChatEnvelopeUnavailable" ||
            errCode === "ChatTimestampExpired" ||
            errCode === "ChatNonceReplay")
        ) {
          if (errCode === "ChatEnvelopeMissing" || errCode === "ChatEnvelopeUnavailable") {
            invalidateEnvelopeKey(AGENT_BASE, envelopeHeaders.get("X-Chat-Envelope-Key-Id"))
          }
          try {
            const retryHeaders = await buildChatEnvelopeHeaders({
              agentBase: AGENT_BASE,
              sessionId,
              form: turnForm,
              signal: init?.signal,
              fetchImpl,
              required: true,
            })
            const retried = await sendTurn(turnForm, retryHeaders)
            turnResponse = retried.res
            turnText = retried.text
            turnPayload = retried.payload
          } catch {}
        }

        const turn = turnPayload?.data
        if (!turnResponse.ok || !turn?.events_url) {
          const authFailed = isAuthError(turnResponse.status, turnPayload)
          return errorResponse(
            authFailed ? 401 : 502,
            authFailed ? "e2sci_auth_failed" : "e2sci_failed",
            `${PROVIDER_NAME} 创建任务失败：${turnText.slice(0, 300)}`,
          )
        }
        const eventsUrl = String(turn.events_url).startsWith("http") ? turn.events_url : `${WEB_BASE}${turn.events_url}`
        const eventsResponse = await fetchImpl(
          `${eventsUrl}?uid=${encodeURIComponent(credential.userId)}&access_token=${encodeURIComponent(credential.accessToken)}`,
          {
            headers: { accept: "text/event-stream" },
            signal: init?.signal,
          },
        )
        if (!eventsResponse.ok) {
          const text = await eventsResponse.text().catch(() => "")
          const authFailed = eventsResponse.status === 401 || eventsResponse.status === 403
          return errorResponse(
            authFailed ? 401 : 502,
            authFailed ? "e2sci_auth_failed" : "e2sci_events_failed",
            `${PROVIDER_NAME} 事件流失败：HTTP ${eventsResponse.status}${text ? ` ${text.slice(0, 200)}` : ""}`,
          )
        }
        const model = String(body.model || MODEL_ID)
        if (body.stream === true && eventsResponse.body) return streamEvents(eventsResponse, model, init?.signal)
        const eventsText = await eventsResponse.text()
        const result = parseEvents(eventsText)
        if (result.error) {
          return errorResponse(502, "e2sci_error", String(result.error.message ?? result.error.msg ?? `${PROVIDER_NAME} 任务失败`))
        }
        if (body.stream === true) {
          const frames = []
          if (result.reasoning) {
            frames.push(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { reasoning_content: result.reasoning } }] })}\n\n`)
          }
          frames.push(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { content: result.content }, finish_reason: "stop" }] })}\n\n`)
          frames.push("data: [DONE]\n\n")
          return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } })
        }
        return new Response(JSON.stringify(openAiPayload(model, result.content, result.reasoning)), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    }
  }
}
