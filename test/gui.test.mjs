import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import vm from "node:vm"

// Loads the Desktop GUI half with stub host services so the slash command can be driven without Desktop.
function loadGui() {
  const source = readFileSync(new URL("../gui/init.js", import.meta.url), "utf8")
  const calls = { rpc: [], opened: [], toasts: [], commands: [], panels: [] }
  let panel = null

  const services = {
    Server: {
      RpcAsync: (rpcId, method, input) => {
        calls.rpc.push({ rpcId, method, input })
        if (input?.view === "help") {
          return Promise.resolve({ ok: true, json: { title: "Token usage commands", lines: ["  /tokens", "  /tokens day"] } })
        }
        return Promise.resolve({ ok: true, json: { title: "Token usage", lines: ["ok"] } })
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

  const ui = new Proxy({}, { get: (_, kind) => (a, b) => ({ kind: String(kind), a, b }) })
  const plugin = { defineWindow: (setup) => setup }
  const module = { exports: {} }
  const task = { defer: (fn) => fn(), spawn: (fn) => fn() }
  const sandbox = {
    require: (name) => (name === "@opencode/plugin" ? plugin : ui),
    module,
    task,
    console,
  }
  vm.runInNewContext(source, sandbox, { filename: "gui/init.js" })
  module.exports({
    CreateSignal: () => ({ Fire: () => {}, Version: () => 0 }),
    GetService: (name) => services[name],
    AddPanel: (spec) => calls.panels.push(spec),
    AddCommand: (spec) => calls.commands.push(spec),
  })
  panel = calls.panels[0]
  return { calls, panel }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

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

test("server plugin registers no /tokens command and posts nothing to the session", () => {
  const source = readFileSync(new URL("../server.js", import.meta.url), "utf8")
  assert.equal(source.includes("ctx.command.transform"), false)
  assert.equal(source.includes("session.prompt"), false)
})
