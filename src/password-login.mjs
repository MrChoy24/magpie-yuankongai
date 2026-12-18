// ChatExcel 账号密码登录：RSA PKCS#1 v1.5 加密密码 → /api/v1/user/login → access_token
// 纯 JS BigInt 实现，零依赖，Node 与 Bun 均可运行。
// 关键修复（v0.5.0）：
// 1. 单飞登录锁（Single-Flight Lock）：同一账号并发请求只发一次 login，防止互相顶号引发 401 雪崩。
// 2. 内存 Token 缓存：优先复用有效 token，usage/checkin 不会无条件重登踢掉正在运行的对话流。
// 3. 支持环境变量 CHATEXCEL_RSA_MODULUS / CHATEXCEL_RSA_EXPONENT 热覆盖公钥，应对上游轮换公钥。

export const DEFAULT_PUB_N =
  19848407605424721793918416279997282897635880873300377149216674606094401180289888694003904955137983736762617847634728440218337402624671836682717824502660275394720113165263847299289694496328001968029773656984025688210257173279617301239203379799020897295715652532261843739463450031673862007414598267274670313983552208382308320867671400517819289378804445105699147330254389565229437736968186883162486815009418637774083711584950666825775663801192172382354399725057927466708550626083131462267702411694379008356140312066847968521103828545436572634890177434718816433096427342092999185804655378448828085852806957554427531335231n
export const DEFAULT_PUB_E = 65537n

const WEB_BASE = "https://www.chatexcel.com"
const LOGIN_PATH = "/api/v1/user/login"
const USERINFO_PATH = "/api/v1/user/getUserInfo"
const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60_000

const tokenCache = new Map() // account -> { accessToken, obtainedAt }
const inFlightLogins = new Map() // account -> Promise<loginResult>

function parseBigIntEnv(raw, fallback) {
  const value = String(raw ?? "").trim()
  if (!value) return fallback
  try {
    return BigInt(value)
  } catch {
    return fallback
  }
}

export function activeRsaKey(env = process.env) {
  const n = parseBigIntEnv(env?.CHATEXCEL_RSA_MODULUS, DEFAULT_PUB_N)
  const e = parseBigIntEnv(env?.CHATEXCEL_RSA_EXPONENT, DEFAULT_PUB_E)
  const bitLen = n.toString(2).length
  const keyBytes = Math.ceil(bitLen / 8)
  return { n, e, keyBytes }
}

function bytesToBigInt(bytes) {
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  return n
}

function bigIntToBytes(n, length) {
  const out = new Uint8Array(length)
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(n & 0xffn)
    n >>= 8n
  }
  return out
}

function bytesToBase64(bytes) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  let s = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    s += chars[a >> 2]
    s += chars[((a & 3) << 4) | ((b ?? 0) >> 4)]
    s += b === undefined ? "=" : chars[((b & 15) << 2) | ((c ?? 0) >> 6)]
    s += c === undefined ? "=" : chars[c & 63]
  }
  return s
}

function modPow(base, exp, mod) {
  let result = 1n
  base %= mod
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod
    exp >>= 1n
    base = (base * base) % mod
  }
  return result
}

function fillNonZeroRandomBytes(target, offset, length) {
  const cryptoObj = globalThis.crypto
  if (cryptoObj?.getRandomValues) {
    const buf = new Uint8Array(length)
    cryptoObj.getRandomValues(buf)
    for (let i = 0; i < length; i++) {
      let byte = buf[i]
      while (byte === 0) {
        const single = new Uint8Array(1)
        cryptoObj.getRandomValues(single)
        byte = single[0]
      }
      target[offset + i] = byte
    }
    return
  }
  for (let i = 0; i < length; i++) {
    target[offset + i] = 1 + Math.floor(Math.random() * 255)
  }
}

// RSA PKCS#1 v1.5 加密，输出 base64
export function encryptPassword(password, { env = process.env } = {}) {
  const { n, e, keyBytes } = activeRsaKey(env)
  const msg = new TextEncoder().encode(String(password ?? ""))
  const maxLen = keyBytes - 11
  if (msg.length > maxLen) throw new Error("密码太长，无法用 RSA 加密")
  // EM = 0x00 0x02 || PS(至少 8 字节非零随机) || 0x00 || M
  const psLen = keyBytes - 3 - msg.length
  const em = new Uint8Array(keyBytes)
  em[0] = 0
  em[1] = 2
  fillNonZeroRandomBytes(em, 2, psLen)
  em[2 + psLen] = 0
  em.set(msg, 3 + psLen)
  const m = bytesToBigInt(em)
  const c = modPow(m, e, n)
  return bytesToBase64(bigIntToBytes(c, keyBytes))
}

export function passwordCredential(auth) {
  const md = auth?.metadata ?? {}
  return {
    account: String(md.account ?? auth?.account ?? "").trim(),
    password: String(md.password ?? auth?.password ?? ""),
    userId: String(md.userId ?? md.id ?? "").trim(),
  }
}

export function cachePasswordToken(account, accessToken) {
  const key = String(account ?? "").trim()
  const token = String(accessToken ?? "").trim()
  if (!key || !token) return
  tokenCache.set(key, { accessToken: token, obtainedAt: Date.now() })
}

export function invalidatePasswordToken(account, failedToken = "") {
  const key = String(account ?? "").trim()
  if (!key) return
  const cached = tokenCache.get(key)
  if (!cached) return
  if (!failedToken || cached.accessToken === failedToken) {
    tokenCache.delete(key)
  }
}

export function resetPasswordCache() {
  tokenCache.clear()
  inFlightLogins.clear()
}

// 走一次密码登录（不带锁的底层请求），返回 { ok, accessToken, data } 或 { ok:false, error, retryable }
export async function loginWithPassword(accountNumber, password, { signal, fetchImpl = fetch, env = process.env } = {}) {
  let encryptedPassword
  try {
    encryptedPassword = encryptPassword(password, { env })
  } catch (e) {
    return { ok: false, error: `密码加密失败：${e?.message ?? e}` }
  }
  const form = new URLSearchParams({
    account_number: accountNumber,
    encrypted_password: encryptedPassword,
  })
  let payload
  try {
    const res = await fetchImpl(`${WEB_BASE}${LOGIN_PATH}`, { method: "POST", body: form, signal })
    payload = await res.json()
  } catch (e) {
    return { ok: false, error: `登录请求失败：${e?.message ?? e}`, retryable: true }
  }
  if (payload?.code !== 0) {
    return {
      ok: false,
      error: String(payload?.msg ?? payload?.message ?? `登录失败 code=${payload?.code}`),
      retryable: payload?.code === 10002 || payload?.code === 10003,
    }
  }
  const accessToken = String(payload?.data?.access_token ?? "").trim()
  if (!accessToken) return { ok: false, error: "登录成功但没拿到 access_token" }
  cachePasswordToken(accountNumber, accessToken)
  return { ok: true, accessToken, data: payload.data }
}

// 单飞锁 + 缓存获取密码账号的可用 token：
// - 默认优先使用内存缓存或已持久化 savedToken，避免每次调用都重登踢掉旧 token
// - 当 forceRefresh=true（如收到 401）时，若已有更新的缓存 token 直接复用；否则合并并发登录为单次请求
export async function getOrLoginPasswordToken(
  account,
  password,
  {
    savedToken = "",
    forceRefresh = false,
    failedToken = "",
    maxAgeMs = DEFAULT_TOKEN_TTL_MS,
    signal,
    fetchImpl = fetch,
    env = process.env,
  } = {},
) {
  const key = String(account ?? "").trim()
  const persisted = String(savedToken ?? "").trim()
  const now = Date.now()
  const cached = tokenCache.get(key)

  if (!forceRefresh) {
    if (cached && now - cached.obtainedAt < maxAgeMs && cached.accessToken) {
      return { ok: true, accessToken: cached.accessToken, fromCache: true }
    }
    if (persisted) {
      cachePasswordToken(key, persisted)
      return { ok: true, accessToken: persisted, fromCache: true }
    }
  } else {
    // 若并发场景中已有其它请求刚刷新出不同于 failedToken 的新 token，直接复用，不再二次顶号
    if (cached && cached.accessToken && failedToken && cached.accessToken !== failedToken && now - cached.obtainedAt < 30_000) {
      return { ok: true, accessToken: cached.accessToken, fromCache: true }
    }
    invalidatePasswordToken(key, failedToken)
  }

  let pending = inFlightLogins.get(key)
  if (!pending) {
    pending = loginWithPassword(key, password, { signal, fetchImpl, env }).finally(() => {
      if (inFlightLogins.get(key) === pending) inFlightLogins.delete(key)
    })
    inFlightLogins.set(key, pending)
  }
  const result = await pending
  if (result.ok) return { ok: true, accessToken: result.accessToken, fromCache: false }
  return result
}

// 给 usage / checkin / loader 使用的统一凭证解析：默认复用有效 token，仅在缺失或 forceRefresh 时登录
export async function resolveAccessToken(
  auth,
  { forceRefresh = false, failedToken = "", signal, fetchImpl = fetch, env = process.env } = {},
) {
  const saved = String(auth?.key ?? auth?.access ?? auth?.metadata?.access ?? "").trim()
  const { account, password, userId } = passwordCredential(auth)
  if (password && account) {
    const result = await getOrLoginPasswordToken(account, password, {
      savedToken: saved,
      forceRefresh,
      failedToken,
      signal,
      fetchImpl,
      env,
    })
    if (result.ok) return { token: result.accessToken, userId, isPasswordAccount: true, account }
    return { token: "", userId, isPasswordAccount: true, account, error: result.error }
  }
  return { token: saved, userId, isPasswordAccount: false, account: "" }
}

// 用 token 取账号信息，验证并拿 userId / email
export async function fetchAccountInfo(accessToken, { signal, fetchImpl = fetch } = {}) {
  const form = new URLSearchParams({ access_token: accessToken })
  try {
    const res = await fetchImpl(`${WEB_BASE}${USERINFO_PATH}`, { method: "POST", body: form, signal })
    const payload = await res.json()
    if (payload?.code !== 0 || !payload?.data) {
      return { ok: false, error: String(payload?.message ?? payload?.msg ?? `用户信息 code=${payload?.code}`) }
    }
    return { ok: true, data: payload.data }
  } catch (e) {
    return { ok: false, error: `用户信息请求失败：${e?.message ?? e}`, retryable: true }
  }
}
