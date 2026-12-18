import { claimDailyReward, readCredential } from "./account.mjs"
import { PROVIDER_NAME } from "./context.mjs"

export function checkinHook({ fetchImpl = fetch } = {}) {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.accessToken) return { outcome: "failed", message: `${PROVIDER_NAME} 未登录`, signIn: "expired" }
    try {
      const result = await claimDailyReward(credential, { fetchImpl })
      if (!result.ok) {
        return {
          outcome: "failed",
          message: result.error,
          ...(result.reason === "auth" ? { signIn: "expired" } : {}),
        }
      }
      if (result.already) return { outcome: "done", credit: 0, creditKnown: true, message: "今天已签到" }
      return { outcome: "claimed", credit: 100000, creditKnown: true, message: "每日签到成功，+100000 积分" }
    } catch (error) {
      return { outcome: "failed", message: String(error?.message ?? error) }
    }
  }
}
