# 元空 AI (`magpie-yuankongai`) 长期维护手册

原作者已停止维护后，持续可用该插件的核心原则只有一条：**插件本质上是「客户端协议适配层」，90% 的失效都来自元空 AI 上游 5 类固定变更之一**。遇到故障时按本手册逐项排查，通常 5~15 分钟即可修复。

---

## 一、日常故障排查第一动作

每次出现对话失败、无法登录或积分异常，**先跑只读探活，不要盲改代码**：

```powershell
# 1. 匿名探活上游端点与契约
npm run probe

# 2. 若本机已登录，附带校验本地凭证状态（不扣积分、不打印密钥）
node scripts/probe-upstream.mjs --with-auth

# 3. 修改代码后跑回归测试
npm test
```

---

## 二、5 类常见上游变更与精准修复指南

### 1. 模型升级或改名（最常见）
- **现象**：返回 `400/404 model not found`，或网页端已切换到新模型。
- **定位**：在浏览器打开 `www.chatexcel.com` 或 `www.e2sci.com`，按 `F12 -> Network`，发送一条测试消息，查看请求体/响应里的 `model` 字段。
- **改动文件**：
  - ChatExcel：`src/context.mjs` 的 `MODEL_ID`、`MODEL_CONTEXT`、`MODEL_OUTPUT`
  - E2Sci：`src/e2sci/context.mjs` 的 `MODEL_ID`、`MODEL_CONTEXT`、`MODEL_OUTPUT`
  - 若需新增多模型，直接在对应 `modelsTable()` 中追加条目即可。

### 2. ChatExcel 密码登录失效 / RSA 公钥轮换
- **现象**：密码登录报错（密码错误或解密失败），但网页端同一账号密码正常登录；或 `npm run probe` 提示 RSA 公钥变更。
- **定位**：打开 `https://www.chatexcel.com/login` → `F12 -> Network` 拦截 `POST /api/v1/user/login`，确认：
  1. 字段名是否仍为 `account_number` 和 `encrypted_password`；
  2. 在前端 JS bundle 搜索 `BEGIN PUBLIC KEY` 或 `JSEncrypt`，提取最新公钥模数 `n`。
- **热修复 / 永久修复**：
  - 临时应急：设置环境变量 `CHATEXCEL_RSA_MODULUS=<十进制或0x十六进制模数>` 无需改代码即可生效。
  - 永久更新：替换 `src/password-login.mjs` 顶部的 `DEFAULT_PUB_N`。
  - 兜底绕过：若上游增加图形验证码导致密码接口彻底不可用，直接改用「输入 Token / Cookie / 网址」或「浏览器登录」即可继续使用对话链路。

### 3. 对话网关 URL / Header / SSE 字段变更
- **ChatExcel 排查点**：
  - 网关：`src/context.mjs` 中的 `MODEL_BASE`（当前为 `https://models.chatexcel.com/v1`）
  - 鉴权头：`src/hooks/loader.mjs` 中的 `Authorization: Bearer <token>` 与 `X-Uid`
  - 额度错误判定：`quotaFailure()` 中的 HTTP 状态码与关键词正则
- **E2Sci 排查点**：
  - 四步链路全部集中在 `src/e2sci/hooks.mjs`：
    1. 创建会话：`POST /agent/sessions`（检查返回的 `data.session_id`）
    2. 上传图片：`POST /agent/sessions/{id}/files`（检查返回的 `data.files[0].file_id`）
    3. 发起轮次：`POST /agent/v1/sessions/{id}/turns`（检查返回的 `data.events_url`）
    4. 拉取事件流：`GET {events_url}`（检查 SSE 事件 `type` 是否仍为 `llm_thinking_token` / `llm_token` / `llm_message` / `final_response` / `done`）

### 4. 查积分或每日签到接口变更
- **定位**：网页端打开 F12，分别刷新页面和点击「每日签到」，核对请求路径与返回字段：
  - ChatExcel：`src/account.mjs`（`/api/v1/user/getUserInfo`、`/api/v1/user/claimYourDailyReward`、`remaining_points`、`code === 4000`）
  - E2Sci：`src/e2sci/account.mjs`（`/api/v1/user/getUserInfo`、`/api/v1/points/getClaimDailyRewardState`、`/api/v1/points/claimYourDailyReward`）

### 5. Magpie 本体升级导致插件钩子签名变动
- **定位**：运行 `magpie plugin list` 看加载报错；直接对照本机已装的官方社区插件源码（如 `C:\Users\Choy\.config\magpie\plugins\node_modules\@magpie-community\opencode-codearts-auth`）核对 `index.mjs` 导出结构（`config` / `auth.{provider, icon, maxConcurrency, methods, loader, usage, checkin, refresh}` / `provider.{id, models}`）。

---

## 三、本地与多机发布流程

### 本机 Windows（开发 & 日常使用）
```powershell
npm test
npm run probe
magpie plugin add github:MrChoy24/magpie-yuankongai
magpie plugin list
```

### 远程 Docker 服务器（例如 119 服务器 `/opt/magpie`）
1. 在容器内执行 `magpie plugin add github:MrChoy24/magpie-yuankongai`。
2. 后续更新只需在容器内执行 `magpie plugin update`。
3. 容器内多账号回退会自动识别 `/config/plugin-auth.json` 或 `MAGPIE_CONFIG_DIR` 环境变量，无需改代码。
