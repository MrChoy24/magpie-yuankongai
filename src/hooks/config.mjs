import { PROVIDER, PROVIDER_NAME, PROVIDER_WEBSITE, MODEL_BASE, modelsTable } from "../context.mjs"

export function configureProvider(providerConfig, { id, name, website, api, models }) {
  providerConfig.provider ??= {}
  const existing =
    providerConfig.provider[id] && typeof providerConfig.provider[id] === "object"
      ? providerConfig.provider[id]
      : {}
  providerConfig.provider[id] = {
    ...existing,
    name: existing.name || name,
    website: existing.website || website,
    npm: existing.npm || "@ai-sdk/openai-compatible",
    api: existing.api || api,
    models: { ...models, ...(existing.models ?? {}) },
  }
}

export function configHook() {
  return async (providerConfig) => {
    configureProvider(providerConfig, {
      id: PROVIDER,
      name: PROVIDER_NAME,
      website: PROVIDER_WEBSITE,
      api: MODEL_BASE,
      models: modelsTable(),
    })
  }
}
