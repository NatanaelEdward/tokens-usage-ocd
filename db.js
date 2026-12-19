// Read-only access to OpenCode's local SQLite database. Works under Bun (OpenCode server) and Node (tests).
import { existsSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// Only the fields reports need are extracted inside SQLite (one json_extract call = one JSON parse per row),
// so message content is never loaded into JS.
export const USAGE_SQL = `
  SELECT
    session_id,
    time_created,
    json_extract(data,
      '$.tokens.input', '$.tokens.output', '$.tokens.reasoning',
      '$.tokens.cache.read', '$.tokens.cache.write',
      '$.cost', '$.model.providerID', '$.model.id') AS v
  FROM session_message
  WHERE type IN ('assistant', 'compaction')
    AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.tokens') END) IS NOT NULL
`

const FIELDS = [
  "tokens_input",
  "tokens_output",
  "tokens_reasoning",
  "tokens_cache_read",
  "tokens_cache_write",
  "cost",
  "provider_id",
  "model_id",
]

// Expands the compact `v` JSON array into named columns (same shape parseRows expects).
function projectRow(row) {
  let values = null
  try {
    values = typeof row.v === "string" ? JSON.parse(row.v) : row.v
  } catch {
    values = null
  }
  const out = { session_id: row.session_id, time_created: row.time_created }
  for (let i = 0; i < FIELDS.length; i++) out[FIELDS[i]] = Array.isArray(values) ? (values[i] ?? null) : null
  return out
}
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

// Database file state (main file + WAL) used as the cache key; OpenCode writes to the WAL first.
function fileState(path) {
  const parts = [path]
  for (const suffix of ["", "-wal"]) {
    try {
      const st = statSync(path + suffix)
      parts.push(`${st.size}:${st.mtimeMs}`)
    } catch {
      parts.push("-")
    }
  }
  return parts.join("|")
}

let cache = { key: "", data: undefined }

/**
 * Reads the projected usage rows and the session list. Missing DB means no data.
 * Result is cached until the database files change, so repeated report views cost one read.
 */
export async function loadUsageData(path = opencodeDbPath()) {
  if (!path || !existsSync(path)) return { rows: [], sessions: [] }
  const key = fileState(path)
  if (cache.data && cache.key === key) return cache.data
  const db = await openReadOnly(path)
  try {
    const rows = db.all(USAGE_SQL).map(projectRow)
    let sessions = []
    try {
      sessions = db.all(SESSIONS_SQL)
    } catch {
      sessions = []
    }
    const data = { rows, sessions }
    cache = { key, data }
    return data
  } finally {
    db.close()
  }
}
