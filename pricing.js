// OpenCode Go price catalog: fetched from the public models endpoint, cached, with a bundled snapshot fallback.
// Request: GET https://opencode.ai/inference/go/v1/models (public, no credentials sent).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export { goPriceFor } from "./usage.js"

export const GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models"
const BUNDLED = JSON.parse(readFileSync(new URL("./go-prices.json", import.meta.url), "utf8"))
export const BUNDLED_GO_PRICES = BUNDLED.models

export function goPricesCachePath() {
  return join(homedir(), ".cache", "opencode", "usage-tracker", "go-prices.json")
}

/** Keeps only the fields pricing needs from the endpoint payload. */
export function trimGoModels(payload) {
  const list = Array.isArray(payload?.data) ? payload.data : []
  return list.flatMap((m) =>
    m && typeof m.id === "string" && m.cost && typeof m.cost === "object"
      ? [{ id: m.id, name: typeof m.name === "string" ? m.name : m.id, cost: m.cost }]
      : [],
  )
}

function readCache(cacheFile) {
  try {
    const data = JSON.parse(readFileSync(cacheFile, "utf8"))
    if (data && Array.isArray(data.models) && typeof data.fetchedAt === "number" && data.models.length > 0) return data
  } catch {
    // No cache yet or unreadable: fall through to the network.
  }
  return undefined
}

/**
 * Returns `{ models, source }` where models is the Go catalog array. Uses the cache when fresh,
 * otherwise fetches the public price list; on failure falls back to a stale cache or the bundled snapshot.
 */
export async function loadGoPrices(options = {}) {
  const cacheFile = options.cacheFile ?? goPricesCachePath()
  const now = options.now ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? 24 * 60 * 60 * 1000
  const cached = readCache(cacheFile)
  if (cached && now >= cached.fetchedAt && now - cached.fetchedAt < maxAgeMs) {
    return { models: cached.models, source: "cache" }
  }
  try {
    const fetchImpl = options.fetchImpl ?? fetch
    const response = await fetchImpl(GO_MODELS_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const models = trimGoModels(await response.json())
    if (models.length === 0) throw new Error("empty price catalog")
    try {
      mkdirSync(dirname(cacheFile), { recursive: true })
      writeFileSync(cacheFile, JSON.stringify({ fetchedAt: now, models }))
    } catch {
      // Cache write is best effort; pricing still works from memory.
    }
    return { models, source: "network" }
  } catch (error) {
    if (cached) return { models: cached.models, source: "stale-cache" }
    return {
      models: BUNDLED_GO_PRICES,
      source: "bundled",
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
