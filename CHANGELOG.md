# 更新记录

## 0.5.1 — 2026-12-19

- 修复 E2Sci 发起任务报 `70032 ChatEnvelopeMissing`（`chat envelope is required`）：新增 `src/e2sci/chat-envelope.mjs`，自动拉取 `/agent/chat/envelope/public-key`（RSA-OAEP-256，缓存 5 分钟），对 `/turns` 规范请求体计算 SHA-256 并加密封装 `X-Chat-Envelope` 与 `X-Chat-Envelope-Key-Id` 请求头
- E2Sci `/turns` 请求体升级为与官方网页端一致的 `FormData`（含 `client_type`、`language`、`timestamp`），遇 `ChatEnvelopeMissing` / `ChatTimestampExpired` / `ChatNonceReplay` 自动刷新公钥/重签重试一次
- 签到优雅降级：E2Sci 签到前优先查询 `getClaimDailyRewardState`（网页端已手动签到时直接显示「今天已签到」）；ChatExcel 与 E2Sci 触发上游人机验证（`captcha_verify_param` / `请先完成人机验证`）时返回清晰中文引导提示，不再误标登录态失效
- 探活脚本 `scripts/probe-upstream.mjs` 新增 E2Sci 对话信封公钥校验项，测试套件新增真实 3072-bit RSA-OAEP 加解密与签到人机验证降级单测

## 0.5.0 — 2026-12-19

- 整合原作者 `v0.2.8`（Cookie `userInfo` 解析）与社区 `v0.4.2`（ChatExcel RSA 账号密码自动续期、E2Sci 手动粘贴登录）
- 修复并发登录互相顶号：`src/password-login.mjs` 引入单飞锁（Single-Flight Lock）与内存 Token 缓存，`usage` / `checkin` 优先复用有效 Token，仅在 401 失效时单次重登
- 修复 401 重登重试破坏流式输出：流式请求重试成功后直接透传上游 SSE 流，不再整段缓冲
- 修复非流式请求丢失 `tool_calls`：`parseSseMessage` 完整聚合流式 `delta.tool_calls`
- 修复 401 鉴权失败误报为 `402 quota_exceeded`，精准区分额度耗尽与登录失效
- 修复密码账号绕过多账号冷却回退池的问题，并支持 `MAGPIE_CONFIG_DIR` / `XDG_CONFIG_HOME` / Docker `/config/plugin-auth.json`
- 修复 E2Sci 静默丢弃 `system` 与多轮 `assistant` 历史消息的问题，并按真实 MIME 类型上传图片
- 新增 `scripts/probe-upstream.mjs` 上游契约探活脚本、`tests/plugin.test.mjs` 回归测试套件与 `MAINTAINING.md` 维护手册

## 0.2.8 — 2026-12-05

- ChatExcel 新增「输入 Token」登录：直接粘贴 `access_token`、含 `access_token=...` 的 Cookie 串、或含 `userInfo` 的 Cookie，自动提取 token 后经 `getUserInfo` 校验再保存，与浏览器登录、本机导入等价
- 三种登录方式共用同一套 token 校验和账号元数据，签到与账号回退无需改动

## 0.2.7 — 2026-12-05

- 账号回退的额度冷却 Map 增加过期清理与 64 键上限，避免长期运行后按 token 累积
- 正常行为不变；仍保留最近成功账号与 5 分钟冷却

## 0.2.6 — 2026-12-05

- 渠道元数据集中到 `package.json` 的 `magpie.providers`：渠道 ID、显示名、官网、并发都在一处；代码只读这份清单，改名字不再搜全仓
- ChatExcel 与 E2Sci 的登录提示、错误文案、账号回退名都使用清单里的渠道名，不再写死
- 两个渠道的 provider 配置合并为同一个 `configureProvider`，`name/website/api/models` 只传一次；E2Sci 积分百分比计算去掉恒真条件
- E2Sci 流式请求改为边读上游 SSE 边转发 OpenAI SSE，不再等整段回答结束才返回；首包时间从整段完成时间降到首个 `llm_token`
- E2Sci 多图上传改为并行；仍按原顺序提交 `input_file_ids`

## 0.2.5 — 2026-12-04

- ChatExcel 账号自动回退：首选账号积分不足时，按 `plugin-auth.json` 里同 provider 的其它账号依次重试，不再直接报 402

## 0.2.4 — 2026-12-04

- ChatExcel 推理等级实测：`low` / `high` / `max` 都可用；`maxConcurrency` 设为 20

## 0.2.3 — 2026-12-04

- 推理等级：`low` / `high` / `max`，默认 `max`；`maxConcurrency` 设为 10

## 0.2.2 — 2026-12-04

- E2Sci 视觉：图片先上传到会话 `/agent/sessions/{id}/files`，再以 `input_file_ids` 随 turn 发送
- E2Sci 每日签到：`/api/v1/points/getClaimDailyRewardState` 与 `/api/v1/points/claimYourDailyReward`，每天 100,000 积分
- 模型改为真实 ID `deepseek-v4-flash-0731`，上下文 1,000,000，输出 65,536

## 0.2.1 — 2026-12-04

- E2Sci 改为真实模型 ID `deepseek-v4-flash-0731`，对话链路打通

## 0.2.0 — 2026-12-04

- 插件改名为 `magpie-yuankongai`，一个包提供 `chatexcel` 与 `e2sci` 双渠道
