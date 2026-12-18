#!/usr/bin/env node
// 上游契约只读探活脚本（不消耗积分、不打印任何密钥或密码）
// 用法：
//   node scripts/probe-upstream.mjs            # 匿名只读探测端点连通性与接口契约
//   node scripts/probe-upstream.mjs --with-auth # 额外校验本机 plugin-auth.json 中已登录凭证是否仍有效

import { readFileSync } from "node:fs"
import { createPublicKey } from "node:crypto"
import { WEB_BASE as CE_WEB, MODEL_BASE as CE_MODEL, MODEL_ID as CE_MODEL_ID, USER_INFO_PATH as CE_INFO } from "../src/context.mjs"
import { WEB_BASE as E2_WEB, API_BASE as E2_API, AGENT_BASE as E2_AGENT, MODEL_ID as E2_MODEL_ID } from "../src/e2sci/context.mjs"
import { fetchEnvelopePublicKey, resetEnvelopeCache } from "../src/e2sci/chat-envelope.mjs"
import { activeRsaKey } from "../src/password-login.mjs"
import { resolveStorePath } from "../src/credential-pool.mjs"

const TIMEOUT_MS = 12_000
const withAuth = process.argv.includes("--with-auth")

function withTimeout(ms = TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

async function probeEndpoint(name, fn) {
  const start = Date.now()
  try {
    const result = await fn()
    const ms = Date.now() - start
    return { name, ms, ...result }
  } catch (error) {
    const ms = Date.now() - start
    return { name, ms, status: "BROKEN", detail: String(error?.message ?? error) }
  }
}

async function checkChatExcelUserInfo() {
  const { signal, clear } = withTimeout()
  try {
    const form = new FormData()
    form.append("access_token", "probe_invalid_token_00000000")
    form.append("language", "zh_CN")
    form.append("client_type", "pc_client")
    const res = await fetch(`${CE_WEB}${CE_INFO}`, { method: "POST", body: form, signal })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    if (json && typeof json.code === "number") {
      return { status: "PASS", detail: `HTTP ${res.status}, JSON 契约正常 (code=${json.code})` }
    }
    return { status: "WARN", detail: `HTTP ${res.status}, 非预期响应：${text.slice(0, 100)}` }
  } finally {
    clear()
  }
}

async function checkChatExcelModelGateway() {
  const { signal, clear } = withTimeout()
  try {
    const res = await fetch(`${CE_MODEL}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer probe_invalid_token_00000000",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: CE_MODEL_ID,
        stream: true,
        messages: [{ role: "user", content: "ping" }],
      }),
      signal,
    })
    const text = await res.text()
    if (res.status === 401 || res.status === 403 || res.status === 402 || res.status === 400) {
      return { status: "PASS", detail: `网关可达，鉴权拦截正常 (HTTP ${res.status})` }
    }
    if (res.status === 404) {
      return { status: "BROKEN", detail: `网关路径可能已迁移 (HTTP 404): ${text.slice(0, 100)}` }
    }
    return { status: "WARN", detail: `HTTP ${res.status}: ${text.slice(0, 100)}` }
  } finally {
    clear()
  }
}

async function checkChatExcelLoginAndRsa() {
  const { signal, clear } = withTimeout()
  try {
    const res = await fetch(`${CE_WEB}/api/v1/user/login`, {
      method: "POST",
      body: new URLSearchParams({ account_number: "probe_invalid", encrypted_password: "invalid" }),
      signal,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    const loginAlive = Boolean(json && typeof json.code === "number")

    let rsaNote = "未在首屏 HTML/JS 中发现明文 PEM（需登录页抓包核对）"
    try {
      const pageRes = await fetch(`${CE_WEB}/login`, { signal })
      const html = await pageRes.text()
      const pemMatch = /-----BEGIN PUBLIC KEY-----[\s\S]{100,600}?-----END PUBLIC KEY-----/.exec(html)
      if (pemMatch) {
        const keyObj = createPublicKey(pemMatch[0])
        const jwk = keyObj.export({ format: "jwk" })
        const remoteN = BigInt(`0x${Buffer.from(jwk.n, "base64url").toString("hex")}`)
        const localN = activeRsaKey().n
        rsaNote = remoteN === localN ? "RSA 公钥与本地一致" : "⚠️ 检测到上游 RSA 公钥已变更，请更新 DEFAULT_PUB_N 或设置 CHATEXCEL_RSA_MODULUS"
      }
    } catch {}

    if (loginAlive) {
      return {
        status: rsaNote.startsWith("⚠️") ? "WARN" : "PASS",
        detail: `登录接口 JSON 契约正常 (HTTP ${res.status}, code=${json.code}); ${rsaNote}`,
      }
    }
    return { status: "WARN", detail: `登录接口返回非 JSON (HTTP ${res.status}): ${text.slice(0, 100)}` }
  } finally {
    clear()
  }
}

async function checkE2SciUserInfo() {
  const { signal, clear } = withTimeout()
  try {
    const res = await fetch(`${E2_API}/v1/user/getUserInfo`, {
      method: "POST",
      body: new URLSearchParams({ access_token: "probe_invalid_token_00000000" }),
      signal,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    if (json && typeof json.code === "number") {
      return { status: "PASS", detail: `HTTP ${res.status}, JSON 契约正常 (code=${json.code})` }
    }
    return { status: "WARN", detail: `HTTP ${res.status}, 非预期响应：${text.slice(0, 100)}` }
  } finally {
    clear()
  }
}

async function checkE2SciAgentSessions() {
  const { signal, clear } = withTimeout()
  try {
    const res = await fetch(`${E2_AGENT}/sessions`, {
      method: "POST",
      body: new URLSearchParams({
        uid: "0",
        access_token: "probe_invalid_token_00000000",
        title: "probe",
        selected_items: "[]",
      }),
      signal,
    })
    const text = await res.text()
    if (res.status === 404) {
      return { status: "BROKEN", detail: `会话接口路径可能已变更 (HTTP 404): ${text.slice(0, 100)}` }
    }
    return { status: "PASS", detail: `Agent 会话端点可达 (HTTP ${res.status}, model=${E2_MODEL_ID})` }
  } finally {
    clear()
  }
}

async function checkE2SciEnvelopeKey() {
  const { signal, clear } = withTimeout()
  try {
    resetEnvelopeCache()
    const keyEntry = await fetchEnvelopePublicKey(E2_AGENT, { signal })
    if (!keyEntry) {
      return { status: "PASS", detail: "服务端未启用对话信封 (HTTP 404)" }
    }
    return {
      status: "PASS",
      detail: `RSA-OAEP-256 公钥正常导入 (key_id=${keyEntry.id}, bits=${keyEntry.key.algorithm.modulusLength})`,
    }
  } finally {
    clear()
  }
}

async function checkLocalAuthIfRequested() {
  if (!withAuth) return []
  const storePath = resolveStorePath()
  let store = {}
  try {
    store = JSON.parse(readFileSync(storePath, "utf8"))
  } catch {
    return [{ name: "本地凭证文件", ms: 0, status: "WARN", detail: `未读取到 ${storePath}` }]
  }
  const results = []
  for (const [key, entry] of Object.entries(store)) {
    const isCE = key === "chatexcel" || key.startsWith("chatexcel#")
    const isE2 = key === "e2sci" || key.startsWith("e2sci#")
    if (!isCE && !isE2) continue
    const token = String(entry?.access ?? entry?.key ?? entry?.metadata?.access ?? "").trim()
    if (!token) {
      results.push({ name: `凭证校验 ${key}`, ms: 0, status: "WARN", detail: "无缓存 token（若为密码账号，首次调用将自动登录）" })
      continue
    }
    results.push(
      await probeEndpoint(`凭证校验 ${key}`, async () => {
        const { signal, clear } = withTimeout()
        try {
          const url = isCE ? `${CE_WEB}${CE_INFO}` : `${E2_API}/v1/user/getUserInfo`
          const body = isCE
            ? (() => {
                const f = new FormData()
                f.append("access_token", token)
                f.append("language", "zh_CN")
                f.append("client_type", "pc_client")
                return f
              })()
            : new URLSearchParams({ access_token: token })
          const res = await fetch(url, { method: "POST", body, signal })
          const json = await res.json().catch(() => null)
          if (json?.code === 0 && json?.data) {
            return { status: "PASS", detail: `有效，剩余积分=${json.data.remaining_points ?? "未知"}` }
          }
          return { status: "WARN", detail: `可能已过期 (HTTP ${res.status}, code=${json?.code})` }
        } finally {
          clear()
        }
      }),
    )
  }
  return results
}

const checks = await Promise.all([
  probeEndpoint("ChatExcel getUserInfo", checkChatExcelUserInfo),
  probeEndpoint("ChatExcel /v1/chat/completions", checkChatExcelModelGateway),
  probeEndpoint("ChatExcel /api/v1/user/login & RSA", checkChatExcelLoginAndRsa),
  probeEndpoint("E2Sci getUserInfo", checkE2SciUserInfo),
  probeEndpoint("E2Sci /agent/sessions", checkE2SciAgentSessions),
  probeEndpoint("E2Sci /agent/chat/envelope/public-key", checkE2SciEnvelopeKey),
])
const authChecks = await checkLocalAuthIfRequested()
const all = [...checks, ...authChecks]

console.log(`\n元空 AI 上游契约探活报告 (${new Date().toISOString()})`)
console.log(`配置端点: ChatExcel=${CE_WEB} (${CE_MODEL_ID}), E2Sci=${E2_WEB} (${E2_MODEL_ID})\n`)
for (const item of all) {
  const badge = item.status === "PASS" ? "[PASS]" : item.status === "WARN" ? "[WARN]" : "[BROKEN]"
  console.log(`${badge.padEnd(8)} ${item.name} (${item.ms}ms) -> ${item.detail}`)
}

const broken = all.filter((item) => item.status === "BROKEN")
if (broken.length > 0) {
  console.error(`\n检测到 ${broken.length} 项端点异常，请参考 MAINTAINING.md 进行抓包排查。`)
  process.exitCode = 1
}
