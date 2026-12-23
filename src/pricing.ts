// OpenCode Go price catalog: fetched from the public models endpoint, cached, with a bundled snapshot fallback.
// Request: GET https://opencode.ai/inference/go/v1/models (public, no credentials sent).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { pad2 } from "./format.ts"
import { isFiniteNumber, isRecord } from "./guards.ts"

export const GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models"

export interface UsageTokens {
  input?: number
  output?: number
  reasoning?: number
  cacheRead?: number
  cacheWrite?: number
}

export interface PricingNotice {
  tone: "peak" | "off-peak"
  label: string
  detail: string
}

interface GoPriceCacheEntry {
  readonly write?: number | Readonly<Record<string, number>>
  readonly read?: number
}

interface GoPriceOverride {
  readonly when?: unknown
  readonly price?: number
  readonly cache?: GoPriceCacheEntry
}

interface GoPriceSide {
  readonly price?: number
  readonly cache?: GoPriceCacheEntry
  readonly overrides?: readonly GoPriceOverride[]
}

interface GoPriceText {
  readonly input?: GoPriceSide
  readonly output?: GoPriceSide
}

interface GoMultiplier {
  readonly when?: unknown
  readonly factor?: number
}

export interface GoModelCost {
  readonly text?: GoPriceText
  readonly multipliers?: readonly GoMultiplier[]
}

export interface GoModel {
  readonly id: string
  readonly name?: string
  readonly cost?: GoModelCost
}

export interface LoadGoPricesResult {
  readonly models: GoModel[]
  readonly source: "cache" | "network" | "stale-cache" | "bundled"
  readonly error?: string
}

export interface FetchResponseLike {
  readonly ok: boolean
  readonly status?: number
  json(): Promise<unknown>
}

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<FetchResponseLike>

export interface LoadGoPricesOptions {
  readonly cacheFile?: string
  readonly now?: number
  readonly maxAgeMs?: number
  readonly timeoutMs?: number
  readonly fetchImpl?: FetchLike
}

interface PriceContext {
  readonly day: string
  readonly minutes: number
  readonly context: number
}

interface MultiplierWindow {
  readonly days: number[]
  readonly ranges: readonly (readonly [number, number])[]
  readonly factor: number
}

const DAY_MS = 24 * 60 * 60 * 1000
const MINUTES_PER_DAY = 1440
const UTC_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const

function num(value: unknown): number | undefined {
  return isFiniteNumber(value) ? value : undefined
}

function utcMinutes(text: unknown): number {
  const [h, m] = String(text).split(":")
  return Number(h) * 60 + Number(m ?? 0)
}

function utcClock(at: number): { day: string; minutes: number } {
  const date = new Date(at)
  return {
    day: UTC_DAYS[date.getUTCDay()],
    minutes: date.getUTCHours() * 60 + date.getUTCMinutes(),
  }
}

function hourRange(hours: Record<string, unknown>): readonly [number, number] | undefined {
  let start = 0
  let end = MINUTES_PER_DAY
  for (const [key, adjust] of [
    ["gte", 0],
    ["gt", 1],
    ["lt", 0],
    ["lte", 1],
  ] as const) {
    const value = hours[key]
    if (value === undefined) continue
    const minutes = utcMinutes(value)
    if (!Number.isFinite(minutes)) return undefined
    if (key === "gte" || key === "gt") start = Math.max(start, minutes + adjust)
    else end = Math.min(end, minutes + adjust)
  }
  return [start, end]
}

function matchesWhen(when: unknown, ctx: PriceContext): boolean {
  if (!isRecord(when)) return false
  for (const [key, value] of Object.entries(when)) {
    if (key === "utc_days") {
      if (!isRecord(value) || !Array.isArray(value.in) || !value.in.includes(ctx.day)) return false
    } else if (key === "utc_hours") {
      if (!isRecord(value)) return false
      const range = hourRange(value)
      if (!range || range[0] >= range[1] || ctx.minutes < range[0] || ctx.minutes >= range[1]) return false
    } else if (key === "context") {
      if (!isRecord(value)) return false
      const size = ctx.context
      if (value.gt !== undefined && !(size > Number(value.gt))) return false
      if (value.gte !== undefined && !(size >= Number(value.gte))) return false
      if (value.lt !== undefined && !(size < Number(value.lt))) return false
      if (value.lte !== undefined && !(size <= Number(value.lte))) return false
    } else if (key === "any") {
      if (!Array.isArray(value) || !value.some((sub) => matchesWhen(sub, ctx))) return false
    } else if (key === "all") {
      if (!Array.isArray(value) || !value.every((sub) => matchesWhen(sub, ctx))) return false
    } else {
      return false
    }
  }
  return true
}

function writePriceOf(write: unknown): number | undefined {
  if (isFiniteNumber(write)) return write
  if (!isRecord(write)) return undefined
  const values = Object.values(write).filter(isFiniteNumber)
  return values.length > 0 ? Math.min(...values) : undefined
}

/**
 * OpenCode Go list price for one request, in USD. `model` is one entry of the Go catalog
 * (https://opencode.ai/inference/go/v1/models): cost.text prices per 1M tokens, context
 * overrides (tiers) and time-of-day multipliers. Reasoning tokens are billed as output.
 */
export function goPriceFor(model: GoModel | undefined, usage: UsageTokens, at: number): number {
  const text = model?.cost?.text
  if (!isRecord(text)) return 0
  const ctx: PriceContext = {
    ...utcClock(at),
    // Prompt size of this request; OpenCode's input excludes cached tokens.
    context: (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
  }
  const inputSide = isRecord(text.input) ? text.input : {}
  const outputSide = isRecord(text.output) ? text.output : {}
  const inputCache = isRecord(inputSide.cache) ? inputSide.cache : {}
  let inPrice = num(inputSide.price) ?? 0
  let outPrice = num(outputSide.price) ?? 0
  let readPrice = num(inputCache.read) ?? 0
  let writePrice = writePriceOf(inputCache.write) ?? 0

  for (const raw of Array.isArray(inputSide.overrides) ? inputSide.overrides : []) {
    if (!isRecord(raw) || !matchesWhen(raw.when, ctx)) continue
    const price = num(raw.price)
    if (price !== undefined) inPrice = price
    const cache = isRecord(raw.cache) ? raw.cache : {}
    const read = num(cache.read)
    if (read !== undefined) readPrice = read
    const write = writePriceOf(cache.write)
    if (write !== undefined) writePrice = write
  }
  for (const raw of Array.isArray(outputSide.overrides) ? outputSide.overrides : []) {
    if (!isRecord(raw) || !matchesWhen(raw.when, ctx)) continue
    const price = num(raw.price)
    if (price !== undefined) outPrice = price
  }

  let factor = 1
  const multipliers = model?.cost?.multipliers
  for (const raw of Array.isArray(multipliers) ? multipliers : []) {
    if (!isRecord(raw) || !matchesWhen(raw.when, ctx)) continue
    factor *= num(raw.factor) ?? 1
  }
  const amount =
    (usage.input ?? 0) * inPrice +
    ((usage.output ?? 0) + (usage.reasoning ?? 0)) * outPrice +
    (usage.cacheRead ?? 0) * readPrice +
    (usage.cacheWrite ?? 0) * writePrice
  return (amount * factor) / 1e6
}

function mergeRanges(ranges: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = ranges.map(([start, end]) => [start, end] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out: [number, number][] = []
  for (const [start, end] of sorted) {
    const last = out[out.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  return out
}

function intersectRanges(a: readonly (readonly [number, number])[], b: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = []
  for (const [s1, e1] of a) {
    for (const [s2, e2] of b) {
      const start = Math.max(s1, s2)
      const end = Math.min(e1, e2)
      if (start < end) out.push([start, end])
    }
  }
  return mergeRanges(out)
}

/** Minutes-of-day ranges matched by a time-only pricing `when` clause, or null when unsupported. */
function hourRanges(node: unknown): [number, number][] | null {
  if (!isRecord(node)) return null
  const keys = Object.keys(node)
  if (keys.length === 0) return [[0, MINUTES_PER_DAY]]
  if (keys.some((key) => !["utc_hours", "all", "any"].includes(key))) return null
  if (keys.includes("any")) {
    if (!Array.isArray(node.any)) return null
    let out: [number, number][] = []
    for (const sub of node.any) {
      const ranges = hourRanges(sub)
      if (!ranges) return null
      out = mergeRanges([...out, ...ranges])
    }
    return out
  }
  if (keys.includes("all")) {
    if (!Array.isArray(node.all)) return null
    let acc: [number, number][] = [[0, MINUTES_PER_DAY]]
    for (const sub of node.all) {
      const ranges = hourRanges(sub)
      if (!ranges) return null
      acc = intersectRanges(acc, ranges)
    }
    return acc
  }
  if (!isRecord(node.utc_hours)) return null
  const range = hourRange(node.utc_hours)
  if (!range) return null
  return range[0] < range[1] ? [[range[0], range[1]]] : []
}

function multiplierWindows(multipliers: unknown): MultiplierWindow[] {
  const out: MultiplierWindow[] = []
  for (const raw of Array.isArray(multipliers) ? multipliers : []) {
    if (!isRecord(raw)) continue
    const factor = num(raw.factor)
    const when = raw.when
    if (!factor || factor <= 1 || !isRecord(when)) continue
    if (Object.keys(when).some((key) => !["utc_days", "utc_hours", "all", "any"].includes(key))) continue
    let days = [0, 1, 2, 3, 4, 5, 6]
    const dayRule = when.utc_days
    if (dayRule !== undefined) {
      if (!isRecord(dayRule) || !Array.isArray(dayRule.in) || dayRule.in.length === 0) continue
      const allowed = dayRule.in
      days = []
      for (let i = 0; i < 7; i += 1) if (allowed.includes(UTC_DAYS[i])) days.push(i)
      if (days.length === 0) continue
    }
    const rest: Record<string, unknown> = { ...when }
    delete rest.utc_days
    const ranges = hourRanges(rest)
    if (!ranges || ranges.length === 0) continue
    out.push({ days, ranges, factor })
  }
  return out
}

function formatUtcMinutes(total: number): string {
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`
}

function formatDays(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b)
  if (sorted.length === 7) return "Every day"
  const parts: string[] = []
  for (let i = 0; i < sorted.length; ) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1
    parts.push(j > i ? `${DAY_SHORT[sorted[i]]}–${DAY_SHORT[sorted[j]]}` : DAY_SHORT[sorted[i]])
    i = j + 1
  }
  return parts.join(", ")
}

/** Panel notice for Go peak-hour pricing, derived from the catalog multipliers. Returns null when none apply. */
export function peakPricingNotice(models: readonly GoModel[] | undefined, at = Date.now()): PricingNotice | null {
  const ctx: PriceContext = { ...utcClock(at), context: 0 }
  const groups = new Map<string, { days: readonly number[]; ranges: readonly (readonly [number, number])[]; active: boolean }>()
  const factors = new Set<number>()
  let affected = 0
  let allDeepseek = true
  for (const model of Array.isArray(models) ? models : []) {
    const multipliers = model?.cost?.multipliers
    const windows = multiplierWindows(multipliers)
    if (windows.length === 0) continue
    affected += 1
    const label = `${model?.name ?? ""} ${model?.id ?? ""}`.toLowerCase()
    allDeepseek = allDeepseek && label.includes("deepseek")
    const active = (Array.isArray(multipliers) ? multipliers : []).some(
      (raw) => isRecord(raw) && (num(raw.factor) ?? 1) > 1 && matchesWhen(raw.when, ctx),
    )
    for (const win of windows) {
      factors.add(win.factor)
      const key = `${win.days.join(",")}|${win.ranges.map((range) => range.join("-")).join(",")}|${win.factor}`
      const group = groups.get(key) ?? { days: win.days, ranges: win.ranges, active: false }
      group.active = group.active || active
      groups.set(key, group)
    }
  }
  if (affected === 0 || groups.size === 0) return null
  const list = [...groups.values()]
  const schedules = [
    ...new Set(
      list.map(
        (group) =>
          `${formatDays(group.days)} ${group.ranges
            .map(([start, end]) => `${formatUtcMinutes(start)}–${formatUtcMinutes(end)}`)
            .join(", ")} UTC`,
      ),
    ),
  ]
  const factorText = [...factors]
    .sort((a, b) => a - b)
    .map((factor) => `×${Number.isInteger(factor) ? factor : Number(factor.toFixed(2))}`)
    .join("/")
  const active = list.some((group) => group.active)
  return {
    tone: active ? "peak" : "off-peak",
    label: active ? `On-peak now (${factorText})` : "Off-peak now",
    detail: `On-peak: ${schedules.join("; ")} (${allDeepseek ? "DeepSeek Go" : "Go models"} ${factorText}) · Off-peak: all other times`,
  }
}

function toGoModel(entry: unknown): GoModel | undefined {
  if (!isRecord(entry) || typeof entry.id !== "string" || !isRecord(entry.cost)) return undefined
  return {
    id: entry.id,
    name: typeof entry.name === "string" ? entry.name : entry.id,
    cost: entry.cost as GoModelCost,
  }
}

function toGoModels(entries: readonly unknown[]): GoModel[] {
  return entries.flatMap((entry) => {
    const model = toGoModel(entry)
    return model ? [model] : []
  })
}

export function goPricesCachePath(): string {
  return join(homedir(), ".cache", "opencode", "usage-tracker", "go-prices.json")
}

/** Keeps only the fields pricing needs from the endpoint payload. */
export function trimGoModels(payload: unknown): GoModel[] {
  const list = isRecord(payload) && Array.isArray(payload.data) ? payload.data : []
  return toGoModels(list)
}

function loadBundledGoPrices(): GoModel[] {
  const raw: unknown = JSON.parse(readFileSync(new URL("./data/go-prices.json", import.meta.url), "utf8"))
  return isRecord(raw) && Array.isArray(raw.models) ? toGoModels(raw.models) : []
}

export const BUNDLED_GO_PRICES: GoModel[] = loadBundledGoPrices()

interface GoPriceCache {
  readonly fetchedAt: number
  readonly models: GoModel[]
}

function readCache(cacheFile: string): GoPriceCache | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(cacheFile, "utf8"))
    if (!isRecord(raw) || !Array.isArray(raw.models) || typeof raw.fetchedAt !== "number" || raw.models.length === 0) {
      return undefined
    }
    const models = toGoModels(raw.models)
    if (models.length === 0) return undefined
    return { fetchedAt: raw.fetchedAt, models }
  } catch {
    // No cache yet or unreadable: fall through to the network.
    return undefined
  }
}

/**
 * Returns `{ models, source }` where models is the Go catalog array. Uses the cache when fresh,
 * otherwise fetches the public price list; on failure falls back to a stale cache or the bundled snapshot.
 */
const inFlightGoPrices = new Map<string, Promise<LoadGoPricesResult>>()

export function loadGoPrices(options: LoadGoPricesOptions = {}): Promise<LoadGoPricesResult> {
  const cacheFile = options.cacheFile ?? goPricesCachePath()
  const pending = inFlightGoPrices.get(cacheFile)
  if (pending) return pending
  const promise = loadGoPricesUncached(options, cacheFile).finally(() => {
    if (inFlightGoPrices.get(cacheFile) === promise) inFlightGoPrices.delete(cacheFile)
  })
  inFlightGoPrices.set(cacheFile, promise)
  return promise
}

async function loadGoPricesUncached(options: LoadGoPricesOptions, cacheFile: string): Promise<LoadGoPricesResult> {
  const now = options.now ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? DAY_MS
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
      const tmpFile = `${cacheFile}.tmp-${process.pid}`
      writeFileSync(tmpFile, JSON.stringify({ fetchedAt: now, models }))
      renameSync(tmpFile, cacheFile)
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
