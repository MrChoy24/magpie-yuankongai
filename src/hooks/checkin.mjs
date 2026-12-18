import { claimDailyReward } from "../account.mjs"
import { PROVIDER_NAME } from "../context.mjs"
import { resolveAccessToken } from "../password-login.mjs"

export function checkinHook({ fetchImpl = fetch } = {}) {
  return async (getAuth) => {
    const auth = await getAuth()
    const resolved = await resolveAccessToken(auth, { fetchImpl })
    if (!resolved.token) {
      return {
        outcome: "failed",
        message: resolved.error ? `登录失败：${resolved.error}` : `${PROVIDER_NAME} 未登录`,
        signIn: "expired",
      }
    }
    try {
      let result = await claimDailyReward(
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
          result = await claimDailyReward(
            { accessToken: refreshed.token, userId: refreshed.userId },
            { fetchImpl },
          )
        }
      }
      if (!result.ok) {
        return {
          outcome: "failed",
          message: result.error,
          ...(result.reason === "auth" ? { signIn: "expired" } : {}),
        }
      }
      if (result.already) {
        return { outcome: "done", credit: 0, creditKnown: true, message: "今天已签到" }
      }
      return { outcome: "claimed", credit: 1500, creditKnown: true, message: "每日签到成功，+1500 积分" }
    } catch (error) {
      return { outcome: "failed", message: String(error?.message ?? error) }
    }
  }
}
