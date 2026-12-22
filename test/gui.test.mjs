import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"

const pluginStub = "export default { defineWindow: (setup) => setup }"
const uiStub = "export default new Proxy({}, { get: (_, kind) => (a, b) => ({ kind: String(kind), a, b }) })"

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@opencode/plugin") {
      return { url: "data:text/javascript," + encodeURIComponent(pluginStub), shortCircuit: true }
    }
    if (specifier === "@opencode/ui") {
      return { url: "data:text/javascript," + encodeURIComponent(uiStub), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

globalThis.task = { defer: (fn) => fn(), spawn: (fn) => fn() }
const setupGui = (await import("../src/gui/init.ts")).default

// Loads the Desktop GUI half with stub host services so the slash command can be driven without Desktop.
function loadGui(options = {}) {
  const calls = { rpc: [], opened: [], toasts: [], commands: [], panels: [] }
  const reportOutput = options.report ?? { title: "Token usage", lines: ["ok"] }
  const services = {
    Server: {
      RpcAsync: (rpcId, method, input) => {
        calls.rpc.push({ rpcId, method, input })
        if (input?.view === "help") {
          return Promise.resolve({ ok: true, json: { title: "Token usage commands", lines: ["  /tokens", "  /tokens day"] } })
        }
        return Promise.resolve({ ok: true, json: reportOutput })
      },
      OnEvent: () => ({ Connect: () => {} }),
    },
    Sessions: { Routed: () => ({ id: "ses_test" }) },
    Layout: {
      OpenPanel: (id, options) => calls.opened.push({ id, options }),
      PanelState: () => "hidden",
      ClosePanel: () => {},
    },
    Toast: {
      Show: (spec) => calls.toasts.push(spec),
      Error: (title, description) => calls.toasts.push({ title, description, variant: "error" }),
    },
  }
  setupGui({
    CreateSignal: () => ({ Fire: () => {}, Version: () => 0 }),
    GetService: (name) => services[name],
    AddPanel: (spec) => calls.panels.push(spec),
    AddCommand: (spec) => calls.commands.push(spec),
  })
  return { calls, panel: calls.panels[0] }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

function nodesOf(tree) {
  const nodes = []
  const walk = (node) => {
    if (!node || typeof node !== "object") return
    if (node.kind) nodes.push(node)
    if (Array.isArray(node.b)) node.b.forEach(walk)
    if (Array.isArray(node.children)) node.children.forEach(walk)
  }
  walk(tree)
  return nodes
}

function findButton(tree, key) {
  return nodesOf(tree).find((node) => node.kind === "button" && node.a && node.a.key === key)
}

function textValues(tree, pattern) {
  return nodesOf(tree)
    .filter((node) => node.kind === "text" && typeof node.a === "string" && (!pattern || pattern.test(node.a)))
    .map((node) => node.a)
}

function tableFixture(count = 12) {
  const dataRows = Array.from({ length: count }, (_, i) => {
    const n = i + 1
    const label = "row-" + String(n).padStart(2, "0")
    return { cells: [label, String(count + 1 - n)], sort: [label, count + 1 - n] }
  })
  const total = dataRows.reduce((sum, row) => sum + row.sort[1], 0)
  return {
    columns: [
      { title: "Name", align: "left", mono: false },
      { title: "Count", align: "right", mono: true },
    ],
    rows: dataRows.slice(0, 10).map((row) => ({ cells: row.cells })).concat([{ cells: ["TOTAL", String(total)], accent: true }]),
    dataRows,
    totalRow: { cells: ["TOTAL", String(total)], accent: true },
    defaultSort: { column: 1, dir: "desc" },
  }
}

async function renderPanel(panel, view) {
  panel.render(view, { sessionId: "ses_test", active: true })
  await flush()
  return panel.render(view, { sessionId: "ses_test", active: true })
}

async function refreshPanel(panel, view) {
  const tree = await renderPanel(panel, view)
  const button = nodesOf(tree).find((node) => node.kind === "button" && node.a && node.a.text === "Refresh")
  assert.ok(button, "Refresh button rendered")
  button.a.onPress({})
  return renderPanel(panel, view)
}

test("/tokens is a GUI slash command that opens the panel at the requested view without posting", async () => {
  const { calls, panel } = loadGui()
  assert.equal(calls.commands.length, 1)
  const command = calls.commands[0]
  assert.equal(command.slash.name, "tokens")
  assert.equal(command.slash.arguments, true)

  const view = { Memo: (_key, _version, build) => build(), Handler: (fn) => fn }
  for (const [arg, expected] of [
    ["", "summary"],
    ["summary", "summary"],
    ["session", "session"],
    ["sessions", "sessions"],
    ["day", "days"],
    ["week", "weeks"],
    ["month", "months"],
    ["models", "models"],
    ["all", "all"],
  ]) {
    const before = calls.rpc.length
    command.run(arg)
    assert.equal(calls.opened.at(-1).id, "tokens")
    assert.equal(calls.opened.at(-1).options.sessionId, "ses_test")
    panel.render(view, { sessionId: "ses_test", active: true })
    await flush()
    assert.equal(calls.rpc.length, before + 1, `arg ${JSON.stringify(arg)} fetched one report`)
    assert.equal(calls.rpc.at(-1).rpcId, "usage-tracker")
    assert.equal(calls.rpc.at(-1).method, "report")
    assert.equal(calls.rpc.at(-1).input.sessionID, "ses_test")
    assert.equal(calls.rpc.at(-1).input.view, expected)
  }
})

test("/tokens help shows command help as a toast instead of posting", async () => {
  const { calls } = loadGui()
  await calls.commands[0].run("help")
  await calls.commands[0].run("bogus")
  assert.equal(calls.opened.length, 0)
  assert.equal(calls.toasts.length, 2)
  assert.equal(calls.toasts[0].title, "Token usage commands")
  assert.ok(calls.toasts[0].description.includes("/tokens day"))
  assert.equal(calls.rpc.map((call) => call.input.view).join(","), "help,help")
})

test("panel shows the peak-pricing notice returned by the report RPC", async () => {
  const notice = {
    tone: "peak",
    label: "On-peak now (×2)",
    detail: "On-peak: Mon–Fri 01:00–04:00, 06:00–10:00 UTC (DeepSeek Go ×2) · Off-peak: all other times",
  }
  const { calls, panel } = loadGui({ report: { title: "Token usage", lines: ["ok"], notice } })
  const view = { Memo: (_key, _version, build) => build(), Handler: (fn) => fn }
  calls.commands[0].run("summary")
  panel.render(view, { sessionId: "ses_test", active: true })
  await flush()
  const tree = panel.render(view, { sessionId: "ses_test", active: true })
  const nodes = []
  const walk = (node) => {
    if (!node || typeof node !== "object") return
    nodes.push(node)
    if (Array.isArray(node.b)) node.b.forEach(walk)
    if (Array.isArray(node.children)) node.children.forEach(walk)
  }
  walk(tree)
  assert.ok(nodes.some((node) => node.kind === "text" && node.a === notice.label), "notice label rendered")
  assert.ok(nodes.some((node) => node.kind === "text" && node.a === notice.detail), "notice detail rendered")
  const banner = nodes.find((node) => node.kind === "row" && node.a && node.a.key === "pricing-notice")
  assert.ok(banner, "notice container rendered")
  assert.equal(banner.a.fill, "status-warning-bg")
  const wrappers = tree.b
  const noticeIndex = wrappers.findIndex((node) => node && node.a && node.a.key === "notice-wrap")
  const contentIndex = wrappers.findIndex((node) => node && node.a && node.a.key === "content")
  assert.ok(noticeIndex > contentIndex, "notice sits below the panel content")
  assert.equal(noticeIndex, wrappers.length - 2, "notice sits just above the footer")
})

test("panel sorts and paginates full table rows while keeping TOTAL pinned", async () => {
  const report = { title: "Token usage", lines: ["ok"], table: tableFixture(12) }
  const { calls, panel } = loadGui({ report })
  const view = { Memo: (_key, _version, build) => build(), Handler: (fn) => fn }
  calls.commands[0].run("models")
  let tree = await renderPanel(panel, view)

  assert.deepEqual(textValues(tree, /^row-\d\d$/), Array.from({ length: 10 }, (_, i) => "row-" + String(i + 1).padStart(2, "0")))
  assert.ok(textValues(tree).includes("TOTAL"))
  assert.ok(textValues(tree).includes("Page 1 of 2 · 12 rows"))
  assert.equal(findButton(tree, "page-prev").a.disabled, true)
  assert.equal(findButton(tree, "page-next").a.disabled, false)

  findButton(tree, "page-next").a.onPress({})
  tree = await renderPanel(panel, view)
  assert.deepEqual(textValues(tree, /^row-\d\d$/), ["row-11", "row-12"])
  assert.ok(textValues(tree).includes("TOTAL"))
  assert.ok(textValues(tree).includes("Page 2 of 2 · 12 rows"))
  assert.equal(findButton(tree, "page-prev").a.disabled, false)
  assert.equal(findButton(tree, "page-next").a.disabled, true)

  findButton(tree, "sort-1").a.onPress({})
  tree = await renderPanel(panel, view)
  assert.deepEqual(
    textValues(tree, /^row-\d\d$/),
    Array.from({ length: 10 }, (_, i) => "row-" + String(12 - i).padStart(2, "0")),
  )
  assert.ok(textValues(tree).includes("Page 1 of 2 · 12 rows"))
  assert.equal(findButton(tree, "sort-1").a.text, "Count ↑")

  findButton(tree, "sort-1").a.onPress({})
  tree = await renderPanel(panel, view)
  assert.deepEqual(textValues(tree, /^row-\d\d$/), Array.from({ length: 10 }, (_, i) => "row-" + String(i + 1).padStart(2, "0")))
  assert.equal(findButton(tree, "sort-1").a.text, "Count ↓")
})

test("panel resets page and sort when switching tabs", async () => {
  const report = { title: "Token usage", lines: ["ok"], table: tableFixture(12) }
  const { calls, panel } = loadGui({ report })
  const view = { Memo: (_key, _version, build) => build(), Handler: (fn) => fn }
  calls.commands[0].run("sessions")
  let tree = await renderPanel(panel, view)
  findButton(tree, "page-next").a.onPress({})
  tree = await renderPanel(panel, view)
  assert.ok(textValues(tree).includes("Page 2 of 2 · 12 rows"))
  const tabs = nodesOf(tree).find((node) => node.kind === "tabs")
  tabs.a.onChange({ value: "models" })
  tree = await renderPanel(panel, view)
  assert.ok(textValues(tree).includes("Page 1 of 2 · 12 rows"))
  assert.equal(textValues(tree, /^row-\d\d$/)[0], "row-01")
})

test("panel falls back to legacy table rows and clamps page after refresh shrinks rows", async () => {
  const legacy = {
    columns: [
      { title: "Model", align: "left", mono: true },
      { title: "Total", align: "right", mono: true },
    ],
    rows: [
      { cells: ["model-a", "5"] },
      { cells: ["other (2 models)", "3"], muted: true },
      { cells: ["TOTAL", "8"], accent: true },
    ],
  }
  const legacyGui = loadGui({ report: { title: "Token usage", lines: ["ok"], table: legacy } })
  const view = { Memo: (_key, _version, build) => build(), Handler: (fn) => fn }
  legacyGui.calls.commands[0].run("models")
  const legacyTree = await renderPanel(legacyGui.panel, view)
  assert.ok(textValues(legacyTree).includes("model-a"))
  assert.ok(textValues(legacyTree).includes("other (2 models)"))
  assert.ok(textValues(legacyTree).includes("TOTAL"))
  assert.ok(textValues(legacyTree).includes("Page 1 of 1 · 2 rows"))

  const report = { title: "Token usage", lines: ["ok"], table: tableFixture(12) }
  const { calls, panel } = loadGui({ report })
  calls.commands[0].run("models")
  let tree = await renderPanel(panel, view)
  findButton(tree, "page-next").a.onPress({})
  tree = await renderPanel(panel, view)
  assert.ok(textValues(tree).includes("Page 2 of 2 · 12 rows"))
  report.table = tableFixture(3)
  tree = await refreshPanel(panel, view)
  assert.ok(textValues(tree).includes("Page 1 of 1 · 3 rows"))
  assert.deepEqual(textValues(tree, /^row-\d\d$/), ["row-01", "row-02", "row-03"])
})

test("server plugin registers no /tokens command and posts nothing to the session", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8")
  assert.equal(source.includes("ctx.command.transform"), false)
  assert.equal(source.includes("session.prompt"), false)
})
