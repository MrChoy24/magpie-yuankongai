import { readFileSync } from "node:fs"
import { getOrLoginPasswordToken, passwordCredential } from "./src/password-login.mjs"
import { configHook } from "./src/hooks/config.mjs"
import { checkinHook } from "./src/hooks/checkin.mjs"
import { methodsHook } from "./src/hooks/methods.mjs"
import { loaderHook } from "./src/hooks/loader.mjs"
import { modelsHook } from "./src/hooks/models.mjs"
import { usageHook } from "./src/hooks/usage.mjs"
import { MODEL_BASE, MODEL_ID, PROVIDER, PROVIDER_NAME } from "./src/context.mjs"
import { PROVIDER as E2SCI_PROVIDER } from "./src/e2sci/context.mjs"
import { providerManifest } from "./src/manifest.mjs"
import {
  configHook as e2sciConfigHook,
  loaderHook as e2sciLoaderHook,
  methodsHook as e2sciMethodsHook,
  modelsHook as e2sciModelsHook,
  usageHook as e2sciUsageHook,
} from "./src/e2sci/hooks.mjs"
import { checkinHook as e2sciCheckinHook } from "./src/e2sci/checkin.mjs"

const packageManifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
const chatExcel = providerManifest(PROVIDER)
const e2sci = providerManifest(E2SCI_PROVIDER)
const chatExcelIcon = packageManifest.magpie.icon
const e2sciIcon = packageManifest.magpie.e2sciIcon ?? chatExcelIcon

export const ChatExcelAuthPlugin = async () => ({
  config: configHook(),
  auth: {
    provider: PROVIDER,
    icon: chatExcelIcon,
    maxConcurrency: chatExcel.maxConcurrency,
    methods: methodsHook(),
    loader: loaderHook(),
    usage: usageHook(),
    checkin: checkinHook(),
    // token 过期/失效时，通过单飞锁用保存的账号密码自动重登
    async refresh(auth) {
      const { account, password } = passwordCredential(auth)
      if (!password || !account) return
      const failedToken = String(auth?.key ?? auth?.access ?? auth?.metadata?.access ?? "").trim()
      const login = await getOrLoginPasswordToken(account, password, {
        forceRefresh: true,
        failedToken,
      })
      if (!login.ok) {
        if (/密码|password/i.test(String(login.error ?? ""))) {
          throw Object.assign(new Error(login.error), { signIn: "expired" })
        }
        throw new Error(login.error)
      }
      return {
        key: login.accessToken,
        access: login.accessToken,
        metadata: { ...(auth?.metadata ?? {}), access: login.accessToken },
      }
    },
  },
  provider: { id: PROVIDER, models: modelsHook() },
})

export const E2SciAuthPlugin = async () => ({
  config: e2sciConfigHook(),
  auth: {
    provider: E2SCI_PROVIDER,
    icon: e2sciIcon,
    maxConcurrency: e2sci.maxConcurrency,
    methods: e2sciMethodsHook(),
    loader: e2sciLoaderHook(),
    usage: e2sciUsageHook(),
    checkin: e2sciCheckinHook(),
  },
  provider: { id: E2SCI_PROVIDER, models: e2sciModelsHook() },
})

export const _internal = { PROVIDER, PROVIDER_NAME, MODEL_BASE, MODEL_ID }
