// Desktop GUI part: a "Tokens" session panel. It only reads data through the plugin's own RPC.
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { PAGE_SIZE, clampPage, nextSort, pageCount, pageLabel, sortRows, type SortState } from "./table.ts"

const RPC_ID = "usage-tracker"
const PANEL_ID = "tokens"

type ReportViewId = "summary" | "all" | "session" | "sessions" | "days" | "weeks" | "months" | "models"
type ViewArg = ReportViewId | "help"

const VIEWS: { id: ReportViewId; label: string }[] = [
  { id: "summary", label: "Summary" },
  { id: "all", label: "All time" },
  { id: "session", label: "Session" },
  { id: "sessions", label: "All sessions" },
  { id: "days", label: "Days" },
  { id: "weeks", label: "Weeks" },
  { id: "months", label: "Months" },
  { id: "models", label: "Models" },
]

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

interface ReportCard {
  readonly label: string
  readonly value: string
  readonly hint: string
}

interface ReportNotice {
  readonly tone: "peak" | "off-peak"
  readonly label: string
  readonly detail: string
}

interface ReportTableColumn {
  readonly title: string
  readonly align: "left" | "right"
  readonly mono: boolean
}

interface ReportTableRow {
  readonly cells: string[]
  readonly accent: boolean
  readonly muted: boolean
  readonly sort?: (string | number)[]
}

interface ReportTable {
  readonly columns: ReportTableColumn[]
  readonly rows: ReportTableRow[]
  readonly dataRows?: ReportTableRow[]
  readonly totalRow?: ReportTableRow
  readonly defaultSort?: SortState
}

interface ReportState {
  view: ReportViewId
  title: string
  lines: string[]
  cards: ReportCard[]
  heading: string
  notes: string[]
  notice: ReportNotice | null
  table: ReportTable | null
  sort: SortState | null
  page: number
  loading: boolean
  queued: boolean
  loadedKey: string
  failedKey: string
  error: string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  if (isRecord(error) && typeof error.message === "string" && error.message) return error.message
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

function viewForArgs(text?: string | null): ViewArg {
  const key = String(text ?? "").trim().toLowerCase().split(/\s+/)[0] ?? ""
  return VIEW_ALIASES[key] ?? "help"
}

// The host wraps RPC output as { output } or { data: { output } }; accept both.
function unwrapRpc(response: unknown): unknown {
  if (isRecord(response) && response.ok === false) {
    const reason = typeof response.error === "string" && response.error !== "" ? response.error : "request failed"
    throw new Error(reason)
  }
  const body = isRecord(response) && "json" in response ? response.json : response
  if (isRecord(body)) {
    if ("output" in body) return body.output
    const data = body.data
    if (isRecord(data) && "output" in data) return data.output
    if (data !== undefined && Object.keys(body).every((key) => key === "ok" || key === "data")) return data
  }
  return body
}

function sanitizeCards(raw: unknown): ReportCard[] {
  if (!Array.isArray(raw)) return []
  const cards: ReportCard[] = []
  for (const card of raw) {
    if (!isRecord(card) || typeof card.label !== "string" || typeof card.value !== "string") continue
    cards.push({
      label: card.label,
      value: card.value,
      hint: typeof card.hint === "string" ? card.hint : "",
    })
  }
  return cards
}

function sanitizeNotes(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((note): note is string => typeof note === "string") : []
}

function sanitizeNotice(raw: unknown): ReportNotice | null {
  if (!isRecord(raw) || (raw.tone !== "peak" && raw.tone !== "off-peak")) return null
  if (typeof raw.label !== "string" || raw.label === "" || typeof raw.detail !== "string" || raw.detail === "") return null
  return { tone: raw.tone, label: raw.label, detail: raw.detail }
}

function sanitizeRow(raw: unknown): ReportTableRow | null {
  if (!isRecord(raw) || !Array.isArray(raw.cells)) return null
  const sort = Array.isArray(raw.sort)
    ? raw.sort.map((value) =>
        typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? value : "",
      )
    : undefined
  return {
    cells: raw.cells.map((cell) => String(cell)),
    accent: raw.accent === true,
    muted: raw.muted === true,
    ...(sort ? { sort } : {}),
  }
}

function sanitizeRows(raw: unknown): ReportTableRow[] {
  if (!Array.isArray(raw)) return []
  const rows: ReportTableRow[] = []
  for (const row of raw) {
    const clean = sanitizeRow(row)
    if (clean) rows.push(clean)
  }
  return rows
}

function sanitizeDefaultSort(raw: unknown, columnCount: number): SortState | undefined {
  if (!isRecord(raw)) return undefined
  const column = raw.column
  const dir = raw.dir
  if (typeof column !== "number" || !Number.isInteger(column) || column < 0 || column >= columnCount) return undefined
  if (dir !== "asc" && dir !== "desc") return undefined
  return { column, dir }
}

function sanitizeTable(raw: unknown): ReportTable | null {
  if (!isRecord(raw) || !Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null
  const columns: ReportTableColumn[] = []
  for (const column of raw.columns) {
    if (!isRecord(column) || typeof column.title !== "string") continue
    columns.push({
      title: column.title,
      align: column.align === "right" ? "right" : "left",
      mono: column.mono === true,
    })
  }
  const legacyRows = sanitizeRows(raw.rows)
  const explicitDataRows = Array.isArray(raw.dataRows) ? sanitizeRows(raw.dataRows) : undefined
  const explicitTotal = sanitizeRow(raw.totalRow)
  const legacyTotal = legacyRows.find((row) => row.accent)
  const totalRow = explicitTotal ?? legacyTotal
  const dataRows = explicitDataRows ?? legacyRows.filter((row) => row !== legacyTotal)
  if (columns.length < 2 || (legacyRows.length === 0 && dataRows.length === 0)) return null
  const defaultSort = sanitizeDefaultSort(raw.defaultSort, columns.length)
  return {
    columns,
    rows: legacyRows,
    dataRows,
    ...(totalRow ? { totalRow } : {}),
    ...(defaultSort ? { defaultSort } : {}),
  }
}

function wrapText(text: string, max: number): string[] {
  const lines: string[] = []
  let current = ""
  for (const word of text.split(/\s+/)) {
    if (!word) continue
    if (current === "") current = word
    else if (current.length + 1 + word.length <= max) current += " " + word
    else {
      lines.push(current)
      current = word
    }
  }
  if (current !== "") lines.push(current)
  return lines
}

// Estimated advance widths for mono / UI text at size 12; only used to size the numeric columns.
const MONO_CHAR = 7.3
const UI_CHAR = 6.9

function cardNode(card: ReportCard, index: number): UiNode {
  const children: UiNode[] = [
    ui.text(card.label, { size: 11, lineHeight: 15, color: "text-muted", noWrap: true }),
    ui.text(card.value, { size: 16, lineHeight: 22, weight: "semibold", color: "text-base", noWrap: true }),
  ]
  if (card.hint) {
    children.push(ui.text(card.hint, { size: 11, lineHeight: 15, color: "text-muted", noWrap: true, truncate: true }))
  }
  return ui.col(
    {
      key: "card-" + index,
      grow: 1,
      shrink: true,
      minW: 0,
      gap: 2,
      px: 10,
      py: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 6,
    },
    children,
  )
}

// Renders the structured table as real flex rows: flexible truncated label column, fixed-width
// right-aligned numeric columns. (ui.rich collapses runs of spaces, so padded text columns misalign.)
function renderTable(
  table: ReportTable,
  currentSort: SortState | null,
  currentPage: number,
  onSort: (column: number) => void,
  onPage: (page: number) => void,
): UiNode {
  const cols = table.columns
  const defaultSort =
    table.defaultSort && table.defaultSort.column >= 0 && table.defaultSort.column < cols.length
      ? table.defaultSort
      : null
  const effectiveSort =
    currentSort && currentSort.column >= 0 && currentSort.column < cols.length ? currentSort : defaultSort
  const rows = table.dataRows ?? table.rows.filter((row) => !row.accent)
  const totalRow = table.totalRow ?? table.rows.find((row) => row.accent) ?? null
  const sorted = sortRows(rows, effectiveSort)
  const total = sorted.length
  const page = clampPage(currentPage, total)
  const pages = pageCount(total)
  const pageRows = sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const widthRows = totalRow ? [...rows, totalRow] : rows
  const widths = cols.map((col, ci) => {
    if (ci === 0) return 0
    let longest = col.title.length + 2
    for (const row of widthRows) {
      const len = String(row.cells[ci] ?? "").length
      if (len > longest) longest = len
    }
    return Math.ceil(longest * (col.mono ? MONO_CHAR : UI_CHAR)) + 4
  })
  const cell = (text: string, col: ReportTableColumn, ci: number, row: ReportTableRow, key: string): UiNode => {
    const color: Color = row.accent ? "accent" : row.muted ? "text-muted" : "text-base"
    const base: UiTextProps = {
      key,
      size: 12,
      lineHeight: 18,
      noWrap: true,
      color,
      mono: col.mono === true,
      ...(row.accent ? { weight: "semibold" as const } : {}),
    }
    if (ci === 0) {
      return ui.text(text, { ...base, grow: 1, shrink: true, minW: 0, truncate: true })
    }
    return ui.text(text, { ...base, w: widths[ci], textAlign: col.align === "right" ? "end" : "start", tabular: true })
  }
  const headCells = cols.map((col, ci) => {
    const active = effectiveSort?.column === ci
    const arrow = active ? (effectiveSort.dir === "asc" ? " ↑" : " ↓") : ""
    const props = {
      key: "sort-" + ci,
      text: col.title + arrow,
      variant: "ghost" as const,
      size: "small" as const,
      onPress: () => onSort(ci),
    }
    if (ci === 0) return ui.button({ ...props, grow: 1, shrink: true, minW: 0 })
    return ui.button({ ...props, w: widths[ci] })
  })
  const headRow = ui.row(
    { key: "thead", w: "full", gap: 8, px: 1, py: 2, align: "center" },
    headCells,
  )
  const bodyRows = pageRows.map((row, ri) =>
    ui.row(
      { key: "tr-" + ri, w: "full", gap: 8, px: 1, py: 2, align: "center" },
      cols.map((col, ci) => cell(String(row.cells[ci] == null ? "" : row.cells[ci]), col, ci, row, "td-" + ri + "-" + ci)),
    ),
  )
  const children: UiNode[] = [
    headRow,
    ui.divider({ key: "thead-rule", w: "full", mx: 1, my: 2 }),
    ...bodyRows,
  ]
  if (totalRow) {
    children.push(ui.divider({ key: "total-rule", w: "full", mx: 1, my: 2 }))
    children.push(
      ui.row(
        { key: "tr-total", w: "full", gap: 8, px: 1, py: 2, align: "center" },
        cols.map((col, ci) =>
          cell(String(totalRow.cells[ci] == null ? "" : totalRow.cells[ci]), col, ci, totalRow, "td-total-" + ci),
        ),
      ),
    )
  }
  children.push(
    ui.row(
      { key: "pagination", w: "full", gap: 8, px: 1, py: 2, align: "center", justify: "between" },
      [
        ui.button({
          key: "page-prev",
          text: "Prev",
          variant: "ghost",
          size: "small",
          disabled: page <= 0,
          onPress: () => onPage(clampPage(page - 1, total)),
        }),
        ui.text(pageLabel(page, total), { key: "page-label", size: 11, lineHeight: 18, color: "text-muted", noWrap: true }),
        ui.button({
          key: "page-next",
          text: "Next",
          variant: "ghost",
          size: "small",
          disabled: page >= pages - 1,
          onPress: () => onPage(clampPage(page + 1, total)),
        }),
      ],
    ),
  )
  return ui.col({ key: "table", w: "full", gap: 0 }, children)
}

function pricingNoticeNode(notice: ReportNotice): UiNode {
  const peak = notice.tone === "peak"
  return ui.row(
    {
      key: "pricing-notice",
      w: "full",
      gap: 8,
      px: 10,
      py: 6,
      radius: 6,
      fill: peak ? "status-warning-bg" : "status-success-bg",
      border: "border-weak",
      borderWidth: 1,
      align: "start",
      minW: 0,
    },
    [
      ui.text(notice.label, {
        key: "pricing-notice-label",
        size: 11,
        lineHeight: 16,
        weight: "semibold",
        color: peak ? "status-warning" : "status-success",
        noWrap: true,
      }),
      ui.text(notice.detail, {
        key: "pricing-notice-detail",
        size: 11,
        lineHeight: 16,
        color: "text-muted",
        grow: 1,
        minW: 0,
        wrap: true,
      }),
    ],
  )
}

function headingNode(text: string): UiNode {
  return ui.text(text, {
    key: "heading",
    w: "full",
    size: 13,
    lineHeight: 20,
    weight: "semibold",
    color: "text-base",
    noWrap: true,
    truncate: true,
  })
}

function notesNodes(notes: readonly string[]): UiNode[] {
  const out: UiNode[] = []
  notes.forEach((note, ni) => {
    wrapText(String(note), 82).forEach((chunk, ci) => {
      out.push(
        ui.text(chunk, {
          key: "note-" + ni + "-" + ci,
          w: "full",
          size: 11,
          lineHeight: 16,
          color: "text-muted",
          mono: true,
          noWrap: true,
        }),
      )
    })
  })
  return out
}

// Fallback for reports without a table (help text, "no usage yet"): plain wrapped lines.
function fallbackLines(lines: readonly string[]): UiNode[] {
  const out: UiNode[] = []
  lines.forEach((line, index) => {
    if (line.trim() === "") return
    if (line.startsWith("Session: ")) {
      out.push(headingNode(line))
      return
    }
    wrapText(line, 82).forEach((chunk, ci) => {
      out.push(
        ui.text(chunk, {
          key: "line-" + index + "-" + ci,
          w: "full",
          size: 12,
          lineHeight: 18,
          color: "text-muted",
          mono: true,
          noWrap: true,
        }),
      )
    })
  })
  return out
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  const states = new Map<string, ReportState>()

  function stateFor(sessionId: string): ReportState {
    let state = states.get(sessionId)
    if (!state) {
      state = {
        view: "summary",
        title: "Token usage",
        lines: [],
        cards: [],
        heading: "",
        notes: [],
        notice: null,
        table: null,
        sort: null,
        page: 0,
        loading: false,
        queued: false,
        loadedKey: "",
        failedKey: "",
        error: undefined,
      }
      states.set(sessionId, state)
    }
    return state
  }

  function load(state: ReportState, sessionId: string, key: string): void {
    state.loading = true
    state.error = undefined
    task.spawn(async () => {
      try {
        const response = await Server.RpcAsync(RPC_ID, "report", { sessionID: sessionId, view: state.view })
        const output = unwrapRpc(response)
        if (!isRecord(output) || !Array.isArray(output.lines)) throw new Error("Bad report from server")
        state.title = typeof output.title === "string" ? output.title : "Token usage"
        state.lines = output.lines.map((line) => String(line))
        state.cards = sanitizeCards(output.cards)
        state.heading = typeof output.heading === "string" ? output.heading : ""
        state.notes = sanitizeNotes(output.notes)
        state.notice = sanitizeNotice(output.notice)
        state.table = sanitizeTable(output.table)
        state.loadedKey = key
        state.failedKey = ""
      } catch (error) {
        state.error = errorMessage(error)
        state.notice = null
        state.failedKey = key
      } finally {
        state.loading = false
        changed.Fire()
      }
    })
  }

  function schedule(state: ReportState, sessionId: string): void {
    const key = sessionId + "|" + state.view
    if (state.loading || state.queued) return
    if (key === state.loadedKey || key === state.failedKey) return
    state.queued = true
    task.defer(() => {
      state.queued = false
      if (state.loading) return
      if (key === state.loadedKey || key === state.failedKey) return
      load(state, sessionId, key)
    })
  }

  function refresh(): void {
    for (const state of states.values()) {
      state.loadedKey = ""
      state.failedKey = ""
    }
    changed.Fire()
  }

  function renderPanel(view: View, props: PanelProps): UiNode | null {
    const sessionId = typeof props.sessionId === "string" ? props.sessionId : ""
    const state = stateFor(sessionId)
    const revision = [
      changed.Version(),
      state.view,
      state.loadedKey,
      state.failedKey,
      state.loading ? "1" : "0",
      sessionId,
      state.error || "",
      state.page,
      state.sort ? state.sort.column + ":" + state.sort.dir : "default",
    ].join("|")

    return view.Memo("usage-tracker:" + sessionId, revision, () => {
      if (props.active !== false) schedule(state, sessionId)

      const header = ui.row({ w: "full", gap: 8, justify: "between", align: "center", minW: 0 }, [
        ui.text("Token usage", { size: 13, lineHeight: 18, weight: "semibold", noWrap: true }),
        ui.text(state.loading ? "Loading..." : state.title, {
          size: 11,
          lineHeight: 16,
          color: "text-muted",
          truncate: true,
          grow: 1,
          minW: 0,
        }),
      ])
      const tabs = ui.tabs({
        value: state.view,
        variant: "underline",
        items: VIEWS,
        onChange: view.Handler((event) => {
          const next = event && event.value
          if (typeof next !== "string" || next === state.view) return
          state.view = next as ReportViewId
          state.sort = null
          state.page = 0
          state.loadedKey = ""
          state.failedKey = ""
          changed.Fire()
        }),
      })

      let body: UiNode
      if (state.error) {
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, px: 3, py: 2 }, [
          ui.text("Could not load token usage: " + state.error, { size: 12, color: "status-danger" }),
        ])
      } else if (state.lines.length === 0) {
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, px: 3, py: 2 }, [
          ui.text(state.loading ? "Loading..." : "No token usage recorded yet.", { size: 12, color: "text-muted" }),
        ])
      } else {
        const children: UiNode[] = []
        if (state.cards.length > 0) {
          children.push(ui.row({ key: "cards", w: "full", gap: 8, minW: 0 }, state.cards.map((card, index) => cardNode(card, index))))
        }
        if (state.table) {
          if (state.heading) children.push(headingNode(state.heading))
          const defaultSort =
            state.table.defaultSort && state.table.defaultSort.column < state.table.columns.length
              ? state.table.defaultSort
              : null
          const activeSort =
            state.sort && state.sort.column < state.table.columns.length ? state.sort : defaultSort
          children.push(
            renderTable(
              state.table,
              state.sort,
              state.page,
              (column) => {
                state.sort = nextSort(activeSort, column)
                state.page = 0
                changed.Fire()
              },
              (page) => {
                state.page = page
                changed.Fire()
              },
            ),
          )
          if (state.notes.length > 0) {
            children.push(ui.col({ key: "notes", w: "full", gap: 0, mt: 2 }, notesNodes(state.notes)))
          }
        } else {
          children.push(ui.col({ key: "plain", w: "full", gap: 4 }, fallbackLines(state.lines)))
        }
        body = ui.col({ key: "content", w: "full", grow: 1, minH: 0, scrollY: true, px: 3, py: 2, gap: 8 }, children)
      }

      const footer = ui.row({ w: "full", gap: 6, pad: 3, align: "center", justify: "between" }, [
        ui.button({ text: "Refresh", size: "small", onPress: view.Handler(() => refresh()) }),
        ui.text("Updates when a turn finishes", { size: 11, color: "text-muted", noWrap: true }),
      ])

      const rootChildren: UiNode[] = [
        ui.col({ w: "full", gap: 8, px: 3, pt: 3, pb: 2 }, [header, tabs]),
        ui.divider({ w: "full", mx: 0, my: 0 }),
        body,
      ]
      if (state.notice) {
        rootChildren.push(ui.col({ key: "notice-wrap", w: "full", px: 3, pb: 2 }, [pricingNoticeNode(state.notice)]))
      }
      rootChildren.push(footer)
      return ui.col({ w: "full", h: "full", minH: 0, fill: "bg-base", color: "text-base" }, rootChildren)
    })
  }

  function openPanel(view: ReportViewId): void {
    const session = Sessions.Routed()
    if (!session || typeof session.id !== "string" || session.id === "") return
    const state = stateFor(session.id)
    state.view = view
    state.sort = null
    state.page = 0
    state.loadedKey = ""
    state.failedKey = ""
    changed.Fire()
    Layout.OpenPanel(PANEL_ID, { sessionId: session.id, mode: "select" })
  }

  async function showHelp(sessionId: string): Promise<void> {
    try {
      const response = await Server.RpcAsync(RPC_ID, "report", { sessionID: sessionId, view: "help" })
      const output = unwrapRpc(response)
      const lines = isRecord(output) && Array.isArray(output.lines) ? output.lines.map((line) => String(line)) : []
      const title = isRecord(output) && typeof output.title === "string" ? output.title : "Token usage commands"
      Toast.Show({
        title,
        description: lines.join("\n"),
        duration: 15,
      })
    } catch (error) {
      Toast.Error("Token usage", errorMessage(error))
    }
  }

  ctx.AddPanel({
    id: PANEL_ID,
    title: "Tokens",
    width: 660,
    order: 52,
    render: (view, props) => renderPanel(view, props),
  })

  // Client-side slash command: opens the panel with no session message and therefore no model turn.
  ctx.AddCommand({
    id: "open",
    title: "Tokens: Open usage panel",
    description: "Real token usage per session, day, week and month",
    group: "Usage tracker",
    section: "session",
    requiresSession: true,
    slash: { name: "tokens", arguments: true },
    run: (input) => {
      const session = Sessions.Routed()
      if (!session || typeof session.id !== "string" || session.id === "") return
      const view = viewForArgs(input)
      if (view === "help") return showHelp(session.id)
      openPanel(view)
    },
  })

  // Refresh the cached report when a turn finishes so the panel stays current while open.
  Server.OnEvent("session.idle").Connect(() => refresh())
})
