import { fetchUserInfo } from "../account.mjs"
import { PROVIDER_NAME } from "../context.mjs"
import { resolveAccessToken } from "../password-login.mjs"

export function usageHook({ fetchImpl = fetch } = {}) {
  return async (getAuth) => {
    const auth = await getAuth()
    const resolved = await resolveAccessToken(auth, { fetchImpl })
    if (!resolved.token) {
      return { error: resolved.error ? `登录失败：${resolved.error}` : `未登录 ${PROVIDER_NAME}` }
    }
    let result = await fetchUserInfo(
      { accessToken: resolved.token, userId: resolved.userId },
      { fetchImpl },
    )
    if (!result.ok && result.reason === "auth" && resolved.isPasswordAccount) {
      const refreshed = await resolveAccessToken(auth, {
        forceRefresh: true,
        failedToken: resolved.token,
        fetchImpl,
      })
      if (refreshed.token) {
        result = await fetchUserInfo(
          { accessToken: refreshed.token, userId: refreshed.userId },
          { fetchImpl },
        )
      }
    }
    if (!result.ok) return { error: result.error }
    const data = result.data
    const remaining = Number(data.remaining_points ?? 0)
    const available = Number(data.available_points ?? remaining)
    const total = Math.max(1, available)
    const usedAmount = Math.max(0, available - remaining)
    const usedPercent = Math.min(100, Math.max(0, (usedAmount / total) * 100))
    return {
      plan: data.is_vip ? "VIP" : "免费",
      user: String(data.email || data.name || ""),
      windows: [
        {
          name: "积分",
          used: usedPercent,
          limit: total,
          amount: usedAmount,
          unit: "积分",
          display: `剩余 ${remaining} 积分`,
        },
      ],
    }
  }
}
