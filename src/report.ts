import { formatCost, formatCount } from "./format.ts"
import {
  buildViews,
  emptyTotals,
  modelLabel,
  modelTotals,
  sharedModelIds,
  subtreeIds,
  type GroupedTotals,
  type ModelTotalsRow,
  type SessionInfo,
  type TokenTotals,
  type UsageEntry,
  type UsageViews,
} from "./usage.ts"

const MAX_DAYS = 14
const MAX_WEEKS = 12
const MAX_MONTHS = 12
const MAX_SESSIONS = 15
const MAX_TITLE = 28
const MAX_MODEL = 26
const MAX_MODELS = 10
const COST_COLUMN = 7

const NOTE =
  "Total includes cache reads and writes. Cost = OpenCode Go list price (peak hours and context tiers included) for opencode-go models; otherwise OpenCode's recorded cost."

const VALUE_TITLES = ["Total", "Input", "Output", "Think", "Cache", "Steps", "Cost"] as const

export interface ReportColumn {
  readonly title: string
  readonly align: "left" | "right"
  readonly mono: boolean
}

export interface ReportRow {
  readonly cells: string[]
  readonly accent?: boolean
  readonly muted?: boolean
  readonly sort?: (string | number)[]
}

export interface ReportSort {
  readonly column: number
  readonly dir: "asc" | "desc"
}

export interface ReportTable {
  readonly columns: ReportColumn[]
  readonly rows: ReportRow[]
  readonly dataRows?: ReportRow[]
  readonly totalRow?: ReportRow
  readonly defaultSort?: ReportSort
}

export interface ReportCard {
  readonly label: string
  readonly value: string
  readonly hint?: string
}

export interface Report {
  readonly title: string
  readonly lines: string[]
  readonly cards?: ReportCard[]
  readonly heading?: string
  readonly notes?: string[]
  readonly table?: ReportTable
}

export interface BuildReportContext {
  readonly entries?: readonly UsageEntry[]
  readonly sessions?: readonly SessionInfo[]
  readonly sessionID?: string
  readonly now?: number
}

export type ReportView = "summary" | "all" | "session" | "sessions" | "days" | "weeks" | "months" | "models"
export type ViewArg = ReportView | "help"

function shareText(cost: number, totalCost: number): string {
  if (!(totalCost > 0) || !(cost > 0)) return "0%"
  const pct = (cost / totalCost) * 100
  return pct < 1 ? "<1%" : `${Math.round(pct)}%`
}

function numericCells(t: TokenTotals): string[] {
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

function numericSort(t: TokenTotals): (string | number)[] {
  return [t.total, t.input, t.output, t.reasoning, t.cacheRead + t.cacheWrite, t.requests, t.cost]
}

function sumTotals(list: readonly TokenTotals[]): TokenTotals {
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

function truncate(text: string, max: number): string {
  const points = [...text]
  return points.length > max ? points.slice(0, max - 1).join("") + "…" : text
}

function makeColumns(label: string, labelMono: boolean, withShare = false): ReportColumn[] {
  return [
    { title: label, align: "left", mono: labelMono },
    ...VALUE_TITLES.map((title) => ({ title, align: "right" as const, mono: true })),
    ...(withShare ? [{ title: "Share", align: "right" as const, mono: true }] : []),
  ]
}

function renderTable(columns: readonly ReportColumn[], rows: readonly ReportRow[]): string[] {
  const labels = columns.map((column) => ({ label: column.title, align: column.align }))
  const widths = labels.map((column, index) => {
    let width = column.label.length
    for (const row of rows) {
      const len = String(row.cells[index] ?? "").length
      if (len > width) width = len
    }
    return width
  })
  const formatRow = (cells: readonly unknown[]): string =>
    cells
      .map((cell, index) => {
        const text = String(cell ?? "")
        return labels[index].align === "right" ? text.padStart(widths[index]) : text.padEnd(widths[index])
      })
      .join("  ")
      .replace(/\s+$/, "")
  return [formatRow(labels.map((column) => column.label)), ...rows.map((row) => formatRow(row.cells))]
}

function metricRows(t: TokenTotals): [string, string][] {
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

function metricSortValues(t: TokenTotals): number[] {
  return [t.requests, t.total, t.input, t.output, t.reasoning, t.cacheRead, t.cacheWrite, t.cost]
}

function stepWord(n: number): string {
  return `${n} ${n === 1 ? "step" : "steps"}`
}

function modelWord(n: number): string {
  return `${n} model${n === 1 ? "" : "s"}`
}

function cardsForTotals(t: TokenTotals, costHint: string): ReportCard[] {
  return [
    { label: "Total tokens", value: formatCount(t.total), hint: `${formatCount(t.cacheRead + t.cacheWrite)} cached` },
    { label: "Cost", value: formatCost(t.cost), hint: costHint },
    { label: "Steps", value: String(t.requests), hint: `${formatCount(t.input)} in · ${formatCount(t.output + t.reasoning)} out` },
  ]
}

function summaryCards(views: UsageViews): ReportCard[] {
  return (
    [
      ["Today", views.today],
      ["This week", views.week],
      ["This month", views.month],
      ["This session", views.session],
    ] as const
  ).map(([label, t]) => ({
    label,
    value: formatCount(t.total),
    hint: `${formatCost(t.cost)} · ${stepWord(t.requests)}`,
  }))
}

function tableReport(
  title: string,
  columns: ReportColumn[],
  rows: ReportRow[],
  extra: {
    readonly cards?: ReportCard[]
    readonly heading?: string
    readonly dataRows?: ReportRow[]
    readonly totalRow?: ReportRow
    readonly defaultSort?: ReportSort
  } = {},
): Report {
  const tableLines = renderTable(columns, rows)
  const lines = extra.heading ? [extra.heading, "", ...tableLines, "", NOTE] : [...tableLines, "", NOTE]
  return {
    title,
    lines,
    ...(extra.cards !== undefined ? { cards: extra.cards } : {}),
    ...(extra.heading !== undefined ? { heading: extra.heading } : {}),
    table: {
      columns,
      rows,
      ...(extra.dataRows !== undefined ? { dataRows: extra.dataRows } : {}),
      ...(extra.totalRow !== undefined ? { totalRow: extra.totalRow } : {}),
      ...(extra.defaultSort !== undefined ? { defaultSort: extra.defaultSort } : {}),
    },
    notes: [NOTE],
  }
}

const PERIODS = {
  days: { title: "Token usage by day", label: "Day", unit: "days", max: MAX_DAYS },
  weeks: { title: "Token usage by week (starts Monday)", label: "Week", unit: "weeks", max: MAX_WEEKS },
  months: { title: "Token usage by month", label: "Month", unit: "months", max: MAX_MONTHS },
} as const

type PeriodView = keyof typeof PERIODS

function buildPeriodReport(view: PeriodView, views: UsageViews): Report {
  const spec = PERIODS[view]
  const grouped: GroupedTotals[] = views[view]
  if (grouped.length === 0) return { title: spec.title, lines: ["No token usage recorded yet."] }
  const columns = makeColumns(spec.label, true)
  const dataRows: ReportRow[] = grouped.map((row) => ({
    cells: [row.key, ...numericCells(row.totals)],
    sort: [row.key, ...numericSort(row.totals)],
  }))
  const rows: ReportRow[] = grouped.slice(0, spec.max).map((row) => ({
    cells: [row.key, ...numericCells(row.totals)],
  }))
  const rest = grouped.slice(spec.max)
  if (rest.length > 0) {
    rows.push({
      cells: [`other (${rest.length} ${spec.unit})`, ...numericCells(sumTotals(rest.map((row) => row.totals)))],
      muted: true,
    })
  }
  const totalRow: ReportRow = { cells: ["TOTAL", ...numericCells(views.all)], accent: true }
  rows.push(totalRow)
  return tableReport(spec.title, columns, rows, {
    dataRows,
    totalRow,
    defaultSort: { column: 0, dir: "desc" },
  })
}

function buildSessionReport(
  entries: readonly UsageEntry[],
  sessions: readonly SessionInfo[],
  sessionID: string,
  views: UsageViews,
): Report {
  const title = "Token usage - this session (+ subagents)"
  const t = views.session
  const session = sessions.find((x) => x && x.id === sessionID)
  const name = session && typeof session.title === "string" && session.title.trim() ? session.title.trim() : sessionID || "(no session)"
  const heading = `Session: ${name}`
  if (t.requests === 0) return { title, lines: [heading, "", "No token usage recorded yet."] }
  const ids = subtreeIds(sessions, sessionID)
  const models = modelTotals(entries.filter((e) => ids.has(e.sessionID)))
  const shared = sharedModelIds(models)
  const columns = makeColumns("Model", true, true)
  const dataRows: ReportRow[] = models.map((row) => {
    const label = modelLabel(row.providerID, row.modelID, shared)
    return {
      cells: [
        truncate(label, MAX_MODEL),
        ...numericCells(row.totals),
        shareText(row.totals.cost, t.cost),
      ],
      sort: [label, ...numericSort(row.totals), row.totals.cost],
    }
  })
  const rows: ReportRow[] = models.map((row) => ({
    cells: [
      truncate(modelLabel(row.providerID, row.modelID, shared), MAX_MODEL),
      ...numericCells(row.totals),
      shareText(row.totals.cost, t.cost),
    ],
  }))
  const totalRow: ReportRow = { cells: ["TOTAL", ...numericCells(t), shareText(t.cost, t.cost)], accent: true }
  rows.push(totalRow)
  return tableReport(title, columns, rows, {
    cards: cardsForTotals(t, `${modelWord(models.length)} · list price`),
    heading,
    dataRows,
    totalRow,
    defaultSort: { column: COST_COLUMN, dir: "desc" },
  })
}

function buildSessionsReport(views: UsageViews): Report {
  const title = "Token usage by session (+ subagents)"
  if (views.sessions.length === 0) return { title, lines: ["No token usage recorded yet."] }
  const totalCost = views.all.cost
  const columns = makeColumns("Session", false, true)
  const dataRows: ReportRow[] = views.sessions.map((session) => ({
    cells: [
      truncate(session.title, MAX_TITLE),
      ...numericCells(session.totals),
      shareText(session.totals.cost, totalCost),
    ],
    sort: [session.title, ...numericSort(session.totals), session.totals.cost],
  }))
  const rows: ReportRow[] = views.sessions.slice(0, MAX_SESSIONS).map((session) => ({
    cells: [
      truncate(session.title, MAX_TITLE),
      ...numericCells(session.totals),
      shareText(session.totals.cost, totalCost),
    ],
  }))
  const rest = views.sessions.slice(MAX_SESSIONS)
  if (rest.length > 0) {
    const other = sumTotals(rest.map((row) => row.totals))
    rows.push({
      cells: [
        `other (${rest.length} ${rest.length === 1 ? "session" : "sessions"})`,
        ...numericCells(other),
        shareText(other.cost, totalCost),
      ],
      muted: true,
    })
  }
  const totalRow: ReportRow = {
    cells: ["TOTAL", ...numericCells(views.all), shareText(views.all.cost, views.all.cost)],
    accent: true,
  }
  rows.push(totalRow)
  const cards: ReportCard[] = [
    { label: "Sessions", value: String(views.sessions.length), hint: "root sessions" },
    { label: "Total tokens", value: formatCount(views.all.total), hint: `${formatCount(views.all.cacheRead + views.all.cacheWrite)} cached` },
    { label: "Cost", value: formatCost(views.all.cost), hint: stepWord(views.all.requests) },
  ]
  return tableReport(title, columns, rows, {
    cards,
    dataRows,
    totalRow,
    defaultSort: { column: COST_COLUMN, dir: "desc" },
  })
}

function buildModelsReport(entries: readonly UsageEntry[], views: UsageViews): Report {
  const title = "Token usage by model (all sessions)"
  const all = modelTotals(entries)
  if (all.length === 0) return { title, lines: ["No token usage recorded yet."] }
  const totalCost = views.all.cost
  const shared = sharedModelIds(all)
  const fullLabelOf = (row: ModelTotalsRow) => modelLabel(row.providerID, row.modelID, shared)
  const labelOf = (row: ModelTotalsRow) => truncate(fullLabelOf(row), MAX_MODEL)
  const columns = makeColumns("Model", true, true)
  const dataRows: ReportRow[] = all.map((row) => ({
    cells: [labelOf(row), ...numericCells(row.totals), shareText(row.totals.cost, totalCost)],
    sort: [fullLabelOf(row), ...numericSort(row.totals), row.totals.cost],
  }))
  const rows: ReportRow[] = all.slice(0, MAX_MODELS).map((row) => ({
    cells: [labelOf(row), ...numericCells(row.totals), shareText(row.totals.cost, totalCost)],
  }))
  const rest = all.slice(MAX_MODELS)
  if (rest.length > 0) {
    const other = sumTotals(rest.map((row) => row.totals))
    rows.push({
      cells: [
        `other (${rest.length} ${rest.length === 1 ? "model" : "models"})`,
        ...numericCells(other),
        shareText(other.cost, totalCost),
      ],
      muted: true,
    })
  }
  const totalRow: ReportRow = {
    cells: ["TOTAL", ...numericCells(views.all), shareText(views.all.cost, views.all.cost)],
    accent: true,
  }
  rows.push(totalRow)
  return tableReport(title, columns, rows, {
    cards: cardsForTotals(views.all, `${modelWord(all.length)} · Go + recorded`),
    dataRows,
    totalRow,
    defaultSort: { column: COST_COLUMN, dir: "desc" },
  })
}

function buildAllReport(views: UsageViews): Report {
  const columns: ReportColumn[] = [
    { title: "Metric", align: "left", mono: false },
    { title: "Value", align: "right", mono: true },
  ]
  const rawValues = metricSortValues(views.all)
  const dataRows: ReportRow[] = metricRows(views.all).map(([label, value], index) => ({
    cells: [label, value],
    sort: [label, rawValues[index]],
  }))
  const rows: ReportRow[] = dataRows.map((row) => ({ cells: row.cells }))
  return tableReport("Token usage (all time)", columns, rows, {
    cards: cardsForTotals(views.all, "Go + recorded"),
    dataRows,
  })
}

function buildSummaryReport(views: UsageViews): Report {
  const columns = makeColumns("Period", true)
  const periods: [string, TokenTotals][] = [
    ["Today", views.today],
    ["This week", views.week],
    ["This month", views.month],
    ["This session", views.session],
    ["All time", views.all],
  ]
  const dataRows: ReportRow[] = periods.map(([label, t]) => ({
    cells: [label, ...numericCells(t)],
    sort: [label, ...numericSort(t)],
  }))
  const rows: ReportRow[] = dataRows.map((row) => ({ cells: row.cells }))
  return tableReport("Token usage (all requests)", columns, rows, { cards: summaryCards(views), dataRows })
}

/** Builds a report for one view: summary | days | weeks | months | session | sessions | models | all. */
export function buildReport(view: ReportView, ctx: BuildReportContext = {}): Report {
  const entries = ctx.entries ?? []
  const sessions = ctx.sessions ?? []
  const sessionID = ctx.sessionID ?? ""
  const now = ctx.now ?? Date.now()
  const views = buildViews(entries, sessions, sessionID, now)
  switch (view) {
    case "days":
    case "weeks":
    case "months":
      return buildPeriodReport(view, views)
    case "session":
      return buildSessionReport(entries, sessions, sessionID, views)
    case "sessions":
      return buildSessionsReport(views)
    case "models":
      return buildModelsReport(entries, views)
    case "all":
      return buildAllReport(views)
    default:
      return buildSummaryReport(views)
  }
}

export function formatReportText(report: Pick<Report, "title" | "lines">): string {
  return `${report.title}\n\n${report.lines.join("\n")}`
}

const VIEW_ALIASES: Readonly<Record<string, ViewArg>> = {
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

export function viewForArgs(text?: string | null): ViewArg {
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
