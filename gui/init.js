// Desktop GUI part: a "Tokens" session panel. It only reads data through the plugin's own RPC.
const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const RPC_ID = "usage-tracker"
const PANEL_ID = "tokens"
const VIEWS = [
  { id: "summary", label: "Summary" },
  { id: "all", label: "All time" },
  { id: "session", label: "Session" },
  { id: "sessions", label: "All sessions" },
  { id: "days", label: "Days" },
  { id: "weeks", label: "Weeks" },
  { id: "months", label: "Months" },
  { id: "models", label: "Models" },
]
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

function viewForArgs(text) {
  const key = String(text ?? "").trim().toLowerCase().split(/\s+/)[0] ?? ""
  return VIEW_ALIASES[key] ?? "help"
}

// The host wraps RPC output as { output } or { data: { output } }; accept both.
function unwrapRpc(response) {
  if (response && typeof response === "object" && response.ok === false) {
    const reason = typeof response.error === "string" && response.error !== "" ? response.error : "request failed"
    throw new Error(reason)
  }
  const body = response && typeof response === "object" && "json" in response ? response.json : response
  if (body && typeof body === "object") {
    if ("output" in body) return body.output
    const data = body.data
    if (data && typeof data === "object" && "output" in data) return data.output
    if (data !== undefined && Object.keys(body).every((key) => key === "ok" || key === "data")) return data
  }
  return body
}

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  const states = new Map()

  function stateFor(sessionId) {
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

  function load(state, sessionId, key) {
    state.loading = true
    state.error = undefined
    task.spawn(async () => {
      try {
        const response = await Server.RpcAsync(RPC_ID, "report", { sessionID: sessionId, view: state.view })
        const output = unwrapRpc(response)
        if (!output || !Array.isArray(output.lines)) throw new Error("Bad report from server")
        state.title = typeof output.title === "string" ? output.title : "Token usage"
        state.lines = output.lines.map((line) => String(line))
        state.cards = Array.isArray(output.cards)
          ? output.cards
              .filter((card) => card && typeof card.label === "string" && typeof card.value === "string")
              .map((card) => ({ label: card.label, value: card.value, hint: typeof card.hint === "string" ? card.hint : "" }))
          : []
        state.heading = typeof output.heading === "string" ? output.heading : ""
        state.notes = Array.isArray(output.notes) ? output.notes.filter((note) => typeof note === "string") : []
        state.notice = sanitizeNotice(output.notice)
        state.table = sanitizeTable(output.table)
        state.loadedKey = key
        state.failedKey = ""
      } catch (error) {
        state.error = error && error.message ? error.message : String(error)
        state.notice = null
        state.failedKey = key
      } finally {
        state.loading = false
        changed.Fire()
      }
    })
  }

  function schedule(state, sessionId) {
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

  function refresh() {
    for (const state of states.values()) {
      state.loadedKey = ""
      state.failedKey = ""
    }
    changed.Fire()
  }

  function sanitizeNotice(raw) {
    if (!raw || (raw.tone !== "peak" && raw.tone !== "off-peak")) return null
    if (typeof raw.label !== "string" || raw.label === "" || typeof raw.detail !== "string" || raw.detail === "") return null
    return { tone: raw.tone, label: raw.label, detail: raw.detail }
  }

  function sanitizeTable(raw) {
    if (!raw || !Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null
    const columns = raw.columns
      .filter((column) => column && typeof column.title === "string")
      .map((column) => ({ title: column.title, align: column.align === "right" ? "right" : "left", mono: column.mono === true }))
    const rows = raw.rows
      .filter((row) => row && Array.isArray(row.cells))
      .map((row) => ({ cells: row.cells.map((cell) => String(cell)), accent: row.accent === true, muted: row.muted === true }))
    if (columns.length < 2 || rows.length === 0) return null
    return { columns, rows }
  }

  function cardNode(card, index) {
    const children = [
      ui.text(card.label, { size: 11, lineHeight: 15, color: "text-muted", noWrap: true }),
      ui.text(card.value, { size: 16, lineHeight: 22, weight: "semibold", color: "text-base", noWrap: true }),
    ]
    if (card.hint) {
      children.push(ui.text(card.hint, { size: 11, lineHeight: 15, color: "text-muted", noWrap: true, truncate: true }))
    }
    return ui.col(
      { key: "card-" + index, grow: 1, shrink: true, minW: 0, gap: 2, px: 10, py: 8, fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 6 },
      children,
    )
  }

  function wrapText(text, max) {
    const lines = []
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

  // Renders the structured table as real flex rows: flexible truncated label column, fixed-width
  // right-aligned numeric columns. (ui.rich collapses runs of spaces, so padded text columns misalign.)
  function renderTable(table) {
    const cols = table.columns
    const widths = cols.map((col, ci) => {
      if (ci === 0) return 0
      const longest = Math.max(col.title.length, ...table.rows.map((row) => (row.cells[ci] || "").length))
      return Math.ceil(longest * (col.mono ? MONO_CHAR : UI_CHAR)) + 4
    })
    const cell = (text, col, ci, row, isHeader, key) => {
      const color = isHeader ? "text-muted" : row && row.accent ? "accent" : row && row.muted ? "text-muted" : "text-base"
      const base = {
        key,
        size: isHeader ? 11 : 12,
        lineHeight: 18,
        noWrap: true,
        color,
        mono: col.mono === true,
        ...(row && row.accent ? { weight: "semibold" } : {}),
      }
      if (ci === 0) {
        return ui.text(text, { ...base, grow: 1, shrink: true, minW: 0, truncate: true })
      }
      return ui.text(text, { ...base, w: widths[ci], textAlign: col.align === "right" ? "end" : "start", tabular: true })
    }
    const headRow = ui.row(
      { key: "thead", w: "full", gap: 8, px: 1, py: 2, align: "center" },
      cols.map((col, ci) => cell(col.title, col, ci, null, true, "th-" + ci)),
    )
    const bodyRows = table.rows.map((row, ri) =>
      ui.row(
        { key: "tr-" + ri, w: "full", gap: 8, px: 1, py: 2, align: "center" },
        cols.map((col, ci) => cell(String(row.cells[ci] == null ? "" : row.cells[ci]), col, ci, row, false, "td-" + ri + "-" + ci)),
      ),
    )
    return ui.col({ key: "table", w: "full", gap: 0 }, [headRow, ui.divider({ key: "thead-rule", w: "full", mx: 1, my: 2 }), ...bodyRows])
  }

  function pricingNoticeNode(notice) {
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

  function headingNode(text) {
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

  function notesNodes(notes) {
    const out = []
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
  function fallbackLines(lines) {
    const out = []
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

  function renderPanel(view, props) {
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
          state.view = next
          state.loadedKey = ""
          state.failedKey = ""
          changed.Fire()
        }),
      })

      let body
      if (state.error) {
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, px: 3, py: 2 }, [
          ui.text("Could not load token usage: " + state.error, { size: 12, color: "status-danger" }),
        ])
      } else if (state.lines.length === 0) {
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, px: 3, py: 2 }, [
          ui.text(state.loading ? "Loading..." : "No token usage recorded yet.", { size: 12, color: "text-muted" }),
        ])
      } else {
        const children = []
        if (state.cards.length > 0) {
          children.push(ui.row({ key: "cards", w: "full", gap: 8, minW: 0 }, state.cards.map((card, index) => cardNode(card, index))))
        }
        if (state.table) {
          if (state.heading) children.push(headingNode(state.heading))
          children.push(renderTable(state.table))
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

      const rootChildren = [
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

  function openPanel(view) {
    const session = Sessions.Routed()
    if (!session || typeof session.id !== "string" || session.id === "") return
    const state = stateFor(session.id)
    state.view = view
    state.loadedKey = ""
    state.failedKey = ""
    changed.Fire()
    Layout.OpenPanel(PANEL_ID, { sessionId: session.id, mode: "select" })
  }

  async function showHelp(sessionId) {
    try {
      const response = await Server.RpcAsync(RPC_ID, "report", { sessionID: sessionId, view: "help" })
      const output = unwrapRpc(response)
      const lines = output && Array.isArray(output.lines) ? output.lines.map((line) => String(line)) : []
      Toast.Show({
        title: output && typeof output.title === "string" ? output.title : "Token usage commands",
        description: lines.join("\n"),
        duration: 15,
      })
    } catch (error) {
      Toast.Error("Token usage", error && error.message ? error.message : String(error))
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
  Server.OnEvent("session.idle", { server: "*" }).Connect(() => refresh())
})
