import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LOGIN_URL, PROVIDER_NAME } from "./context.mjs"

const PROFILE_PREFIX = "magpie-e2sci-"
const START_TIMEOUT_MS = 30_000
const LOGIN_TIMEOUT_MS = 5 * 60_000
const BROWSER_ENV = "E2SCI_BROWSER"

export function browserCandidates(environment = process.env, platformName = process.platform) {
  const candidates = []
  if (environment?.[BROWSER_ENV]) candidates.push(environment[BROWSER_ENV])
  if (platformName === "win32") {
    for (const root of [environment.LOCALAPPDATA, environment.PROGRAMFILES, environment["PROGRAMFILES(X86)"]].filter(Boolean)) {
      candidates.push(join(root, "Google", "Chrome", "Application", "chrome.exe"))
      candidates.push(join(root, "Microsoft", "Edge", "Application", "msedge.exe"))
      candidates.push(join(root, "Chromium", "Application", "chrome.exe"))
    }
  } else if (platformName === "darwin") {
    for (const name of ["Google Chrome", "Microsoft Edge", "Chromium"]) {
      candidates.push(`/Applications/${name}.app/Contents/MacOS/${name}`)
    }
  } else {
    candidates.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge")
  }
  return [...new Set(candidates)].filter((candidate) => existsSync(candidate))
}

const READ_EXPRESSION = `(() => {
  const direct = localStorage.getItem("access_token") || localStorage.getItem("accessToken");
  if (direct) return JSON.stringify({ token: direct });
  for (const value of Object.values(localStorage)) {
    if (typeof value !== "string") continue;
    const matched = /"access_?[Tt]oken"\\s*:\\s*"([^"]+)"/.exec(value);
    if (matched) return JSON.stringify({ token: matched[1] });
  }
  return JSON.stringify({ token: "" });
})()`

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function readToken(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page =
    targets.find((target) => target.type === "page" && String(target.url).includes("e2sci.com")) ||
    targets.find((target) => target.type === "page")
  if (!page) return ""
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true })
    socket.addEventListener("error", () => reject(new Error("CDP WebSocket 连接失败")), { once: true })
  })
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP 读取超时")), 10_000)
      socket.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data))
        if (message.id !== 1) return
        clearTimeout(timer)
        resolve(message?.result?.result?.value ?? "")
      })
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: READ_EXPRESSION, returnByValue: true } }))
    })
    return JSON.parse(result || "{}").token ?? ""
  } finally {
    socket.close()
  }
}

export async function browserLogin({
  url = LOGIN_URL,
  timeoutMs = LOGIN_TIMEOUT_MS,
  startTimeoutMs = START_TIMEOUT_MS,
  environment = process.env,
  platformName = process.platform,
  verifyToken = async () => ({ ok: true }),
  signal,
} = {}) {
  const executable = browserCandidates(environment, platformName)[0]
  if (!executable) return { type: "failed", error: `没有找到 Chromium 浏览器。装 Chrome / Edge，或设置 ${BROWSER_ENV}。` }
  const profile = mkdtempSync(join(tmpdir(), PROFILE_PREFIX))
  const child = spawn(
    executable,
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-blink-features=AutomationControlled",
      "--exclude-switches=enable-automation",
      "--no-proxy-server",
      "--lang=zh-CN",
      url,
    ],
    { stdio: "ignore", windowsHide: false },
  )

  const close = async () => {
    if (platformName === "win32" && child.pid) {
      try {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true })
      } catch {}
    }
    try {
      child.kill()
    } catch {}
    await sleep(300)
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {}
  }

  try {
    const portFile = join(profile, "DevToolsActivePort")
    const deadline = Date.now() + startTimeoutMs
    let port = 0
    while (Date.now() < deadline) {
      if (signal?.aborted) return { type: "failed", error: "登录已取消" }
      if (existsSync(portFile)) {
        const value = Number(readFileSync(portFile, "utf8").split(/\r?\n/)[0])
        if (Number.isFinite(value) && value > 0) {
          port = value
          break
        }
      }
      await sleep(200)
    }
    if (!port) return { type: "failed", error: "浏览器没有打开调试端口。" }

    const loginDeadline = Date.now() + timeoutMs
    const rejected = new Set()
    let lastError = ""
    while (Date.now() < loginDeadline) {
      if (signal?.aborted) return { type: "failed", error: "登录已取消" }
      try {
        const token = await readToken(port)
        if (token && !rejected.has(token)) {
          const verification = await verifyToken(token, { signal })
          if (verification?.ok) return { type: "success", access: token, metadata: verification.metadata ?? {} }
          if (verification?.retryable) lastError = String(verification.message ?? "校验暂时失败")
          else rejected.add(token)
        }
      } catch (error) {
        lastError = String(error?.message ?? error)
      }
      await sleep(1000)
    }
    return { type: "failed", error: lastError || `等待登录超时，请在浏览器里完成 ${PROVIDER_NAME} 登录。` }
  } finally {
    await close()
  }
}
