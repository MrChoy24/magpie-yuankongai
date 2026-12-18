// 统一解析用户粘贴的 Token、完整网址、Cookie 串或 JSON 中的 access_token。
// 兼容：
// 1. 裸 access_token（可带 Bearer 前缀）
// 2. JSON 文本（{"access_token": ...} / {"access": ...} / {"token": ...}）
// 3. 完整网址或 query 串（?access_token=... / &access_token=... / access_token%3D...）
// 4. Cookie 串里的 access_token=...
// 5. Cookie 串里 URL 编码的 userInfo={"access_token":...}

const TOKEN_SHAPE = /^[A-Za-z0-9._~-]{16,}$/

function cleanToken(value) {
  return String(value ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "")
    .replace(/^["']|["']$/g, "")
    .trim()
}

function validToken(value) {
  const token = cleanToken(value)
  return TOKEN_SHAPE.test(token) ? token : ""
}

export function extractAccessToken(input) {
  const text = String(input ?? "").trim()
  if (!text) return ""

  // 1) 裸 token（可带 Bearer 前缀）
  const bare = validToken(text)
  if (bare && !/[=&;]/.test(text)) return bare

  // 2) JSON 对象
  try {
    const obj = JSON.parse(text)
    if (obj && typeof obj === "object") {
      const candidate = validToken(obj.access_token ?? obj.access ?? obj.token)
      if (candidate) return candidate
    }
  } catch {}

  // 3) Cookie 中的 access_token=...（优先于 URL 解析，支持带分号 Cookie）
  const cookieMatch = /(?:^|[;\s])access_token=([^;\s&]+)/i.exec(text)
  if (cookieMatch) {
    const candidate = validToken(cookieMatch[1])
    if (candidate) return candidate
  }

  // 4) Cookie 中 URL 编码的 userInfo={"access_token":"..."}
  const userInfoMatch = /(?:^|[;\s])userInfo=([^;\s]+)/i.exec(text)
  if (userInfoMatch) {
    try {
      const decoded = decodeURIComponent(userInfoMatch[1])
      const parsed = JSON.parse(decoded)
      if (parsed && typeof parsed === "object") {
        const candidate = validToken(parsed.access_token ?? parsed.access ?? parsed.token)
        if (candidate) return candidate
      }
    } catch {}
  }

  // 5) 任意文本中的 "access_token": "..."
  const quotedMatch = /"access_token"\s*:\s*"([^"]+)"/i.exec(text)
  if (quotedMatch) {
    const candidate = validToken(quotedMatch[1])
    if (candidate) return candidate
  }

  // 6) URL / query 参数里的 access_token=... 或 access_token%3D...
  const queryMatch = /access_token(?:%3D|=)([A-Za-z0-9._~-]{16,})/i.exec(text)
  if (queryMatch) {
    const candidate = validToken(queryMatch[1])
    if (candidate) return candidate
  }

  // 7) 标准 URL 解析兜底
  try {
    let candidateUrl = text
    if (!/^https?:\/\//i.test(candidateUrl) && text.includes("://")) {
      candidateUrl = text.slice(Math.max(0, text.indexOf("://") - 5))
    }
    const parsedUrl = new URL(candidateUrl)
    const candidate = validToken(parsedUrl.searchParams.get("access_token"))
    if (candidate) return candidate
  } catch {}

  return ""
}

export const MANUAL_PROMPTS = [
  {
    type: "password",
    key: "loginInput",
    message: "粘贴 Token、完整网址或整段 Cookie",
    placeholder: "access_token、含 ?access_token= 的网址，或含 access_token / userInfo 的 Cookie",
    validate: (value) =>
      extractAccessToken(value)
        ? undefined
        : "没找到 access_token：请粘贴裸 token、登录后的完整网址、或含 access_token / userInfo 的 Cookie",
  },
]
