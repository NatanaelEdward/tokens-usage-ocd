import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { loadUsageData, opencodeDbPath } from "../src/db.ts"

test("opencodeDbPath honors OPENCODE_DB and otherwise uses ~/.local/share/opencode/opencode.db", () => {
  assert.equal(opencodeDbPath({ OPENCODE_DB: "C:/tmp/custom.db" }), "C:/tmp/custom.db")
  const fallback = opencodeDbPath({})
  assert.ok(fallback.endsWith(join(".local", "share", "opencode", "opencode.db")))
  assert.equal(opencodeDbPath({ OPENCODE_DB: ":memory:" }), fallback)
  assert.equal(opencodeDbPath({ OPENCODE_DB: "   " }), fallback)
})

test("loadUsageData reads assistant messages and sessions from a fixture db", async () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-"))
  const file = join(dir, "opencode.db")
  try {
    const db = new DatabaseSync(file)
    db.exec(`
      CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE session_v2 (id TEXT, title TEXT, parent_id TEXT);
      INSERT INTO session_v2 (id, title, parent_id) VALUES ('s1', 'Chat', NULL), ('s2', 'Kid', 's1');
    `)
    const ins = db.prepare("INSERT INTO session_message (id, session_id, type, time_created, data) VALUES (?, ?, ?, ?, ?)")
    ins.run(
      "m1",
      "s1",
      "assistant",
      1000,
      JSON.stringify({
        model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
        tokens: { input: 5, output: 1, reasoning: 2, cache: { read: 100, write: 3 } },
        cost: 0.25,
        content: [{ type: "text", text: "large message text must not be selected" }],
      }),
    )
    ins.run("m2", "s1", "user", 1001, JSON.stringify({ text: "hi" }))
    ins.run("m3", "s2", "assistant", 1002, JSON.stringify({ tokens: { output: 7 } }))
    ins.run("m4", "s2", "compaction", 1003, JSON.stringify({ tokens: { input: 9 } }))
    ins.run("m5", "s1", "assistant", 1004, "{broken json")
    db.close()

    const data = await loadUsageData(file)
    assert.equal(data.rows.length, 3) // user row filtered out; compaction usage included; broken JSON skipped
    assert.deepEqual(
      data.rows.map((r) => r.session_id).sort(),
      ["s1", "s2", "s2"],
    )
    // Rows are projected columns only: no message `data` blob is fetched.
    const m1 = data.rows.find((r) => r.tokens_input === 5)
    assert.ok(m1)
    assert.equal("data" in m1, false)
    assert.equal(m1.provider_id, "opencode-go")
    assert.equal(m1.model_id, "deepseek-v4.1-flash")
    assert.equal(m1.tokens_output, 1)
    assert.equal(m1.tokens_reasoning, 2)
    assert.equal(m1.tokens_cache_read, 100)
    assert.equal(m1.tokens_cache_write, 3)
    assert.equal(m1.cost, 0.25)
    assert.deepEqual(
      data.sessions.map((s) => s.id).sort(),
      ["s1", "s2"],
    )
    assert.equal(typeof data.sessions[0].title, "string")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("loadUsageData caches by database file state and reloads after a write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-"))
  const file = join(dir, "opencode.db")
  try {
    const db = new DatabaseSync(file)
    db.exec(`
      CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE session_v2 (id TEXT, title TEXT, parent_id TEXT);
    `)
    const ins = db.prepare("INSERT INTO session_message (id, session_id, type, time_created, data) VALUES (?, ?, ?, ?, ?)")
    ins.run("m1", "s1", "assistant", 1000, JSON.stringify({ tokens: { input: 5 } }))
    db.close()

    const a = await loadUsageData(file)
    const b = await loadUsageData(file)
    assert.equal(a.rows.length, 1)
    assert.equal(a.rows, b.rows) // unchanged file: served from cache

    const db2 = new DatabaseSync(file)
    db2
      .prepare("INSERT INTO session_message (id, session_id, type, time_created, data) VALUES (?, ?, ?, ?, ?)")
      .run("m2", "s1", "assistant", 1001, JSON.stringify({ tokens: { input: 6 } }))
    db2.close()

    const c = await loadUsageData(file)
    assert.equal(c.rows.length, 2) // file changed: reloaded
    assert.notEqual(c.rows, a.rows)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("loadUsageData returns empty data for a missing database instead of throwing", async () => {
  const data = await loadUsageData(join(tmpdir(), "usage-tracker-missing-" + Date.now() + ".db"))
  assert.deepEqual(data, { rows: [], sessions: [] })
})
