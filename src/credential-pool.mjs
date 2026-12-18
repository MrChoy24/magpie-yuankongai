import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const QUOTA_COOLDOWN_MS = 5 * 60_000
const STORE_CACHE_MS = 15_000
const MAX_COOLDOWN_KEYS = 64

let cachedStorePath = ""
let cachedStore = null
let cachedAt = 0

const lastGoodKey = new Map()
const quotaUntil = new Map()

// 兼容桌面端与 Docker（如 /config/plugin-auth.json）以及自定义 MAGPIE_CONFIG_DIR
export function resolveStorePath(env = process.env, platformName = process.platform) {
  const explicit = String(env?.MAGPIE_CONFIG_DIR ?? "").trim()
  if (explicit) return join(explicit, "plugin-auth.json")
  const xdg = String(env?.XDG_CONFIG_HOME ?? "").trim()
  if (xdg) return join(xdg, "magpie", "plugin-auth.json")
  if (platformName !== "win32" && existsSync("/config/plugin-auth.json")) {
    return "/config/plugin-auth.json"
  }
  return join(homedir(), ".config", "magpie", "plugin-auth.json")
}

function readStore(storePath) {
  const path = storePath || resolveStorePath()
  const now = Date.now()
  if (cachedStore && cachedStorePath === path && now - cachedAt < STORE_CACHE_MS) {
    return cachedStore
  }
  try {
    cachedStore = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    cachedStore = {}
  }
  cachedStorePath = path
  cachedAt = now
  return cachedStore
}

function normalizeCandidate(entry) {
  if (!entry || typeof entry !== "object") return null
  const md = entry.metadata ?? {}
  const accessToken = String(entry.access ?? entry.key ?? md.access ?? "").trim()
  const account = String(md.account ?? entry.account ?? "").trim()
  const password = String(md.password ?? entry.password ?? "")
  const isPasswordAccount = Boolean(account && password)
  if (!isPasswordAccount && !accessToken) return null
  const key = isPasswordAccount ? `pw:${account}` : `tok:${accessToken}`
  return {
    key,
    accessToken,
    userId: String(md.userId ?? md.id ?? entry.uid ?? "").trim(),
    email: String(md.email ?? "").trim(),
    account,
    password,
    isPasswordAccount,
  }
}

export function credentialCandidates(provider, current, { storePath } = {}) {
  const result = []
  const seen = new Set()
  const add = (entry) => {
    const normalized = normalizeCandidate(entry)
    if (!normalized || seen.has(normalized.key)) return
    seen.add(normalized.key)
    result.push(normalized)
  }
  add(current)
  for (const [storeKey, entry] of Object.entries(readStore(storePath))) {
    if (storeKey === provider || storeKey.startsWith(`${provider}#`)) add(entry)
  }
  return result
}

export function orderedCandidates(provider, current, { storePath } = {}) {
  const now = Date.now()
  const all = credentialCandidates(provider, current, { storePath })
  const good = lastGoodKey.get(provider)
  const fresh = all.filter((candidate) => (quotaUntil.get(candidate.key) ?? 0) <= now)
  const pool = fresh.length > 0 ? fresh : all
  if (!good) return pool
  const preferred = pool.find((candidate) => candidate.key === good)
  return preferred ? [preferred, ...pool.filter((candidate) => candidate !== preferred)] : pool
}

export function noteCandidateSuccess(provider, candidateKey) {
  if (!candidateKey) return
  lastGoodKey.set(provider, candidateKey)
  quotaUntil.delete(candidateKey)
}

export function noteCandidateQuota(candidateKey) {
  if (!candidateKey) return
  const now = Date.now()
  for (const [key, until] of quotaUntil) if (until <= now) quotaUntil.delete(key)
  if (!quotaUntil.has(candidateKey) && quotaUntil.size >= MAX_COOLDOWN_KEYS) {
    quotaUntil.delete(quotaUntil.keys().next().value)
  }
  quotaUntil.set(candidateKey, now + QUOTA_COOLDOWN_MS)
}

export function resetPoolState() {
  cachedStorePath = ""
  cachedStore = null
  cachedAt = 0
  lastGoodKey.clear()
  quotaUntil.clear()
}
