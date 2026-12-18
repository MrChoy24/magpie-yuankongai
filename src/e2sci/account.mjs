import { API_BASE } from "./context.mjs"

export function readCredential(auth) {
  const metadata = auth?.metadata ?? {}
  return {
    accessToken: String(auth?.access ?? auth?.key ?? metadata.access ?? "").trim(),
    userId: String(metadata.userId ?? metadata.id ?? "").trim(),
    email: String(metadata.email ?? "").trim(),
  }
}

export async function fetchUserInfo(credential, { fetchImpl = fetch, signal } = {}) {
  const form = new URLSearchParams({ access_token: credential.accessToken })
  const response = await fetchImpl(`${API_BASE}/v1/user/getUserInfo`, {
    method: "POST",
    body: form,
    signal,
  })
  const text = await response.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, reason: "invalid", error: `用户信息接口返回的不是 JSON：${text.slice(0, 120)}` }
  }
  if (response.status === 401 || response.status === 403 || payload?.code === 10005) {
    return { ok: false, reason: "auth", error: String(payload?.message ?? payload?.msg ?? "登录态无效") }
  }
  if (!response.ok || payload?.code !== 0 || !payload?.data) {
    return { ok: false, reason: "http", error: String(payload?.message ?? payload?.msg ?? `HTTP ${response.status}`) }
  }
  return { ok: true, data: payload.data }
}

export function accountFromUserInfo(data) {
  return {
    userId: String(data?.id ?? data?.user_id ?? ""),
    email: String(data?.email ?? ""),
    name: String(data?.name ?? data?.email ?? ""),
    points: Number(data?.remaining_points ?? 0),
    plan: data?.is_vip ? "VIP" : "免费",
  }
}

export async function readDailyReward(credential, { fetchImpl = fetch, signal } = {}) {
  const form = new URLSearchParams({ access_token: credential.accessToken })
  const response = await fetchImpl(`${API_BASE}/v1/points/getClaimDailyRewardState`, {
    method: "POST",
    body: form,
    signal,
  })
  const text = await response.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, error: `签到状态接口返回的不是 JSON：${text.slice(0, 120)}` }
  }
  if (response.status === 401 || response.status === 403 || payload?.code === 10005) {
    return { ok: false, reason: "auth", error: String(payload?.msg ?? payload?.message ?? "登录态无效") }
  }
  if (payload?.code !== 0 || !payload?.data) {
    return { ok: false, reason: "http", error: String(payload?.msg ?? payload?.message ?? `HTTP ${response.status}`) }
  }
  return {
    ok: true,
    claimed: payload.data.is_claimed === true,
    rewardPoints: Number(payload.data.reward_points ?? 0),
  }
}

export async function claimDailyReward(credential, { fetchImpl = fetch, signal } = {}) {
  const form = new URLSearchParams({ access_token: credential.accessToken })
  const response = await fetchImpl(`${API_BASE}/v1/points/claimYourDailyReward`, {
    method: "POST",
    body: form,
    signal,
  })
  const text = await response.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, reason: "invalid", error: `签到接口返回的不是 JSON：${text.slice(0, 120)}` }
  }
  if (response.status === 401 || response.status === 403 || payload?.code === 10005) {
    return { ok: false, reason: "auth", error: String(payload?.msg ?? payload?.message ?? "登录态无效") }
  }
  if (payload?.code === 0) return { ok: true, already: false }
  if (payload?.code === 4000) return { ok: true, already: true, message: String(payload.msg ?? "今日奖励已领取") }
  const errorText = String(payload?.msg ?? payload?.message ?? `HTTP ${response.status}`)
  if (/captcha|captcha_verify_param|人机验证|滑块|验证码/i.test(errorText)) {
    return { ok: false, reason: "captcha", error: errorText }
  }
  return { ok: false, reason: "http", error: errorText }
}
