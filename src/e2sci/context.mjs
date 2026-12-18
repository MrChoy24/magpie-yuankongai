import { providerManifest } from "../manifest.mjs"

const provider = providerManifest("e2sci")

export const PROVIDER = provider.id
export const PROVIDER_NAME = provider.name
export const PROVIDER_WEBSITE = provider.website
export const WEB_BASE = "https://www.e2sci.com"
export const API_BASE = `${WEB_BASE}/api`
export const AGENT_BASE = `${WEB_BASE}/agent`
export const LOGIN_URL = `${WEB_BASE}/app`
export const MODEL_ID = "deepseek-v4-flash-0731"
export const MODEL_CONTEXT = 1_000_000
export const MODEL_OUTPUT = 65_536

export function modelsTable() {
  return {
    [MODEL_ID]: {
      name: MODEL_ID,
      limit: { context: MODEL_CONTEXT, output: MODEL_OUTPUT },
      modalities: { input: ["text", "image"], output: ["text"] },
      attachment: true,
      reasoning: true,
      tool_call: false,
    },
  }
}
