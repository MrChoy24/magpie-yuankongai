import { MODEL_BASE, modelsTable } from "../context.mjs"

export function modelsHook() {
  return async () => {
    const entries = {}
    for (const [id, model] of Object.entries(modelsTable())) {
      entries[id] = {
        id,
        name: model.name,
        apiId: id,
        api: { id, url: MODEL_BASE, npm: "@ai-sdk/openai-compatible" },
        status: "active",
        capabilities: {
          reasoning: model.reasoning,
          attachment: model.attachment,
          toolcall: model.tool_call,
          input: { text: true, image: false, audio: false, video: false, pdf: false },
          output: { text: true },
        },
        limit: model.limit,
      }
    }
    return entries
  }
}
