# 元空AI · magpie 插件（自主维护版 v0.5.1）

把元空AI 的两条产品线接进 [magpie](https://usemagpie.ai)。本项目基于原作者 [leakmyname/magpie-yuankongai](https://github.com/leakmyname/magpie-yuankongai)（MIT 协议，`v0.2.8`）并整合社区密码自动续期方案重构加固，补充了自动化回归测试与上游接口契约探活工具。

## 渠道

| 渠道 | provider | 登录方式 | 模型 |
|---|---|---|---|
| 酷表 ChatExcel | `chatexcel` | 账号密码登录（自动续期）、输入 Token / Cookie / 网址、浏览器登录、从本机导入 | `deepseek-v4.1-flash` |
| E2Sci | `e2sci` | 输入 Token / Cookie / 网址、浏览器登录 | `deepseek-v4-flash-0731` |

## 酷表 ChatExcel

- 上下文 1,048,566，输出 65,536，支持推理与 `tool_calls`（流式与非流式均支持）
- 每天签到 1,500 积分（上游已开启人机验证时需前往官网手动签到）；多账号自动回退（含密码账号与 Token 账号混排）
- 密码账号内置单飞登录锁（Single-Flight Lock），避免并发请求与积分查询互相顶号
- 积分不足返回 `402 quota_exceeded`，鉴权全部失效返回 `401 invalid_auth`

## E2Sci

- 上下文 1,000,000，输出 65,536，支持图片输入（自动识别 MIME，支持 `data:` 与远程 URL）与流式推理
- 支持多轮对话、`system` 提示词上下文透传及 `X-Chat-Envelope`（RSA-OAEP-256）请求信封签名
- 每天签到 100,000 积分（上游已开启人机验证时需前往官网手动签到；插件会自动识别当天已手动签到状态）
- 使用 E2SCI 会话 / turn / SSE 事件协议，非 OpenAI 兼容网关（客户端传入 `tools` 会被忽略）

## 安装与日常维护

```bash
# 从 GitHub 安装
magpie plugin add github:MrChoy24/magpie-yuankongai

# 运行零依赖单元测试
npm test

# 一键探测上游接口与 RSA 公钥健康状态（只读、不扣积分）
npm run probe
```

详细维护排障手册见 [MAINTAINING.md](./MAINTAINING.md)。

## 许可

MIT（保留原作者 `baijiu` 版权声明）
