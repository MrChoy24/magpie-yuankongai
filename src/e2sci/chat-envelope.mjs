// E2Sci 对话信封（X-Chat-Envelope）实现
// 对应上游 POST /agent/v1/sessions/{sid}/turns 的请求完整性封装协议：
// 1. GET /agent/chat/envelope/public-key 获取 RSA-OAEP-256 公钥（缓存 5 分钟）
// 2. 对规范请求摘要数组求 SHA-256，封装 {v:1, ts, nonce, rid, sid, uid, body_sha256}
// 3. 用 RSA-OAEP(SHA-256) 加密后以 Base64URL 写入 X-Chat-Envelope 与 X-Chat-Envelope-Key-Id

const KEY_TTL_MS = 5 * 60_000
const EXPECTED_ALG = "RSA-OAEP-256"
const keyCache = new Map() // agentBase -> { id, key, expiresAt }

export function toBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  return Buffer.from(bytes).toString("base64url")
}

export function invalidateEnvelopeKey(agentBase, keyId) {
  const cached = keyCache.get(agentBase)
  if (!cached) return
  if (!keyId || cached.id === keyId) keyCache.delete(agentBase)
}

export function resetEnvelopeCache() {
  keyCache.clear()
}

export async function fetchEnvelopePublicKey(
  agentBase,
  { fetchImpl = fetch, signal, language = "zh_CN", now = Date.now } = {},
) {
  const cached = keyCache.get(agentBase)
  if (cached && cached.expiresAt > now()) return cached

  const query = new URLSearchParams({ language })
  const res = await fetchImpl(`${agentBase}/chat/envelope/public-key?${query}`, {
    cache: "no-store",
    signal,
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`获取 E2Sci 信封公钥失败：HTTP ${res.status}`)
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前运行时不支持 WebCrypto (crypto.subtle)，无法生成 E2Sci 对话信封")
  }

  let raw
  try {
    raw = await res.json()
  } catch {
    throw new Error("E2Sci 信封公钥接口返回的不是合法 JSON")
  }
  const data = raw && typeof raw === "object" && "code" in raw ? (raw.code === 0 ? raw.data : null) : raw
  if (
    !data ||
    typeof data.key_id !== "string" ||
    !/^[\x21-\x7e]{1,128}$/.test(data.key_id) ||
    data.alg !== EXPECTED_ALG ||
    data.public_key_jwk?.kty !== "RSA" ||
    data.public_key_jwk.d
  ) {
    throw new Error("E2Sci 信封公钥结构无效或算法已变更")
  }

  const key = await globalThis.crypto.subtle.importKey(
    "jwk",
    data.public_key_jwk,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  )
  if (Number(key.algorithm?.modulusLength ?? 0) < 3072) {
    throw new Error("E2Sci 信封公钥长度不足 3072 bit")
  }

  const entry = { id: data.key_id, key, expiresAt: now() + KEY_TTL_MS }
  keyCache.set(agentBase, entry)
  return entry
}

export function canonicalTurnPayload(sessionId, form) {
  const get = (field) => String(form.get(field) ?? "")
  const uidText = get("uid").trim()
  const uid = Number(uidText)
  if (!/^\d+$/.test(uidText) || !Number.isSafeInteger(uid)) {
    throw new Error(`E2Sci 对话信封 uid 无效：${uidText || "(空)"}`)
  }
  const idempotencyKey = get("idempotency_key")
  const maxContextTokens = get("max_context_tokens")
  const normalizedMessage = get("message").replace(/\r\n|\r|\n/g, "\r\n")
  const canonical = JSON.stringify([
    "chat-v1",
    "POST",
    `/agent/v1/sessions/${sessionId}/turns`,
    sessionId,
    uid,
    get("model"),
    get("reasoning_effort"),
    maxContextTokens ? Number(maxContextTokens) : null,
    false,
    [],
    normalizedMessage,
    idempotencyKey,
  ])
  return { canonical, uid, idempotencyKey }
}

export async function buildChatEnvelopeHeaders({
  agentBase,
  sessionId,
  form,
  signal,
  fetchImpl = fetch,
  required = false,
  now = Date.now,
}) {
  const keyEntry = await fetchEnvelopePublicKey(agentBase, { fetchImpl, signal, now })
  if (!keyEntry) {
    if (required) throw new Error("E2Sci 信封公钥不可用")
    return new Headers()
  }

  const { canonical, uid, idempotencyKey } = canonicalTurnPayload(sessionId, form)
  const encoder = new TextEncoder()
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(canonical))
  const nonceBytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(nonceBytes)

  const envelopeBytes = encoder.encode(
    JSON.stringify({
      v: 1,
      ts: now(),
      nonce: toBase64Url(nonceBytes),
      rid: idempotencyKey,
      sid: sessionId,
      uid,
      body_sha256: toBase64Url(digest),
    }),
  )
  if (envelopeBytes.byteLength > 300) {
    throw new Error("E2Sci 对话信封载荷超长（>300 字节）")
  }
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    keyEntry.key,
    envelopeBytes,
  )
  return new Headers({
    "X-Chat-Envelope": toBase64Url(encrypted),
    "X-Chat-Envelope-Key-Id": keyEntry.id,
  })
}
