// Desktop GUI part: a "Tokens" session panel. It only reads data through the plugin's own RPC.
const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const RPC_ID = "usage-tracker"
const PANEL_ID = "tokens"
const VIEWS = [
  { id: "summary", label: "Summary" },
  { id: "session", label: "Session" },
  { id: "sessions", label: "All sessions" },
  { id: "days", label: "Days" },
  { id: "weeks", label: "Weeks" },
  { id: "months", label: "Months" },
  { id: "models", label: "Models" },
]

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
        state.loadedKey = key
        state.failedKey = ""
      } catch (error) {
        state.error = error && error.message ? error.message : String(error)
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

  const TABLE_HEADER = /^(Period|Model|Session|Day|Week|Month) .*Cost$/

  function cardNode(card, index) {
    const children = [
      ui.text(card.label, { size: 11, lineHeight: 15, color: "text-muted", noWrap: true }),
      ui.text(card.value, { size: 16, lineHeight: 22, weight: "semibold", color: "text-base", noWrap: true }),
    ]
    if (card.hint) {
      children.push(ui.text(card.hint, { size: 11, lineHeight: 15, color: "text-muted", noWrap: true, truncate: true }))
    }
    return ui.col(
      { key: "card-" + index, grow: 1, minW: 0, gap: 2, px: 10, py: 8, fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 6 },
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

  function lineNode(text, key) {
    if (text.trim() === "") return ui.box({ key, h: 8 })
    if (text.length > 84) {
      // Host text nodes do not wrap inside this panel, and one long line stretches the whole column
      // (cards row included) past the panel edge. Wrap in code into fixed-width muted lines instead.
      return ui.col(
        { key, w: "full", px: 1, py: 1, gap: 0 },
        wrapText(text, 82).map((chunk, index) =>
          ui.box({ key: key + "-" + index, w: "full", minH: 16, gap: 0 }, [
            ui.rich([{ text: chunk, color: "text-muted" }], {
              mono: true,
              size: 11,
              lineHeight: 16,
              noWrap: true,
              wrap: false,
              selectable: false,
            }),
          ]),
        ),
      )
    }
    if (text.startsWith("Session: ")) {
      return ui.box({ key, w: "full", minH: 22, px: 1, gap: 0 }, [
        ui.text(text, { size: 13, lineHeight: 20, weight: "semibold", color: "text-base", noWrap: true }),
      ])
    }
    const tone = text.startsWith("TOTAL ") ? "accent" : TABLE_HEADER.test(text) ? "text-muted" : "text-base"
    return ui.box({ key, w: "full", minH: 18, px: 1, gap: 0 }, [
      ui.rich([{ text, color: tone, mono: true }], {
        mono: true,
        size: 12,
        lineHeight: 18,
        noWrap: true,
        wrap: false,
        selectable: false,
      }),
    ])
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
          children.push(ui.row({ w: "full", gap: 8, minW: 0 }, state.cards.map((card, index) => cardNode(card, index))))
        }
        state.lines.forEach((line, index) => children.push(lineNode(line, "line-" + state.view + "-" + index)))
        body = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, px: 3, py: 2, gap: 6 }, children)
      }

      const footer = ui.row({ w: "full", gap: 6, pad: 3, align: "center", justify: "between" }, [
        ui.button({ text: "Refresh", size: "small", onPress: view.Handler(() => refresh()) }),
        ui.text("Updates when a turn finishes", { size: 11, color: "text-muted", noWrap: true }),
      ])

      return ui.col({ w: "full", h: "full", minH: 0, fill: "bg-base", color: "text-base" }, [
        ui.col({ w: "full", gap: 8, px: 3, pt: 3, pb: 2 }, [header, tabs]),
        ui.divider({ w: "full", mx: 0, my: 0 }),
        body,
        footer,
      ])
    })
  }

  function openPanel(toggle) {
    const session = Sessions.Routed()
    if (!session || typeof session.id !== "string" || session.id === "") return
    if (toggle) {
      const current = Layout.PanelState(PANEL_ID, session.id)
      if (current === "visible" || current === "selected") {
        Layout.ClosePanel(PANEL_ID, { sessionId: session.id })
        return
      }
    }
    Layout.OpenPanel(PANEL_ID, { sessionId: session.id, mode: "select" })
  }

  ctx.AddPanel({
    id: PANEL_ID,
    title: "Tokens",
    width: 660,
    order: 52,
    render: (view, props) => renderPanel(view, props),
  })

  ctx.AddCommand({
    id: "open",
    title: "Tokens: Open usage panel",
    description: "Real token usage per session, day, week and month",
    group: "Usage tracker",
    section: "session",
    slash: { name: "tokens-panel" },
    run: (input) => openPanel(String(input == null ? "" : input).trim() === ""),
  })

  // Refresh the cached report when a turn finishes so the panel stays current while open.
  Server.OnEvent("session.idle", { server: "*" }).Connect(() => refresh())
})
