import { WEB_BASE, USER_INFO_PATH } from "./context.mjs"

export function readCredential(auth) {
  const metadata = auth?.metadata ?? {}
  return {
    accessToken: String(auth?.access ?? auth?.key ?? metadata.access ?? "").trim(),
    userId: String(metadata.userId ?? metadata.id ?? "").trim(),
    email: String(metadata.email ?? "").trim(),
  }
}

export async function fetchUserInfo(credential, { fetchImpl = fetch, signal } = {}) {
  const form = new FormData()
  form.append("access_token", credential.accessToken)
  if (credential.userId) form.append("uid", credential.userId)
  form.append("language", "zh_CN")
  form.append("client_type", "pc_client")
  const response = await fetchImpl(`${WEB_BASE}${USER_INFO_PATH}`, {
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

export async function claimDailyReward(credential, { fetchImpl = fetch, signal } = {}) {
  const form = new FormData()
  form.append("access_token", credential.accessToken)
  if (credential.userId) form.append("uid", credential.userId)
  form.append("language", "zh_CN")
  form.append("client_type", "pc_client")
  const response = await fetchImpl(`${WEB_BASE}/api/v1/user/claimYourDailyReward`, {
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
  if (payload?.code === 0) {
    return { ok: true, already: false, data: payload.data ?? null, message: "每日签到成功" }
  }
  if (payload?.code === 4000) {
    return { ok: true, already: true, data: null, message: String(payload.msg ?? "今日奖励已领取") }
  }
  const errorText = String(payload?.msg ?? payload?.message ?? `HTTP ${response.status}`)
  if (/captcha|captcha_verify_param|人机验证|滑块|验证码/i.test(errorText)) {
    return { ok: false, reason: "captcha", error: errorText }
  }
  return { ok: false, reason: "http", error: errorText }
}

export function accountFromUserInfo(data) {
  return {
    userId: String(data?.id ?? ""),
    email: String(data?.email ?? ""),
    name: String(data?.name ?? data?.email ?? ""),
    points: Number(data?.remaining_points ?? 0),
    availablePoints: Number(data?.available_points ?? 0),
    vip: data?.is_vip === true,
    plan: data?.is_vip ? "VIP" : "免费",
  }
}
