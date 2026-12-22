export type SortDir = "asc" | "desc"

export interface SortState {
  readonly column: number
  readonly dir: SortDir
}

export interface SortableRow {
  readonly cells: readonly string[]
  readonly accent?: boolean
  readonly muted?: boolean
  readonly sort?: readonly (string | number)[]
}

export const PAGE_SIZE = 10

export function nextSort(current: SortState | null, column: number): SortState {
  if (current && current.column === column) {
    return { column, dir: current.dir === "desc" ? "asc" : "desc" }
  }
  return { column, dir: "desc" }
}

function compareValues(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b
  const left = String(a)
  const right = String(b)
  return left < right ? -1 : left > right ? 1 : 0
}

export function sortRows<T extends SortableRow>(rows: readonly T[], sort: SortState | null): T[] {
  const indexed = rows.map((row, index) => ({ row, index }))
  if (!sort) return indexed.map((entry) => entry.row)
  const direction = sort.dir === "asc" ? 1 : -1
  indexed.sort((a, b) => {
    const av = a.row.sort?.[sort.column] ?? a.row.cells[sort.column] ?? ""
    const bv = b.row.sort?.[sort.column] ?? b.row.cells[sort.column] ?? ""
    return compareValues(av, bv) * direction || a.index - b.index
  })
  return indexed.map((entry) => entry.row)
}

export function pageCount(total: number, pageSize = PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

export function clampPage(page: number, total: number, pageSize = PAGE_SIZE): number {
  const last = pageCount(total, pageSize) - 1
  return Math.min(Math.max(0, Math.floor(page)), last)
}

export function pageLabel(page: number, total: number, pageSize = PAGE_SIZE): string {
  const current = clampPage(page, total, pageSize)
  const noun = total === 1 ? "row" : "rows"
  return `Page ${current + 1} of ${pageCount(total, pageSize)} · ${total} ${noun}`
}
