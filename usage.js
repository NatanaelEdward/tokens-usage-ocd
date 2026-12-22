// Pure token-usage aggregation and report formatting. No host imports.
// Real usage = every assistant request in the OpenCode database, summed.

const MAX_DAYS = 14
const MAX_WEEKS = 12
const MAX_MONTHS = 12
const MAX_SESSIONS = 15
const MAX_TITLE = 28
const MAX_MODEL = 26
const MAX_MODELS = 10

const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)
const pad2 = (n) => String(n).padStart(2, "0")

export function emptyTotals() {
  return { requests: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }
}

function addInto(acc, e) {
  acc.requests += 1
  acc.input += e.input
  acc.output += e.output
  acc.reasoning += e.reasoning
  acc.cacheRead += e.cacheRead
  acc.cacheWrite += e.cacheWrite
  acc.cost += e.cost
  acc.total = acc.input + acc.output + acc.reasoning + acc.cacheRead + acc.cacheWrite
}

export function totals(entries) {
  const acc = emptyTotals()
  for (const e of entries ?? []) addInto(acc, e)
  return acc
}

const UTC_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]

function utcMinutes(text) {
  const [h, m] = String(text).split(":")
  return Number(h) * 60 + Number(m ?? 0)
}

/** Evaluates a pricing `when` clause: utc_days/utc_hours/context, nested in all/any. Unknown keys never match. */
function matchesWhen(when, ctx) {
  if (!when || typeof when !== "object") return false
  for (const [key, value] of Object.entries(when)) {
    if (key === "utc_days") {
      if (!Array.isArray(value?.in) || !value.in.includes(ctx.day)) return false
    } else if (key === "utc_hours") {
      const mins = ctx.minutes
      if (value.gte !== undefined && !(mins >= utcMinutes(value.gte))) return false
      if (value.gt !== undefined && !(mins > utcMinutes(value.gt))) return false
      if (value.lte !== undefined && !(mins <= utcMinutes(value.lte))) return false
      if (value.lt !== undefined && !(mins < utcMinutes(value.lt))) return false
    } else if (key === "context") {
      const size = ctx.context
      if (value.gt !== undefined && !(size > value.gt)) return false
      if (value.gte !== undefined && !(size >= value.gte)) return false
      if (value.lt !== undefined && !(size < value.lt)) return false
      if (value.lte !== undefined && !(size <= value.lte)) return false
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

/** Cache-write prices can be a number or a retention map ({ "30m": x, "12h": y }); use the cheapest entry. */
function writePriceOf(write) {
  if (typeof write === "number" && Number.isFinite(write)) return write
  if (write && typeof write === "object") {
    const values = Object.values(write).filter((v) => typeof v === "number" && Number.isFinite(v))
    if (values.length > 0) return Math.min(...values)
  }
  return undefined
}

/**
 * OpenCode Go list price for one request, in USD. `model` is one entry of the Go catalog
 * (https://opencode.ai/inference/go/v1/models): cost.text prices per 1M tokens, context
 * overrides (tiers) and time-of-day multipliers. Reasoning tokens are billed as output.
 */
export function goPriceFor(model, usage, at) {
  const cost = model?.cost
  const text = cost?.text
  if (!text || typeof text !== "object") return 0
  const when = new Date(at)
  const ctx = {
    day: UTC_DAYS[when.getUTCDay()],
    minutes: when.getUTCHours() * 60 + when.getUTCMinutes(),
    // Prompt size of this request; OpenCode's input excludes cached tokens.
    context: (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
  }
  const inp = text.input && typeof text.input === "object" ? text.input : {}
  const out = text.output && typeof text.output === "object" ? text.output : {}
  let inPrice = num(inp.price) ?? 0
  let outPrice = num(out.price) ?? 0
  let readPrice = num(inp.cache?.read) ?? 0
  let writePrice = writePriceOf(inp.cache?.write) ?? 0
  for (const ov of Array.isArray(inp.overrides) ? inp.overrides : []) {
    if (!matchesWhen(ov?.when, ctx)) continue
    if (num(ov.price) !== undefined) inPrice = ov.price
    if (num(ov.cache?.read) !== undefined) readPrice = ov.cache.read
    const w = writePriceOf(ov.cache?.write)
    if (w !== undefined) writePrice = w
  }
  for (const ov of Array.isArray(out.overrides) ? out.overrides : []) {
    if (matchesWhen(ov?.when, ctx) && num(ov.price) !== undefined) outPrice = ov.price
  }
  let factor = 1
  for (const mul of Array.isArray(cost.multipliers) ? cost.multipliers : []) {
    if (matchesWhen(mul?.when, ctx)) factor *= num(mul.factor) ?? 1
  }
  const amount =
    (usage.input ?? 0) * inPrice +
    ((usage.output ?? 0) + (usage.reasoning ?? 0)) * outPrice +
    (usage.cacheRead ?? 0) * readPrice +
    (usage.cacheWrite ?? 0) * writePrice
  return (amount * factor) / 1e6
}

function mergeRanges(ranges) {
  const sorted = ranges.map(([start, end]) => [start, end]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out = []
  for (const [start, end] of sorted) {
    const last = out[out.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  return out
}

function intersectRanges(a, b) {
  const out = []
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
function hourRanges(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null
  const keys = Object.keys(node)
  if (keys.length === 0) return [[0, 1440]]
  if (keys.some((key) => !["utc_hours", "all", "any"].includes(key))) return null
  if (keys.includes("any")) {
    if (!Array.isArray(node.any)) return null
    let out = []
    for (const sub of node.any) {
      const ranges = hourRanges(sub)
      if (!ranges) return null
      out = mergeRanges([...out, ...ranges])
    }
    return out
  }
  if (keys.includes("all")) {
    if (!Array.isArray(node.all)) return null
    let acc = [[0, 1440]]
    for (const sub of node.all) {
      const ranges = hourRanges(sub)
      if (!ranges) return null
      acc = intersectRanges(acc, ranges)
    }
    return acc
  }
  const h = node.utc_hours
  if (!h || typeof h !== "object") return null
  let start = 0
  let end = 1440
  for (const [key, adjust] of [["gte", 0], ["gt", 1], ["lt", 0], ["lte", 1]]) {
    if (h[key] === undefined) continue
    const value = utcMinutes(h[key])
    if (!Number.isFinite(value)) return null
    if (key === "gte" || key === "gt") start = Math.max(start, value + adjust)
    else end = Math.min(end, value + adjust)
  }
  return start < end ? [[start, end]] : []
}

function multiplierWindows(multipliers) {
  const out = []
  for (const mul of Array.isArray(multipliers) ? multipliers : []) {
    const factor = num(mul?.factor)
    const when = mul?.when
    if (!factor || factor <= 1 || !when || typeof when !== "object") continue
    if (Object.keys(when).some((key) => !["utc_days", "utc_hours", "all", "any"].includes(key))) continue
    let days = [0, 1, 2, 3, 4, 5, 6]
    if (when.utc_days !== undefined) {
      if (!Array.isArray(when.utc_days?.in) || when.utc_days.in.length === 0) continue
      days = []
      for (let i = 0; i < 7; i += 1) if (when.utc_days.in.includes(UTC_DAYS[i])) days.push(i)
      if (days.length === 0) continue
    }
    const rest = { ...when }
    delete rest.utc_days
    const ranges = hourRanges(rest)
    if (!ranges || ranges.length === 0) continue
    out.push({ days, ranges, factor })
  }
  return out
}

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function formatUtcMinutes(total) {
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`
}

function formatDays(days) {
  const sorted = [...new Set(days)].sort((a, b) => a - b)
  if (sorted.length === 7) return "Every day"
  const parts = []
  for (let i = 0; i < sorted.length; ) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1
    parts.push(j > i ? `${DAY_SHORT[sorted[i]]}–${DAY_SHORT[sorted[j]]}` : DAY_SHORT[sorted[i]])
    i = j + 1
  }
  return parts.join(", ")
}

/** Panel notice for Go peak-hour pricing, derived from the catalog multipliers. Returns null when none apply. */
export function peakPricingNotice(models, at = Date.now()) {
  const when = new Date(at)
  const ctx = { day: UTC_DAYS[when.getUTCDay()], minutes: when.getUTCHours() * 60 + when.getUTCMinutes(), context: 0 }
  const groups = new Map()
  const factors = new Set()
  let affected = 0
  let allDeepseek = true
  for (const model of Array.isArray(models) ? models : []) {
    const multipliers = Array.isArray(model?.cost?.multipliers) ? model.cost.multipliers : []
    const windows = multiplierWindows(multipliers)
    if (windows.length === 0) continue
    affected += 1
    const label = `${model?.name ?? ""} ${model?.id ?? ""}`.toLowerCase()
    allDeepseek = allDeepseek && label.includes("deepseek")
    const active = multipliers.some((mul) => (num(mul?.factor) ?? 1) > 1 && matchesWhen(mul?.when, ctx))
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

function rawFromData(data) {
  let parsed = data
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return undefined
    }
  }
  const tokens = parsed?.tokens
  if (!tokens || typeof tokens !== "object") return undefined
  const cache = tokens.cache && typeof tokens.cache === "object" ? tokens.cache : {}
  return {
    input: num(tokens.input),
    output: num(tokens.output),
    reasoning: num(tokens.reasoning),
    cacheRead: num(cache.read),
    cacheWrite: num(cache.write),
    recordedCost: num(parsed.cost),
    providerID: typeof parsed?.model?.providerID === "string" ? parsed.model.providerID : "",
    modelID: typeof parsed?.model?.id === "string" ? parsed.model.id : "",
  }
}

// Projected columns from db.js (only the fields reports need; message content is never fetched).
function rawFromProjection(row) {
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
 * Accepts raw session_message rows (`data` JSON) or projected rows from db.js.
 * With `options.goPrices` (the Go model catalog entries), opencode-go rows are priced from
 * the Go list rates; every other row keeps OpenCode's recorded cost.
 */
export function parseRows(rows, options = {}) {
  const goPrices = Array.isArray(options.goPrices)
    ? new Map(options.goPrices.filter((m) => m && typeof m.id === "string").map((m) => [m.id, m]))
    : undefined
  const entries = []
  for (const row of rows ?? []) {
    const at = row?.time_created
    if (typeof at !== "number" || !Number.isFinite(at)) continue
    const raw =
      row && typeof row === "object" ? ("data" in row ? rawFromData(row.data) : rawFromProjection(row)) : undefined
    if (!raw) continue
    const { input, output, reasoning, cacheRead, cacheWrite, recordedCost, providerID, modelID } = raw
    if ([input, output, reasoning, cacheRead, cacheWrite].every((v) => v === undefined)) continue
    const usage = {
      input: input ?? 0,
      output: output ?? 0,
      reasoning: reasoning ?? 0,
      cacheRead: cacheRead ?? 0,
      cacheWrite: cacheWrite ?? 0,
    }
    let cost = recordedCost ?? 0
    if (goPrices && providerID === "opencode-go" && modelID) {
      const goModel = goPrices.get(modelID)
      if (goModel) cost = goPriceFor(goModel, usage, at)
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
export function startOfDay(ms) {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

export function startOfWeek(ms) {
  const d = new Date(ms)
  const offset = (d.getDay() + 6) % 7 // Monday = 0
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime()
}

export function startOfMonth(ms) {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}

export function dayKey(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function weekKey(ms) {
  return dayKey(startOfWeek(ms))
}

export function monthKey(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

export function formatCount(n) {
  if (!Number.isFinite(n)) return "0"
  const abs = Math.abs(n)
  if (abs < 1000) return String(Math.round(n))
  for (const [suffix, size] of [
    ["T", 1e12],
    ["B", 1e9],
    ["M", 1e6],
    ["K", 1e3],
  ]) {
    if (abs >= size) {
      const v = n / size
      const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2
      let text = v.toFixed(digits)
      if (text.includes(".")) text = text.replace(/\.?0+$/, "")
      return text + suffix
    }
  }
  return String(n)
}

export function formatCost(n) {
  const value = Number.isFinite(n) ? n : 0
  if (value <= 0) return "$0.00"
  const cents = Math.round(value * 100)
  if (cents === 0) return "<$0.01"
  return "$" + (cents / 100).toFixed(2)
}

/** Session ids in the tree rooted at root (root + all descendants). */
export function subtreeIds(sessions, root) {
  const ids = new Set([root])
  const list = Array.isArray(sessions) ? sessions : []
  let grew = true
  while (grew) {
    grew = false
    for (const s of list) {
      if (s && typeof s.id === "string" && !ids.has(s.id) && typeof s.parent_id === "string" && ids.has(s.parent_id)) {
        ids.add(s.id)
        grew = true
      }
    }
  }
  return ids
}

export function sessionTotals(entries, sessions, rootSessionID) {
  if (!rootSessionID) return emptyTotals()
  const ids = subtreeIds(sessions, rootSessionID)
  return totals((entries ?? []).filter((e) => ids.has(e.sessionID)))
}

/**
 * "provider/model", with OpenCode's own providers shortened to the model id.
 * When the same model id exists under several providers, `sharedIds` forces a provider tag:
 * "(go)" for opencode-go, "(zen)" for opencode, or "provider/" for others.
 */
export function modelLabel(providerID, modelID, sharedIds) {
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
function sharedModelIds(rows) {
  const providers = new Map()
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
export function modelTotals(entries) {
  const map = new Map()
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

function grouped(entries, keyOf) {
  const map = new Map()
  for (const e of entries ?? []) {
    const key = keyOf(e.at)
    let acc = map.get(key)
    if (!acc) {
      acc = emptyTotals()
      map.set(key, acc)
    }
    addInto(acc, e)
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([key, t]) => ({ key, totals: t }))
}

export function buildViews(entries, sessions = [], currentSessionID = "", now = Date.now()) {
  const list = Array.isArray(sessions) ? sessions : []
  const byId = new Map(list.filter((s) => s && typeof s.id === "string").map((s) => [s.id, s]))

  function rootOf(sessionID) {
    let cur = sessionID
    const seen = new Set()
    while (typeof cur === "string" && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur)
      const s = byId.get(cur)
      if (typeof s.parent_id === "string" && byId.has(s.parent_id)) cur = s.parent_id
      else return { sessionID: cur, title: typeof s.title === "string" && s.title.trim() ? s.title.trim() : cur }
    }
    return { sessionID: sessionID || "(unknown)", title: sessionID || "(unknown)" }
  }

  const perRoot = new Map()
  for (const e of entries ?? []) {
    const root = rootOf(e.sessionID)
    let acc = perRoot.get(root.sessionID)
    if (!acc) {
      acc = { sessionID: root.sessionID, title: root.title, totals: emptyTotals(), lastAt: 0 }
      perRoot.set(root.sessionID, acc)
    }
    addInto(acc.totals, e)
    if (e.at > acc.lastAt) acc.lastAt = e.at
  }
  const sessionRows = [...perRoot.values()].sort(
    (a, b) =>
      b.totals.cost - a.totals.cost ||
      b.totals.total - a.totals.total ||
      b.lastAt - a.lastAt ||
      (a.sessionID < b.sessionID ? -1 : 1),
  )

  const dayStart = startOfDay(now)
  const weekStart = startOfWeek(now)
  const monthStart = startOfMonth(now)
  const since = (start) => totals((entries ?? []).filter((e) => e.at >= start))

  return {
    now,
    today: since(dayStart),
    week: since(weekStart),
    month: since(monthStart),
    all: totals(entries),
    session: sessionTotals(entries, list, currentSessionID),
    days: grouped(entries, dayKey),
    weeks: grouped(entries, weekKey),
    months: grouped(entries, monthKey),
    sessions: sessionRows,
  }
}

function renderTable(columns, rows) {
  const widths = columns.map((c, i) => Math.max(c.label.length, ...rows.map((r) => String(r[i] ?? "").length)))
  const fmt = (cells) =>
    cells
      .map((cell, i) => {
        const text = String(cell ?? "")
        return columns[i].align === "right" ? text.padStart(widths[i]) : text.padEnd(widths[i])
      })
      .join("  ")
      .replace(/\s+$/, "")
  return [fmt(columns.map((c) => c.label)), ...rows.map(fmt)]
}

function numericCells(t) {
  return [
    formatCount(t.total),
    formatCount(t.input),
    formatCount(t.output),
    formatCount(t.reasoning),
    formatCount(t.cacheRead + t.cacheWrite),
    String(t.requests),
    formatCost(t.cost),
  ]
}

function shareText(cost, totalCost) {
  if (!(totalCost > 0) || !(cost > 0)) return "0%"
  const pct = (cost / totalCost) * 100
  return pct < 1 ? "<1%" : `${Math.round(pct)}%`
}

function sumTotals(list) {
  const acc = emptyTotals()
  for (const t of list) {
    acc.requests += t.requests
    acc.input += t.input
    acc.output += t.output
    acc.reasoning += t.reasoning
    acc.cacheRead += t.cacheRead
    acc.cacheWrite += t.cacheWrite
    acc.cost += t.cost
  }
  acc.total = acc.input + acc.output + acc.reasoning + acc.cacheRead + acc.cacheWrite
  return acc
}

const NOTE =
  "Total includes cache reads and writes. Cost = OpenCode Go list price (peak hours and context tiers included) for opencode-go models; otherwise OpenCode's recorded cost."

function truncate(text, max) {
  return text.length > max ? text.slice(0, max - 1) + "…" : text
}

const VALUE_TITLES = ["Total", "Input", "Output", "Think", "Cache", "Steps", "Cost"]

// Column metadata for the structured `table` payload (the GUI renders it with real aligned cells).
function makeColumns(label, labelMono, withShare = false) {
  return [
    { title: label, align: "left", mono: labelMono },
    ...VALUE_TITLES.map((title) => ({ title, align: "right", mono: true })),
    ...(withShare ? [{ title: "Share", align: "right", mono: true }] : []),
  ]
}

function metricRows(t) {
  return [
    ["Steps", String(t.requests)],
    ["Total", formatCount(t.total)],
    ["Input", formatCount(t.input)],
    ["Output", formatCount(t.output)],
    ["Reasoning", formatCount(t.reasoning)],
    ["Cache read", formatCount(t.cacheRead)],
    ["Cache write", formatCount(t.cacheWrite)],
    ["Cost", formatCost(t.cost)],
  ]
}

// Text-table rendering (for chat reports) from the same structured rows the GUI table uses.
function renderRows(columns, rows) {
  return renderTable(
    columns.map((c) => ({ label: c.title, align: c.align })),
    rows.map((r) => r.cells),
  )
}

function stepWord(n) {
  return `${n} ${n === 1 ? "step" : "steps"}`
}

function modelWord(n) {
  return `${n} model${n === 1 ? "" : "s"}`
}

function cardsForTotals(t, costHint) {
  return [
    { label: "Total tokens", value: formatCount(t.total), hint: `${formatCount(t.cacheRead + t.cacheWrite)} cached` },
    { label: "Cost", value: formatCost(t.cost), hint: costHint },
    { label: "Steps", value: String(t.requests), hint: `${formatCount(t.input)} in · ${formatCount(t.output + t.reasoning)} out` },
  ]
}

function summaryCards(views) {
  return [
    ["Today", views.today],
    ["This week", views.week],
    ["This month", views.month],
    ["This session", views.session],
  ].map(([label, t]) => ({ label, value: formatCount(t.total), hint: `${formatCost(t.cost)} · ${stepWord(t.requests)}` }))
}

/** Builds a report for one view: summary | days | weeks | months | session | sessions | models | all. */
export function buildReport(view, ctx = {}) {
  const entries = ctx.entries ?? []
  const sessions = ctx.sessions ?? []
  const sessionID = ctx.sessionID ?? ""
  const now = ctx.now ?? Date.now()
  const views = buildViews(entries, sessions, sessionID, now)

  if (view === "days" || view === "weeks" || view === "months") {
    const spec = {
      days: { title: "Token usage by day", label: "Day", unit: "days", rows: views.days, max: MAX_DAYS },
      weeks: { title: "Token usage by week (starts Monday)", label: "Week", unit: "weeks", rows: views.weeks, max: MAX_WEEKS },
      months: { title: "Token usage by month", label: "Month", unit: "months", rows: views.months, max: MAX_MONTHS },
    }[view]
    if (spec.rows.length === 0) return { title: spec.title, lines: ["No token usage recorded yet."] }
    const columns = makeColumns(spec.label, true)
    const rows = spec.rows.slice(0, spec.max).map((r) => ({ cells: [r.key, ...numericCells(r.totals)] }))
    const rest = spec.rows.slice(spec.max)
    if (rest.length > 0) {
      rows.push({
        cells: [`other (${rest.length} ${spec.unit})`, ...numericCells(sumTotals(rest.map((r) => r.totals)))],
        muted: true,
      })
    }
    rows.push({ cells: ["TOTAL", ...numericCells(views.all)], accent: true })
    return {
      title: spec.title,
      lines: [...renderRows(columns, rows), "", NOTE],
      table: { columns, rows },
      notes: [NOTE],
    }
  }

  if (view === "session") {
    const title = "Token usage - this session (+ subagents)"
    const t = views.session
    const s = sessions.find((x) => x && x.id === sessionID)
    const name = s && typeof s.title === "string" && s.title.trim() ? s.title.trim() : sessionID || "(no session)"
    const heading = `Session: ${name}`
    if (t.requests === 0) return { title, lines: [heading, "", "No token usage recorded yet."] }
    const ids = subtreeIds(sessions, sessionID)
    const models = modelTotals((entries ?? []).filter((e) => ids.has(e.sessionID)))
    const shared = sharedModelIds(models)
    const columns = makeColumns("Model", true, true)
    const rows = models.map((r) => ({
      cells: [
        truncate(modelLabel(r.providerID, r.modelID, shared), MAX_MODEL),
        ...numericCells(r.totals),
        shareText(r.totals.cost, t.cost),
      ],
    }))
    rows.push({ cells: ["TOTAL", ...numericCells(t), shareText(t.cost, t.cost)], accent: true })
    return {
      title,
      lines: [heading, "", ...renderRows(columns, rows), "", NOTE],
      cards: cardsForTotals(t, `${modelWord(models.length)} · list price`),
      heading,
      table: { columns, rows },
      notes: [NOTE],
    }
  }

  if (view === "sessions") {
    const title = "Token usage by session (+ subagents)"
    if (views.sessions.length === 0) return { title, lines: ["No token usage recorded yet."] }
    const totalCost = views.all.cost
    const columns = makeColumns("Session", false, true)
    const rows = views.sessions.slice(0, MAX_SESSIONS).map((s) => ({
      cells: [truncate(s.title, MAX_TITLE), ...numericCells(s.totals), shareText(s.totals.cost, totalCost)],
    }))
    const rest = views.sessions.slice(MAX_SESSIONS)
    if (rest.length > 0) {
      const other = sumTotals(rest.map((r) => r.totals))
      rows.push({
        cells: [
          `other (${rest.length} ${rest.length === 1 ? "session" : "sessions"})`,
          ...numericCells(other),
          shareText(other.cost, totalCost),
        ],
        muted: true,
      })
    }
    rows.push({ cells: ["TOTAL", ...numericCells(views.all), shareText(views.all.cost, views.all.cost)], accent: true })
    const cards = [
      { label: "Sessions", value: String(views.sessions.length), hint: "root sessions" },
      { label: "Total tokens", value: formatCount(views.all.total), hint: `${formatCount(views.all.cacheRead + views.all.cacheWrite)} cached` },
      { label: "Cost", value: formatCost(views.all.cost), hint: stepWord(views.all.requests) },
    ]
    return {
      title,
      lines: [...renderRows(columns, rows), "", NOTE],
      cards,
      table: { columns, rows },
      notes: [NOTE],
    }
  }

  if (view === "models") {
    const title = "Token usage by model (all sessions)"
    const all = modelTotals(entries)
    if (all.length === 0) return { title, lines: ["No token usage recorded yet."] }
    const totalCost = views.all.cost
    const shared = sharedModelIds(all)
    const labelOf = (r) => truncate(modelLabel(r.providerID, r.modelID, shared), MAX_MODEL)
    const columns = makeColumns("Model", true, true)
    const rows = all.slice(0, MAX_MODELS).map((r) => ({
      cells: [labelOf(r), ...numericCells(r.totals), shareText(r.totals.cost, totalCost)],
    }))
    const rest = all.slice(MAX_MODELS)
    if (rest.length > 0) {
      const other = sumTotals(rest.map((r) => r.totals))
      rows.push({
        cells: [
          `other (${rest.length} ${rest.length === 1 ? "model" : "models"})`,
          ...numericCells(other),
          shareText(other.cost, totalCost),
        ],
        muted: true,
      })
    }
    rows.push({ cells: ["TOTAL", ...numericCells(views.all), shareText(views.all.cost, views.all.cost)], accent: true })
    return {
      title,
      lines: [...renderRows(columns, rows), "", NOTE],
      cards: cardsForTotals(views.all, `${modelWord(all.length)} · Go + recorded`),
      table: { columns, rows },
      notes: [NOTE],
    }
  }

  if (view === "all") {
    const columns = [
      { title: "Metric", align: "left", mono: false },
      { title: "Value", align: "right", mono: true },
    ]
    const rows = metricRows(views.all).map(([label, value]) => ({ cells: [label, value] }))
    return {
      title: "Token usage (all time)",
      lines: [...renderRows(columns, rows), "", NOTE],
      cards: cardsForTotals(views.all, "Go + recorded"),
      table: { columns, rows },
      notes: [NOTE],
    }
  }

  // summary (default)
  const columns = makeColumns("Period", true)
  const rows = [
    { cells: ["Today", ...numericCells(views.today)] },
    { cells: ["This week", ...numericCells(views.week)] },
    { cells: ["This month", ...numericCells(views.month)] },
    { cells: ["This session", ...numericCells(views.session)] },
    { cells: ["All time", ...numericCells(views.all)] },
  ]
  return {
    title: "Token usage (all requests)",
    lines: [...renderRows(columns, rows), "", NOTE],
    cards: summaryCards(views),
    table: { columns, rows },
    notes: [NOTE],
  }
}

export function formatReportText(report) {
  return `${report.title}\n\n${report.lines.join("\n")}`
}

const VIEW_ALIASES = {
  "": "summary",
  summary: "summary",
  all: "all",
  day: "days",
  days: "days",
  week: "weeks",
  weeks: "weeks",
  month: "months",
  months: "months",
  session: "session",
  sessions: "sessions",
  model: "models",
  models: "models",
  help: "help",
}

export function viewForArgs(text) {
  const key = String(text ?? "").trim().toLowerCase().split(/\s+/)[0] ?? ""
  return VIEW_ALIASES[key] ?? "help"
}

export const HELP_TEXT = [
  "Token usage commands (each opens the Tokens panel):",
  "  /tokens           today, this week, this month, this session, all time",
  "  /tokens day       last 14 active days",
  "  /tokens week      last 12 active weeks (Monday start)",
  "  /tokens month     last 12 active months",
  "  /tokens session   this session + subagents, per model and total",
  "  /tokens sessions  top 15 sessions by cost (+ other, total)",
  "  /tokens models    all sessions, per model and total",
  "  /tokens all       all-time totals",
].join("\n")

// Legacy report messages from older plugin versions carry these markers; model requests drop them.
export const REPORT_METADATA_KEY = "usageTracker"
const REPORT_START = "[usage-tracker report]"
const REPORT_END = "[end usage-tracker report]"
const REPORT_BLOCK = /\[usage-tracker report\][\s\S]*?\[end usage-tracker report\]/g

export function wrapReportMessage(report) {
  const text = typeof report === "string" ? report : formatReportText(report)
  return `${REPORT_START}\n\`\`\`\n${text}\n\`\`\`\n${REPORT_END}`
}

export function containsReport(text) {
  return typeof text === "string" && text.includes(REPORT_START)
}

/** Cuts complete report blocks out of text; a lone opening marker without an end marker stays. */
export function stripReports(text) {
  if (typeof text !== "string" || !text.includes(REPORT_START)) return text
  return text
    .replace(REPORT_BLOCK, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** Drops marked report messages (and cuts report text copies) from a model request's messages. */
export function withoutReportMessages(messages) {
  return (messages ?? []).flatMap((message) => {
    if (!message || message.role !== "user") return [message]
    if (message.metadata?.[REPORT_METADATA_KEY] !== undefined) return []
    if (!Array.isArray(message.content) || !message.content.some((part) => part?.type === "text" && containsReport(part.text))) {
      return [message]
    }
    return [
      {
        ...message,
        content: message.content.map((part) =>
          part?.type === "text" && containsReport(part.text) ? { ...part, text: stripReports(part.text) } : part,
        ),
      },
    ]
  })
}
