import test from "node:test"
import assert from "node:assert/strict"
import { PAGE_SIZE, clampPage, nextSort, pageCount, pageLabel, sortRows } from "../src/gui/table.ts"

function row(label, value) {
  return { cells: [label, String(value)], accent: false, muted: false, sort: [label, value] }
}

test("nextSort starts descending, toggles, and switches columns descending", () => {
  assert.deepEqual(nextSort(null, 2), { column: 2, dir: "desc" })
  assert.deepEqual(nextSort({ column: 2, dir: "desc" }, 2), { column: 2, dir: "asc" })
  assert.deepEqual(nextSort({ column: 2, dir: "asc" }, 2), { column: 2, dir: "desc" })
  assert.deepEqual(nextSort({ column: 2, dir: "desc" }, 1), { column: 1, dir: "desc" })
})

test("sortRows sorts numeric raw values numerically, not by formatted cells", () => {
  const rows = [row("two", 2), row("ten", 10), row("nine", 9)]
  assert.deepEqual(
    sortRows(rows, { column: 1, dir: "desc" }).map((r) => r.cells[0]),
    ["ten", "nine", "two"],
  )
  assert.deepEqual(
    sortRows(rows, { column: 1, dir: "asc" }).map((r) => r.cells[0]),
    ["two", "nine", "ten"],
  )
})

test("sortRows falls back to cell strings when raw sort values are missing", () => {
  const rows = [
    { cells: ["Alpha", "b"] },
    { cells: ["Beta", "c"] },
    { cells: ["Gamma", "a"] },
  ]
  assert.deepEqual(
    sortRows(rows, { column: 1, dir: "desc" }).map((r) => r.cells[0]),
    ["Beta", "Alpha", "Gamma"],
  )
  assert.deepEqual(
    sortRows(rows, { column: 0, dir: "asc" }).map((r) => r.cells[0]),
    ["Alpha", "Beta", "Gamma"],
  )
})

test("sortRows is stable for equal raw values", () => {
  const rows = [
    { cells: ["first", "1"], sort: ["first", 5] },
    { cells: ["second", "1"], sort: ["second", 5] },
    { cells: ["third", "1"], sort: ["third", 5] },
  ]
  assert.deepEqual(
    sortRows(rows, { column: 1, dir: "desc" }).map((r) => r.cells[0]),
    ["first", "second", "third"],
  )
})

test("sortRows with no sort state returns a copy in original order", () => {
  const rows = [row("b", 1), row("a", 2)]
  const result = sortRows(rows, null)
  assert.deepEqual(result.map((r) => r.cells[0]), ["b", "a"])
  assert.notEqual(result, rows)
})

test("pagination helpers count pages and clamp out-of-range pages", () => {
  assert.equal(PAGE_SIZE, 10)
  assert.equal(pageCount(0), 1)
  assert.equal(pageCount(10), 1)
  assert.equal(pageCount(11), 2)
  assert.equal(clampPage(-2, 12), 0)
  assert.equal(clampPage(5, 12), 1)
  assert.equal(clampPage(3, 5), 0)
})

test("pageLabel shows page, total pages, and row count", () => {
  assert.equal(pageLabel(0, 12), "Page 1 of 2 · 12 rows")
  assert.equal(pageLabel(1, 12), "Page 2 of 2 · 12 rows")
  assert.equal(pageLabel(1, 1), "Page 1 of 1 · 1 row")
  assert.equal(pageLabel(9, 3), "Page 1 of 1 · 3 rows")
})
