import { readFileSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { APP_DATA_DIR, PROVIDER_NAME } from "./context.mjs"

const TOKEN_PATTERNS = [
  /"access_token"\s*:\s*"([A-Za-z0-9._~-]{16,})"/gu,
  /access_token[^A-Za-z0-9]{0,32}([A-Za-z0-9._~-]{16,})/gu,
]

const USER_ID_PATTERNS = [/"id"\s*:\s*(\d{3,})/u, /"user_id"\s*:\s*(\d{3,})/u]
const EMAIL_PATTERNS = [/"email"\s*:\s*"([^"]+)"/u]

export const LOCAL_IMPORT_HINT =
  `先打开并登录 ${PROVIDER_NAME} 桌面端，再点「从本机导入」；也可以改用「账号密码登录」或「浏览器登录」。`

export function localDataRoots(environment = process.env, platformName = process.platform) {
  if (platformName === "win32") {
    return [environment.APPDATA, environment.LOCALAPPDATA].filter(Boolean).map((root) => join(root, APP_DATA_DIR))
  }
  if (platformName === "darwin") {
    return [join(homedir(), "Library", "Application Support", APP_DATA_DIR)]
  }
  return [join(environment.XDG_CONFIG_HOME ?? join(homedir(), ".config"), APP_DATA_DIR)]
}

export function levelDbDirectories(environment = process.env, platformName = process.platform) {
  return localDataRoots(environment, platformName).map((root) => join(root, "Local Storage", "leveldb"))
}

function textVariants(buffer) {
  return [buffer.toString("latin1"), buffer.toString("utf16le")]
}

function firstMatch(patterns, text) {
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match) return String(match[1] ?? "")
  }
  return ""
}

export function tokensFromText(text) {
  const tokens = []
  for (const pattern of TOKEN_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const token = String(match[1] ?? "").replace(/[._~-]+$/u, "")
      if (token.length >= 16 && !tokens.includes(token)) tokens.push(token)
    }
  }
  return tokens
}

export function importLocalCredentials({ environment = process.env, platformName = process.platform, directories } = {}) {
  const paths = directories ?? levelDbDirectories(environment, platformName)
  const credentials = []
  let userId = ""
  let email = ""
  for (const directory of paths) {
    let names = []
    try {
      names = readdirSync(directory)
    } catch {
      continue
    }
    for (const name of names) {
      if (!/\.(?:log|ldb)$/iu.test(name)) continue
      let buffer
      try {
        buffer = readFileSync(join(directory, name))
      } catch {
        continue
      }
      for (const text of textVariants(buffer)) {
        userId ||= firstMatch(USER_ID_PATTERNS, text)
        email ||= firstMatch(EMAIL_PATTERNS, text)
        for (const token of tokensFromText(text)) {
          if (credentials.some((credential) => credential.token === token)) continue
          credentials.push({ token, label: email || `本机 ${PROVIDER_NAME}`, source: "leveldb" })
        }
      }
    }
  }
  if (credentials.length === 0) return { ok: false, error: LOCAL_IMPORT_HINT, credentials: [] }
  return { ok: true, credentials: credentials.map((credential) => ({ ...credential, userId, email })) }
}
