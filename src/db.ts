// Read-only access to OpenCode's local SQLite database. Works under Bun (OpenCode server) and Node (tests).
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { isRecord } from "./guards.ts"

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
export const SESSIONS_SQL = "SELECT id, title, parent_id FROM session_v2"

export interface ProjectedUsageRow {
  readonly session_id: string
  readonly time_created: number | null
  readonly tokens_input: number | null
  readonly tokens_output: number | null
  readonly tokens_reasoning: number | null
  readonly tokens_cache_read: number | null
  readonly tokens_cache_write: number | null
  readonly cost: number | null
  readonly provider_id: string | null
  readonly model_id: string | null
}

export interface SessionRow {
  readonly id: string
  readonly title: string | null
  readonly parent_id: string | null
}

export interface UsageData {
  readonly rows: ProjectedUsageRow[]
  readonly sessions: SessionRow[]
}

interface ReadOnlyDatabase {
  all(sql: string): unknown[]
  close(): void
}

// Expands the compact `v` JSON array into named columns (same shape parseRows expects).
function projectRow(row: unknown): ProjectedUsageRow {
  const source = isRecord(row) ? row : {}
  let values: unknown = null
  try {
    values = typeof source.v === "string" ? JSON.parse(source.v) : source.v
  } catch {
    values = null
  }
  const numeric = (index: number): number | null => {
    if (!Array.isArray(values)) return null
    const value = values[index]
    return typeof value === "number" && Number.isFinite(value) ? value : null
  }
  const text = (index: number): string | null => {
    if (!Array.isArray(values)) return null
    const value = values[index]
    return typeof value === "string" ? value : null
  }
  return {
    session_id: typeof source.session_id === "string" ? source.session_id : "",
    time_created: typeof source.time_created === "number" ? source.time_created : null,
    tokens_input: numeric(0),
    tokens_output: numeric(1),
    tokens_reasoning: numeric(2),
    tokens_cache_read: numeric(3),
    tokens_cache_write: numeric(4),
    cost: numeric(5),
    provider_id: text(6),
    model_id: text(7),
  }
}

export function opencodeDbPath(env: Record<string, string | undefined> = process.env): string {
  const custom = typeof env.OPENCODE_DB === "string" ? env.OPENCODE_DB.trim() : ""
  if (custom && custom !== ":memory:") return custom
  return join(homedir(), ".local", "share", "opencode", "opencode.db")
}

async function openReadOnly(path: string): Promise<ReadOnlyDatabase> {
  if (typeof Bun !== "undefined") {
    const { Database } = await import("bun:sqlite")
    const db = new Database(path, { readonly: true })
    return { all: (sql) => db.query(sql).all(), close: () => db.close() }
  }
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(path, { readOnly: true })
  return { all: (sql) => db.prepare(sql).all(), close: () => db.close() }
}

function sqliteChangeCounter(path: string): string {
  try {
    const fd = openSync(path, "r")
    try {
      const header = Buffer.alloc(28)
      const bytesRead = readSync(fd, header, 0, header.length, 0)
      return bytesRead >= 28 ? String(header.readUInt32BE(24)) : "-"
    } finally {
      closeSync(fd)
    }
  } catch {
    return "-"
  }
}

// Database file state (main file + WAL + change counter) used as the cache key; OpenCode writes to the WAL first.
function fileState(path: string): string {
  const parts = [path]
  for (const suffix of ["", "-wal"]) {
    try {
      const st = statSync(path + suffix)
      parts.push(`${st.size}:${st.mtimeMs}`)
    } catch {
      parts.push("-")
    }
  }
  parts.push(sqliteChangeCounter(path))
  return parts.join("|")
}

let cache: { key: string; data: UsageData } | undefined

/**
 * Reads the projected usage rows and the session list. Missing DB means no data.
 * Result is cached until the database files change, so repeated report views cost one read.
 */
export async function loadUsageData(path: string = opencodeDbPath()): Promise<UsageData> {
  if (!path || !existsSync(path)) return { rows: [], sessions: [] }
  const key = fileState(path)
  if (cache && cache.key === key) return cache.data
  const db = await openReadOnly(path)
  try {
    const rows = db.all(USAGE_SQL).map(projectRow)
    let sessions: SessionRow[] = []
    try {
      sessions = db
        .all(SESSIONS_SQL)
        .map((row): SessionRow | undefined => {
          if (!isRecord(row) || typeof row.id !== "string") return undefined
          return {
            id: row.id,
            title: typeof row.title === "string" ? row.title : null,
            parent_id: typeof row.parent_id === "string" ? row.parent_id : null,
          }
        })
        .filter((row): row is SessionRow => row !== undefined)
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
