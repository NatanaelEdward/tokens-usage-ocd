// Pure token-usage aggregation from OpenCode usage rows to totals, sessions, models and views.
import { pad2 } from "./format.ts"
import { isFiniteNumber, isRecord } from "./guards.ts"
import { goPriceFor, type GoModel, type UsageTokens } from "./pricing.ts"

export interface TokenTotals extends UsageTokens {
  requests: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
  cost: number
}

export type UsageAmounts = Pick<TokenTotals, "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite" | "cost">

export interface UsageEntry extends UsageAmounts {
  sessionID: string
  at: number
  providerID: string
  modelID: string
}

export interface SessionInfo {
  readonly id: string
  readonly title?: string | null
  readonly parent_id?: string | null
}

export interface ModelTotalsRow {
  readonly providerID: string
  readonly modelID: string
  readonly totals: TokenTotals
}

export interface GroupedTotals {
  readonly key: string
  readonly totals: TokenTotals
}

export interface SessionTotalsRow {
  sessionID: string
  title: string
  totals: TokenTotals
  lastAt: number
}

export interface UsageViews {
  readonly now: number
  readonly today: TokenTotals
  readonly week: TokenTotals
  readonly month: TokenTotals
  readonly all: TokenTotals
  readonly session: TokenTotals
  readonly days: GroupedTotals[]
  readonly weeks: GroupedTotals[]
  readonly months: GroupedTotals[]
  readonly sessions: SessionTotalsRow[]
}

export interface ParseRowsOptions {
  readonly goPrices?: readonly GoModel[]
}

interface RawUsageFields {
  readonly input?: number
  readonly output?: number
  readonly reasoning?: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly recordedCost?: number
  readonly providerID: string
  readonly modelID: string
}

function num(value: unknown): number | undefined {
  return isFiniteNumber(value) ? value : undefined
}

export function emptyTotals(): TokenTotals {
  return { requests: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }
}

function addInto(acc: TokenTotals, e: UsageAmounts): void {
  acc.requests += 1
  acc.input += e.input
  acc.output += e.output
  acc.reasoning += e.reasoning
  acc.cacheRead += e.cacheRead
  acc.cacheWrite += e.cacheWrite
  acc.cost += e.cost
  acc.total = acc.input + acc.output + acc.reasoning + acc.cacheRead + acc.cacheWrite
}

export function totals(entries: readonly UsageAmounts[] | undefined): TokenTotals {
  const acc = emptyTotals()
  for (const e of entries ?? []) addInto(acc, e)
  return acc
}

function rawFromData(data: unknown): RawUsageFields | undefined {
  let parsed: unknown = data
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return undefined
    }
  }
  if (!isRecord(parsed)) return undefined
  const tokens = parsed.tokens
  if (!isRecord(tokens)) return undefined
  const cache = isRecord(tokens.cache) ? tokens.cache : {}
  const model = isRecord(parsed.model) ? parsed.model : {}
  return {
    input: num(tokens.input),
    output: num(tokens.output),
    reasoning: num(tokens.reasoning),
    cacheRead: num(cache.read),
    cacheWrite: num(cache.write),
    recordedCost: num(parsed.cost),
    providerID: typeof model.providerID === "string" ? model.providerID : "",
    modelID: typeof model.id === "string" ? model.id : "",
  }
}

// Projected columns from db.ts (only the fields reports need; message content is never fetched).
function rawFromProjection(row: Record<string, unknown>): RawUsageFields {
  return {
    input: num(row.tokens_input),
    output: num(row.tokens_output),
    reasoning: num(row.tokens_reasoning),
    cacheRead: num(row.tokens_cache_read),
    cacheWrite: num(row.tokens_cache_write),
    recordedCost: num(row.cost),
    providerID: typeof row.provider_id === "string" ? row.provider_id : "",
    modelID: typeof row.model_id === "string" ? row.model_id : "",
  }
}

/**
 * Turns usage rows into usage entries; rows without numeric tokens are skipped.
 * Accepts raw session_message rows (`data` JSON) or projected rows from db.ts.
 * With `options.goPrices` (the Go model catalog entries), opencode-go rows are priced from
 * the Go list rates; every other row keeps OpenCode's recorded cost.
 */
export function parseRows(rows: readonly unknown[] | undefined, options: ParseRowsOptions = {}): UsageEntry[] {
  const goPrices = options.goPrices
    ? new Map(
        options.goPrices
          .filter((model): model is GoModel => isRecord(model) && typeof model.id === "string")
          .map((model) => [model.id, model]),
      )
    : undefined
  const entries: UsageEntry[] = []
  for (const row of rows ?? []) {
    if (!isRecord(row)) continue
    const at = row.time_created
    if (!isFiniteNumber(at)) continue
    const raw = "data" in row ? rawFromData(row.data) : rawFromProjection(row)
    if (!raw) continue
    const { input, output, reasoning, cacheRead, cacheWrite, recordedCost, providerID, modelID } = raw
    if ([input, output, reasoning, cacheRead, cacheWrite].every((v) => v === undefined)) continue
    const usage = {
      input: Math.max(0, input ?? 0),
      output: Math.max(0, output ?? 0),
      reasoning: Math.max(0, reasoning ?? 0),
      cacheRead: Math.max(0, cacheRead ?? 0),
      cacheWrite: Math.max(0, cacheWrite ?? 0),
    }
    let cost = Math.max(0, recordedCost ?? 0)
    if (goPrices && providerID === "opencode-go" && modelID) {
      const goModel = goPrices.get(modelID)
      if (goModel) cost = Math.max(0, goPriceFor(goModel, usage, at))
    }
    entries.push({
      sessionID: typeof row.session_id === "string" ? row.session_id : "",
      at,
      providerID,
      modelID,
      ...usage,
      cost,
    })
  }
  return entries
}

// Local-calendar helpers.
export function startOfDay(ms: number): number {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

export function startOfWeek(ms: number): number {
  const d = new Date(ms)
  const offset = (d.getDay() + 6) % 7 // Monday = 0
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime()
}

export function startOfMonth(ms: number): number {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}

function yearText(year: number): string {
  return year >= 0 && year <= 9999 ? String(year).padStart(4, "0") : String(year)
}

function dayKeyFromDate(d: Date): string {
  return `${yearText(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function monthKeyFromDate(d: Date): string {
  return `${yearText(d.getFullYear())}-${pad2(d.getMonth() + 1)}`
}

function mondayOf(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7))
}

export function dayKey(ms: number): string {
  return dayKeyFromDate(new Date(ms))
}

export function weekKey(ms: number): string {
  return dayKeyFromDate(mondayOf(new Date(ms)))
}

export function monthKey(ms: number): string {
  return monthKeyFromDate(new Date(ms))
}

/** Session ids in the tree rooted at root (root + all descendants). */
export function subtreeIds(sessions: readonly SessionInfo[] | undefined, root: string): Set<string> {
  const ids = new Set([root])
  if (!Array.isArray(sessions)) return ids
  const children = new Map<string, string[]>()
  for (const s of sessions) {
    if (s && typeof s.id === "string" && typeof s.parent_id === "string") {
      const list = children.get(s.parent_id)
      if (list) list.push(s.id)
      else children.set(s.parent_id, [s.id])
    }
  }
  const stack = [root]
  while (stack.length > 0) {
    const cur = stack.pop() as string
    for (const child of children.get(cur) ?? []) {
      if (!ids.has(child)) {
        ids.add(child)
        stack.push(child)
      }
    }
  }
  return ids
}

export function sessionTotals(
  entries: readonly UsageEntry[] | undefined,
  sessions: readonly SessionInfo[] | undefined,
  rootSessionID: string | undefined,
): TokenTotals {
  if (!rootSessionID) return emptyTotals()
  const ids = subtreeIds(sessions, rootSessionID)
  return totals((entries ?? []).filter((e) => ids.has(e.sessionID)))
}

/**
 * "provider/model", with OpenCode's own providers shortened to the model id.
 * When the same model id exists under several providers, `sharedIds` forces a provider tag:
 * "(go)" for opencode-go, "(zen)" for opencode, or "provider/" for others.
 */
export function modelLabel(providerID: string, modelID: string, sharedIds?: ReadonlySet<string>): string {
  const model = modelID || "(unknown)"
  if (sharedIds && sharedIds.has(modelID)) {
    if (providerID === "opencode-go") return `${model} (go)`
    if (providerID === "opencode") return `${model} (zen)`
    if (providerID) return `${providerID}/${model}`
  }
  if (!providerID || providerID === "opencode-go" || providerID === "opencode") return model
  return `${providerID}/${model}`
}

/** Model ids that appear under more than one provider (their labels need a provider tag). */
export function sharedModelIds(rows: readonly ModelTotalsRow[]): Set<string> {
  const providers = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!row.modelID || row.modelID === "(unknown)") continue
    let set = providers.get(row.modelID)
    if (!set) {
      set = new Set()
      providers.set(row.modelID, set)
    }
    set.add(row.providerID)
  }
  return new Set([...providers].filter(([, set]) => set.size > 1).map(([id]) => id))
}

/** One row per provider/model, most expensive first, then biggest total. */
export function modelTotals(entries: readonly UsageEntry[] | undefined): ModelTotalsRow[] {
  const map = new Map<string, ModelTotalsRow>()
  for (const e of entries ?? []) {
    const providerID = typeof e.providerID === "string" ? e.providerID : ""
    const modelID = typeof e.modelID === "string" && e.modelID ? e.modelID : "(unknown)"
    const key = providerID + "\u0000" + modelID
    let row = map.get(key)
    if (!row) {
      row = { providerID, modelID, totals: emptyTotals() }
      map.set(key, row)
    }
    addInto(row.totals, e)
  }
  return [...map.values()].sort(
    (a, b) =>
      b.totals.cost - a.totals.cost ||
      b.totals.total - a.totals.total ||
      (a.modelID < b.modelID ? -1 : a.modelID > b.modelID ? 1 : 0),
  )
}

function groupedSorted(map: Map<string, TokenTotals>): GroupedTotals[] {
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([key, totals]) => ({ key, totals }))
}

export function buildViews(
  entries: readonly UsageEntry[] | undefined = [],
  sessions: readonly SessionInfo[] | undefined = [],
  currentSessionID = "",
  now = Date.now(),
): UsageViews {
  const list = Array.isArray(sessions) ? sessions : []
  const byId = new Map(list.filter((s) => s && typeof s.id === "string").map((s) => [s.id, s]))

  const rootCache = new Map<string, { sessionID: string; title: string }>()
  function rootOf(sessionID: string): { sessionID: string; title: string } {
    const cached = rootCache.get(sessionID)
    if (cached) return cached
    const path: string[] = []
    const seen = new Set<string>()
    let cur = sessionID
    while (typeof cur === "string" && byId.has(cur) && !seen.has(cur)) {
      const memo = rootCache.get(cur)
      if (memo) {
        for (const id of path) rootCache.set(id, memo)
        return memo
      }
      seen.add(cur)
      path.push(cur)
      const s = byId.get(cur)
      if (!s) break
      if (typeof s.parent_id === "string" && byId.has(s.parent_id)) cur = s.parent_id
      else {
        const resolved = {
          sessionID: cur,
          title: typeof s.title === "string" && s.title.trim() ? s.title.trim() : cur,
        }
        for (const id of path) rootCache.set(id, resolved)
        return resolved
      }
    }
    const fallback = { sessionID: sessionID || "(unknown)", title: sessionID || "(unknown)" }
    rootCache.set(sessionID, fallback)
    return fallback
  }

  const dayStart = startOfDay(now)
  const weekStart = startOfWeek(now)
  const monthStart = startOfMonth(now)
  const today = emptyTotals()
  const week = emptyTotals()
  const month = emptyTotals()
  const all = emptyTotals()
  const sessionAcc = emptyTotals()
  const sessionIds = currentSessionID ? subtreeIds(list, currentSessionID) : new Set<string>()
  const perRoot = new Map<string, SessionTotalsRow>()
  const dayMap = new Map<string, TokenTotals>()
  const weekMap = new Map<string, TokenTotals>()
  const monthMap = new Map<string, TokenTotals>()
  const addGrouped = (map: Map<string, TokenTotals>, key: string, e: UsageEntry) => {
    let acc = map.get(key)
    if (!acc) {
      acc = emptyTotals()
      map.set(key, acc)
    }
    addInto(acc, e)
  }
  for (const e of entries ?? []) {
    addInto(all, e)
    if (e.at >= dayStart) addInto(today, e)
    if (e.at >= weekStart) addInto(week, e)
    if (e.at >= monthStart) addInto(month, e)
    if (sessionIds.has(e.sessionID)) addInto(sessionAcc, e)
    const root = rootOf(e.sessionID)
    let acc = perRoot.get(root.sessionID)
    if (!acc) {
      acc = { sessionID: root.sessionID, title: root.title, totals: emptyTotals(), lastAt: 0 }
      perRoot.set(root.sessionID, acc)
    }
    addInto(acc.totals, e)
    if (e.at > acc.lastAt) acc.lastAt = e.at
    const d = new Date(e.at)
    addGrouped(dayMap, dayKeyFromDate(d), e)
    addGrouped(weekMap, dayKeyFromDate(mondayOf(d)), e)
    addGrouped(monthMap, monthKeyFromDate(d), e)
  }
  const sessionRows = [...perRoot.values()].sort(
    (a, b) =>
      b.totals.cost - a.totals.cost ||
      b.totals.total - a.totals.total ||
      b.lastAt - a.lastAt ||
      (a.sessionID < b.sessionID ? -1 : 1),
  )

  return {
    now,
    today,
    week,
    month,
    all,
    session: sessionAcc,
    days: groupedSorted(dayMap),
    weeks: groupedSorted(weekMap),
    months: groupedSorted(monthMap),
    sessions: sessionRows,
  }
}
