import { providerManifest } from "./manifest.mjs"

const provider = providerManifest("chatexcel")

export const PROVIDER = provider.id
export const PROVIDER_NAME = provider.name
export const PROVIDER_WEBSITE = provider.website

export const WEB_BASE = "https://www.chatexcel.com"
export const LOGIN_URL = `${WEB_BASE}/login`
export const USER_INFO_PATH = "/api/v1/user/getUserInfo"
export const MODEL_BASE = "https://models.chatexcel.com/v1"
export const MODEL_ID = "deepseek-v4.1-flash"
export const MODEL_CONTEXT = 1_048_566
export const MODEL_OUTPUT = 65_536

export const APP_DATA_DIR = "chatexcel-toc"
export const TOKEN_STORAGE_KEYS = ["access_token"]
export const USER_INFO_STORAGE_KEY = "userInfo"
export const BROWSER_ENV = "CHATEXCEL_BROWSER"

export function modelsTable() {
  return {
    [MODEL_ID]: {
      name: MODEL_ID,
      limit: { context: MODEL_CONTEXT, output: MODEL_OUTPUT },
      modalities: { input: ["text"], output: ["text"] },
      attachment: false,
      reasoning: true,
      tool_call: true,
    },
  }
}
