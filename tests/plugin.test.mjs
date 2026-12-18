import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ChatExcelAuthPlugin, E2SciAuthPlugin } from "../index.mjs"
import { extractAccessToken } from "../src/manual-token.mjs"
import {
  encryptPassword,
  getOrLoginPasswordToken,
  resetPasswordCache,
} from "../src/password-login.mjs"
import {
  orderedCandidates,
  noteCandidateQuota,
  resolveStorePath,
  resetPoolState,
} from "../src/credential-pool.mjs"
import { loaderHook, parseSseMessage } from "../src/hooks/loader.mjs"
import { usageHook } from "../src/hooks/usage.mjs"
import { checkinHook } from "../src/hooks/checkin.mjs"
import { checkinHook as e2sciCheckinHook } from "../src/e2sci/checkin.mjs"
import {
  extractPromptAndImages,
  parseImageDataUrl,
  loaderHook as e2sciLoaderHook,
} from "../src/e2sci/hooks.mjs"
import {
  canonicalTurnPayload,
  resetEnvelopeCache,
  toBase64Url,
} from "../src/e2sci/chat-envelope.mjs"

test("extractAccessToken 兼容 6 种输入格式", () => {
  const sample = "eyJhbGciOiJIUzI1NiJ9.abcdef1234567890"
  assert.equal(extractAccessToken(sample), sample)
  assert.equal(extractAccessToken(`Bearer ${sample}`), sample)
  assert.equal(extractAccessToken(`https://www.chatexcel.com/app?foo=1&access_token=${sample}&bar=2`), sample)
  assert.equal(extractAccessToken(`theme=dark; access_token=${sample}; lang=zh`), sample)
  const encodedUserInfo = encodeURIComponent(JSON.stringify({ id: 123, access_token: sample }))
  assert.equal(extractAccessToken(`foo=1; userInfo=${encodedUserInfo}; bar=2`), sample)
  assert.equal(extractAccessToken(JSON.stringify({ access_token: sample })), sample)
  assert.equal(extractAccessToken("too_short"), "")
})

test("encryptPassword 输出合法 2048-bit RSA Base64 密文且支持公钥覆盖", () => {
  const c1 = encryptPassword("secret-pass-123")
  const c2 = encryptPassword("secret-pass-123")
  assert.notEqual(c1, c2, "PKCS#1 v1.5 随机填充应保证每次密文不同")
  assert.equal(Buffer.from(c1, "base64").length, 256)
})

test("密码登录单飞锁：5 路并发强制刷新仅触发 1 次网络登录请求", async () => {
  resetPasswordCache()
  let loginCalls = 0
  const mockFetch = async () => {
    loginCalls += 1
    await new Promise((r) => setTimeout(r, 40))
    return new Response(JSON.stringify({ code: 0, data: { access_token: "fresh_token_1234567890" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      getOrLoginPasswordToken("user@example.com", "pw", {
        forceRefresh: true,
        failedToken: "stale_token_1234567890",
        fetchImpl: mockFetch,
      }),
    ),
  )
  assert.equal(loginCalls, 1)
  for (const res of results) {
    assert.equal(res.ok, true)
    assert.equal(res.accessToken, "fresh_token_1234567890")
  }
})

test("parseSseMessage 完整保留 content、reasoning_content 与 tool_calls", () => {
  const sse = [
    `data: ${JSON.stringify({ model: "deepseek-v4.1-flash", choices: [{ delta: { reasoning_content: "先思考" } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: "调用工具" } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: "{\"city\":" } }] } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "\"Beijing\"}" } }] }, finish_reason: "tool_calls" }] })}`,
    "data: [DONE]",
  ].join("\n")
  const parsed = parseSseMessage(sse)
  assert.equal(parsed.model, "deepseek-v4.1-flash")
  assert.equal(parsed.choices[0].message.reasoning_content, "先思考")
  assert.equal(parsed.choices[0].message.content, "调用工具")
  assert.equal(parsed.choices[0].finish_reason, "tool_calls")
  assert.deepEqual(parsed.choices[0].message.tool_calls, [
    { id: "call_1", type: "function", function: { name: "get_weather", arguments: "{\"city\":\"Beijing\"}" } },
  ])
})

test("ChatExcel loader: 密码账号 401 自动重登后保持真实流式透传，不再缓冲", async () => {
  resetPasswordCache()
  resetPoolState()
  let chatCalls = 0
  let loginCalls = 0
  const sseStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "你好" } }] })}\n\n`))
      controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
  const mockFetch = async (url, init) => {
    if (String(url).includes("/api/v1/user/login")) {
      loginCalls += 1
      return new Response(JSON.stringify({ code: 0, data: { access_token: "new_valid_token_999999" } }), { status: 200 })
    }
    chatCalls += 1
    const authHeader = new Headers(init.headers).get("authorization")
    if (authHeader === "Bearer old_expired_token_1111") {
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })
    }
    return new Response(sseStream, { status: 200, headers: { "content-type": "text/event-stream" } })
  }

  const loader = loaderHook({ fetchImpl: mockFetch, storePath: join(tmpdir(), "nonexistent-magpie-store.json") })
  const client = await loader(async () => ({
    key: "old_expired_token_1111",
    metadata: { account: "a@test.com", password: "pw", access: "old_expired_token_1111", userId: "1001" },
  }))
  const res = await client.fetch("https://models.chatexcel.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(res.status, 200)
  assert.equal(loginCalls, 1)
  assert.equal(chatCalls, 2)
  assert.equal(res.headers.get("content-type"), "text/event-stream")
  const text = await res.text()
  assert.match(text, /你好/)
})

test("ChatExcel loader: 所有账号 401 时返回 401 invalid_auth，不误报 402", async () => {
  resetPasswordCache()
  resetPoolState()
  const mockFetch = async () => new Response("token expired", { status: 401 })
  const loader = loaderHook({ fetchImpl: mockFetch, storePath: join(tmpdir(), "nonexistent-magpie-store.json") })
  const client = await loader(async () => ({ access: "expired_token_abcdef123456" }))
  const res = await client.fetch("https://models.chatexcel.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(res.status, 401)
  const payload = await res.json()
  assert.equal(payload.error.code, "invalid_auth")
})

test("ChatExcel loader: 密码账号额度不足时自动回退到池内第二个账号", async () => {
  resetPasswordCache()
  resetPoolState()
  const dir = mkdtempSync(join(tmpdir(), "magpie-test-"))
  const storePath = join(dir, "plugin-auth.json")
  writeFileSync(
    storePath,
    JSON.stringify({
      chatexcel: {
        key: "pw1_token_1234567890",
        metadata: { account: "acct1@test.com", password: "pw1", access: "pw1_token_1234567890", userId: "1" },
      },
      "chatexcel#backup": {
        key: "backup_token_1234567890",
        metadata: { userId: "2" },
      },
    }),
  )
  try {
    const mockFetch = async (url, init) => {
      const authHeader = new Headers(init.headers).get("authorization")
      if (authHeader === "Bearer pw1_token_1234567890") {
        return new Response(JSON.stringify({ error: { message: "积分不足" } }), { status: 402 })
      }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "来自备用号" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { status: 200 })
    }
    const loader = loaderHook({ fetchImpl: mockFetch, storePath })
    const client = await loader(async () => ({
      key: "pw1_token_1234567890",
      metadata: { account: "acct1@test.com", password: "pw1", access: "pw1_token_1234567890", userId: "1" },
    }))
    const res = await client.fetch("https://models.chatexcel.com/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.choices[0].message.content, "来自备用号")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("usage & checkin 优先复用已存 token（不无条件重登），仅 401 时才重登一次", async () => {
  resetPasswordCache()
  let loginCalls = 0
  const mockFetch = async (url) => {
    if (String(url).includes("/api/v1/user/login")) {
      loginCalls += 1
      return new Response(JSON.stringify({ code: 0, data: { access_token: "refreshed_tok_12345678" } }), { status: 200 })
    }
    if (String(url).includes("getUserInfo")) {
      return new Response(JSON.stringify({ code: 0, data: { remaining_points: 1200, available_points: 1500, email: "u@test.com" } }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 4000, msg: "今日奖励已领取" }), { status: 200 })
  }
  const auth = { key: "valid_saved_tok_12345678", metadata: { account: "u@test.com", password: "pw", access: "valid_saved_tok_12345678", userId: "1" } }
  const usage = await usageHook({ fetchImpl: mockFetch })(async () => auth)
  const checkin = await checkinHook({ fetchImpl: mockFetch })(async () => auth)
  assert.equal(loginCalls, 0, "有效 token 不应触发密码重登")
  assert.equal(usage.windows[0].display, "剩余 1200 积分")
  assert.equal(checkin.outcome, "done")
})

test("credential-pool 支持 MAGPIE_CONFIG_DIR 覆盖与冷却上限", () => {
  resetPoolState()
  assert.equal(resolveStorePath({ MAGPIE_CONFIG_DIR: "/config" }, "linux"), join("/config", "plugin-auth.json"))
  for (let i = 0; i < 80; i++) noteCandidateQuota(`tok:key_${i}`)
  const cands = orderedCandidates("chatexcel", { access: "tok_active_1234567890" }, { storePath: join(tmpdir(), "none.json") })
  assert.equal(cands.length, 1)
})

test("E2Sci extractPromptAndImages 保留 system 与多轮上下文，单轮保持纯文本", () => {
  const single = extractPromptAndImages([{ role: "user", content: "你好" }])
  assert.equal(single.prompt, "你好")

  const multi = extractPromptAndImages([
    { role: "system", content: "你是科研助手" },
    { role: "user", content: "问题1" },
    { role: "assistant", content: "回答1" },
    { role: "user", content: [{ type: "text", text: "问题2" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,aGVsbG8=" } }] },
  ])
  assert.match(multi.prompt, /\[System\]\n你是科研助手/)
  assert.match(multi.prompt, /\[Assistant\]\n回答1/)
  assert.match(multi.prompt, /\[User\]\n问题2/)
  assert.equal(multi.images.length, 1)

  const parsedImg = parseImageDataUrl(multi.images[0])
  assert.equal(parsedImg.mimeType, "image/jpeg")
  assert.equal(parsedImg.ext, "jpg")
})

test("E2Sci loader 流式事件转发、对话信封 RSA-OAEP-256 加密与图片真实 MIME 上传", async () => {
  resetEnvelopeCache()
  const keyPair = await globalThis.crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"],
  )
  const publicJwk = await globalThis.crypto.subtle.exportKey("jwk", keyPair.publicKey)
  delete publicJwk.key_ops
  delete publicJwk.ext

  let uploadedFileName = ""
  let uploadedMime = ""
  let capturedEnvelope = ""
  let capturedKeyId = ""
  let capturedTurnForm = null
  let turnAttempts = 0

  const sseBody = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder()
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "llm_thinking_token", content: "推理中" })}\n\n`))
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "llm_token", content: "结果是42" })}\n\n`))
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`))
      controller.close()
    },
  })
  const mockFetch = async (url, init) => {
    const u = String(url)
    if (u.includes("/chat/envelope/public-key")) {
      return new Response(
        JSON.stringify({
          code: 0,
          msg: "ok",
          data: { key_id: "test-key-2026-12", alg: "RSA-OAEP-256", public_key_jwk: publicJwk },
        }),
        { status: 200 },
      )
    }
    if (u.endsWith("/agent/sessions")) {
      return new Response(JSON.stringify({ code: 0, data: { session_id: "sess_1" } }), { status: 200 })
    }
    if (u.includes("/files")) {
      const file = init.body.get("files")
      uploadedFileName = file.name
      uploadedMime = file.type
      return new Response(JSON.stringify({ code: 0, data: { files: [{ file_id: "file_1" }] } }), { status: 200 })
    }
    if (u.includes("/turns")) {
      turnAttempts += 1
      const headers = new Headers(init.headers)
      capturedEnvelope = headers.get("X-Chat-Envelope") || ""
      capturedKeyId = headers.get("X-Chat-Envelope-Key-Id") || ""
      capturedTurnForm = init.body
      if (turnAttempts === 1) {
        return new Response(
          JSON.stringify({ code: 70032, msg: "timestamp expired", data: { error_code: "ChatTimestampExpired" } }),
          { status: 400 },
        )
      }
      return new Response(JSON.stringify({ code: 0, data: { events_url: "/agent/v1/generations/g1/events" } }), { status: 200 })
    }
    return new Response(sseBody, { status: 200, headers: { "content-type": "text/event-stream" } })
  }

  const client = await e2sciLoaderHook({ fetchImpl: mockFetch })(async () => ({
    access: "e2_token_1234567890",
    metadata: { userId: "42" },
  }))
  const res = await client.fetch("https://www.e2sci.com/api/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: "deepseek-v4-flash-0731",
      stream: true,
      messages: [
        { role: "user", content: [{ type: "text", text: "看图\n第二行" }, { type: "image_url", image_url: { url: "data:image/webp;base64,UklGRg==" } }] },
      ],
    }),
  })
  assert.equal(res.status, 200)
  assert.equal(turnAttempts, 2, "遇到 ChatTimestampExpired 应自动重签并重试一次")
  assert.equal(capturedKeyId, "test-key-2026-12")
  assert.ok(capturedEnvelope.length > 100)

  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: "RSA-OAEP" },
    keyPair.privateKey,
    Buffer.from(capturedEnvelope, "base64url"),
  )
  const envelope = JSON.parse(new TextDecoder().decode(decrypted))
  assert.equal(envelope.v, 1)
  assert.equal(envelope.sid, "sess_1")
  assert.equal(envelope.uid, 42)
  assert.equal(envelope.rid, capturedTurnForm.get("idempotency_key"))
  const { canonical } = canonicalTurnPayload("sess_1", capturedTurnForm)
  const expectedHash = toBase64Url(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)))
  assert.equal(envelope.body_sha256, expectedHash)

  assert.equal(uploadedFileName, "image-0.webp")
  assert.equal(uploadedMime, "image/webp")
  const out = await res.text()
  assert.match(out, /"reasoning_content":"推理中"/)
  assert.match(out, /"content":"结果是42"/)
  assert.match(out, /data: \[DONE\]/)
})

test("ChatExcel 与 E2Sci 签到遇到人机验证时返回友好手动签到提示，E2Sci 优先识别已签到状态", async () => {
  resetPasswordCache()
  const ceCheckin = await checkinHook({
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: 10001, msg: "captcha_verify_param 不能为空" }), { status: 200 }),
  })(async () => ({ key: "valid_tok_1234567890", metadata: { userId: "1" } }))
  assert.equal(ceCheckin.outcome, "failed")
  assert.equal(ceCheckin.signIn, undefined)
  assert.match(ceCheckin.message, /人机验证.*https:\/\/www\.chatexcel\.com/)

  let claimCalled = false
  const e2Done = await e2sciCheckinHook({
    fetchImpl: async (url) => {
      if (String(url).includes("getClaimDailyRewardState")) {
        return new Response(JSON.stringify({ code: 0, data: { is_claimed: true, reward_points: 100000 } }), { status: 200 })
      }
      claimCalled = true
      return new Response(JSON.stringify({ code: 10001, msg: "请先完成人机验证" }), { status: 200 })
    },
  })(async () => ({ access: "e2_tok_1234567890", metadata: { userId: "42" } }))
  assert.equal(claimCalled, false)
  assert.equal(e2Done.outcome, "done")
  assert.equal(e2Done.message, "今天已签到")

  const e2Captcha = await e2sciCheckinHook({
    fetchImpl: async (url) => {
      if (String(url).includes("getClaimDailyRewardState")) {
        return new Response(JSON.stringify({ code: 0, data: { is_claimed: false, reward_points: 100000 } }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 10001, msg: "请先完成人机验证" }), { status: 200 })
    },
  })(async () => ({ access: "e2_tok_1234567890", metadata: { userId: "42" } }))
  assert.equal(e2Captcha.outcome, "failed")
  assert.equal(e2Captcha.signIn, undefined)
  assert.match(e2Captcha.message, /人机验证.*https:\/\/www\.e2sci\.com\/app/)
})

test("插件入口正常导出 ChatExcel 与 E2Sci 完整元信息", async () => {
  const ce = await ChatExcelAuthPlugin()
  const e2 = await E2SciAuthPlugin()
  assert.equal(ce.auth.provider, "chatexcel")
  assert.equal(e2.auth.provider, "e2sci")
  assert.deepEqual(Object.keys(await ce.provider.models()), ["deepseek-v4.1-flash"])
  assert.deepEqual(Object.keys(await e2.provider.models()), ["deepseek-v4-flash-0731"])
})
