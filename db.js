// Read-only access to OpenCode's local SQLite database. Works under Bun (OpenCode server) and Node (tests).
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const USAGE_SQL = "SELECT session_id, time_created, data FROM session_message WHERE type IN ('assistant', 'compaction')"
export const SESSIONS_SQL = "SELECT id, title, parent_id FROM session_v2"

export function opencodeDbPath(env = process.env) {
  const custom = typeof env.OPENCODE_DB === "string" ? env.OPENCODE_DB.trim() : ""
  if (custom && custom !== ":memory:") return custom
  return join(homedir(), ".local", "share", "opencode", "opencode.db")
}

async function openReadOnly(path) {
  if (typeof Bun !== "undefined") {
    const { Database } = await import("bun:sqlite")
    const db = new Database(path, { readonly: true })
    return { all: (sql) => db.query(sql).all(), close: () => db.close() }
  }
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(path, { readOnly: true })
  return { all: (sql) => db.prepare(sql).all(), close: () => db.close() }
}

/** Reads the assistant-message usage rows and the session list. Missing DB means no data. */
export async function loadUsageData(path = opencodeDbPath()) {
  if (!path || !existsSync(path)) return { rows: [], sessions: [] }
  const db = await openReadOnly(path)
  try {
    const rows = db.all(USAGE_SQL)
    let sessions = []
    try {
      sessions = db.all(SESSIONS_SQL)
    } catch {
      sessions = []
    }
    return { rows, sessions }
  } finally {
    db.close()
  }
}
