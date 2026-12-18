import { claimDailyReward, readCredential, readDailyReward } from "./account.mjs"
import { LOGIN_URL, PROVIDER_NAME } from "./context.mjs"

export function checkinHook({ fetchImpl = fetch } = {}) {
  return async (getAuth) => {
    const credential = readCredential(await getAuth())
    if (!credential.accessToken) return { outcome: "failed", message: `${PROVIDER_NAME} 未登录`, signIn: "expired" }
    try {
      // 先查只读签到状态：若当天已在网页端手动签到，直接返回已完成，避免触发人机验证报错
      const state = await readDailyReward(credential, { fetchImpl })
      if (state.ok && state.claimed) {
        return { outcome: "done", credit: 0, creditKnown: true, message: "今天已签到" }
      }
      if (!state.ok && state.reason === "auth") {
        return { outcome: "failed", message: state.error, signIn: "expired" }
      }

      const result = await claimDailyReward(credential, { fetchImpl })
      if (!result.ok) {
        if (result.reason === "captcha") {
          return {
            outcome: "failed",
            message: `上游已开启人机验证，无法自动签到，请打开 ${LOGIN_URL} 手动完成验证并签到`,
          }
        }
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
