# GUI Table Pagination and Sorting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add sortable column headers and 10-row pagination over full data sets to every table in the Desktop Tokens panel without changing `/tokens` text reports.

**Architecture:** Server report builders keep their existing `rows`/`lines` for compatibility and add `dataRows`, `totalRow`, per-cell raw `sort` values, and `defaultSort` to table payloads. A pure GUI helper handles sorting/pagination, and `init.ts` renders clickable headers and Prev/Next controls.

**Tech Stack:** TypeScript run directly by Node/OpenCode, no runtime dependencies; Node `node:test`; custom `ui.*` nodes in the GUI part.

**Spec:** `docs/superpowers/specs/2026-12-22-pagination-sorting-design.md`

## Global Constraints

- No runtime dependencies and no build step; keep plain TypeScript with existing patterns.
- Do not change `/tokens` text lines, `report.lines`, or legacy `table.rows` ordering/contents (top N + `other` + `TOTAL`).
- GUI tables use all data rows with `10` rows per page, sorting by raw values (first click descending, second click ascending), TOTAL pinned below the page rows.
- Contract remains `1.21`; do not use 1.22-only UI nodes/components.
- No comments added to source code; commits are Conventional Commits staged by explicit path.

## Review Focus

- Page out of range after refresh shrinks row count: clamp to the last valid page instead of showing an empty page.
- Equal raw sort values: preserve the original report order (stable tie-break).
- Missing raw sort value: fall back to the formatted cell string instead of throwing or sorting as `undefined`.
- Legacy table without `dataRows`: still render its existing rows and accent TOTAL row.
- Switching tabs resets page and sort; sorting resets page to 1.

---

### Task 1: Pure Sorting and Pagination Helpers

**Files:**
- Create: `src/gui/table.ts`
- Test: `test/table.test.mjs`

**Interfaces:**
- Consumes: none.
- Produces:
  - `type SortDir = "asc" | "desc"`
  - `interface SortState { column: number; dir: SortDir }`
  - `interface SortableRow { cells: readonly string[]; accent?: boolean; muted?: boolean; sort?: readonly (string | number)[] }`
  - `const PAGE_SIZE = 10`
  - `nextSort(current: SortState | null, column: number): SortState`
  - `sortRows<T extends SortableRow>(rows: readonly T[], sort: SortState | null): T[]`
  - `pageCount(total: number, pageSize?: number): number`
  - `clampPage(page: number, total: number, pageSize?: number): number`
  - `pageLabel(page: number, total: number, pageSize?: number): string`

- [ ] **Step 1: Write failing tests in `test/table.test.mjs`**

Cover:
- `nextSort(null, 2)` -> `{ column: 2, dir: "desc" }`; same column toggles to `"asc"` then `"desc"`; another column starts `"desc"`.
- `sortRows` orders `[2, 10, 9]` by raw numeric values as `[10, 9, 2]` descending and `[2, 9, 10]` ascending (proves formatted cells/strings are not used).
- String fallback when `sort` is missing compares cell text; stable ties preserve original order when `sort` values are equal; `null` sort returns a copy in original order.
- `PAGE_SIZE === 10`; `pageCount(0) === 1`, `pageCount(10) === 1`, `pageCount(11) === 2`.
- `clampPage(-2, 12) === 0`, `clampPage(5, 12) === 1`, `clampPage(3, 5) === 0`.
- `pageLabel(0, 12) === "Page 1 of 2 · 12 rows"`, `pageLabel(1, 1) === "Page 1 of 1 · 1 row"`.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test test/table.test.mjs`
Expected: FAIL because `src/gui/table.ts` does not exist.

- [ ] **Step 3: Implement `src/gui/table.ts`**

Implement the exported types/functions above. Compare numbers numerically, compare non-numbers deterministically as strings, fall back to `row.cells[column] ?? ""` when `row.sort?.[column]` is missing, and use the original index as the final comparison so ties are stable. `pageSize` defaults to `PAGE_SIZE`; `pageCount` never returns less than `1`; `clampPage` bounds to `0..pageCount-1`; `pageLabel` clamps first and uses `row`/`rows` singular/plural.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test test/table.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/gui/table.ts test/table.test.mjs
git commit -m "feat: add table sorting and pagination helpers"
```

---

### Task 2: Full Table Data and Raw Sort Keys in Reports/RPC

**Files:**
- Modify: `src/report.ts`
- Modify: `src/rpc.ts`
- Test: `test/usage.test.mjs`

**Interfaces:**
- Consumes: existing `TokenTotals`, `ReportRow`, `ReportTable`, report builders.
- Produces:
  - `ReportRow.sort?: (string | number)[]`
  - `ReportTable.dataRows?: ReportRow[]`
  - `ReportTable.totalRow?: ReportRow`
  - `ReportTable.defaultSort?: { column: number; dir: "asc" | "desc" }`
  - RPC table row schema gains optional `sort` array of strings/numbers; table schema gains optional `dataRows`, `totalRow`, `defaultSort`.

- [ ] **Step 1: Add failing report tests in `test/usage.test.mjs`**

Add tests asserting:
- A `days` report with 16 active days still has 16 legacy `rows` (14 + `other (2 days)` + TOTAL), while `table.dataRows` has all 16 day rows, every `dataRows[i].sort` has one raw value per column, newest row has `sort[0] === "2026-01-16"` and raw total/cost values, `table.totalRow.cells[0] === "TOTAL"`, and `table.defaultSort` equals `{ column: 0, dir: "desc" }`.
- A `models` report with 12 models has 12 `dataRows` with no `other` row, every row has raw numeric cost/share sort values at the cost column, `table.totalRow` is TOTAL, and `table.defaultSort` equals `{ column: 7, dir: "desc" }`.
- `weeks`, `months`, `sessions`, and `session` expose `dataRows` + `totalRow`; `sessions`, `session`, and `models` default-sort by cost descending (column `7`).
- `summary` and `all` expose `dataRows` with raw sort values for every row, no `totalRow`, and no `defaultSort`.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test test/usage.test.mjs`
Expected: FAIL because `report.table.dataRows` is undefined.

- [ ] **Step 3: Implement report payload extensions**

In `src/report.ts`:
- Extend `ReportRow` with optional `sort?: (string | number)[]`; extend `ReportTable` with optional `dataRows`, `totalRow`, `defaultSort`; keep legacy `rows` unchanged.
- Add `const COST_COLUMN = 7` and `numericSort(t: TokenTotals): (string | number)[]` returning `[t.total, t.input, t.output, t.reasoning, t.cacheRead + t.cacheWrite, t.requests, t.cost]`.
- Extend `tableReport` extra options with `dataRows`, `totalRow`, `defaultSort` and include them only when defined.
- For period reports: build `dataRows` from every grouped bucket as `{ cells: [key, ...numericCells(totals)], sort: [key, ...numericSort(totals)] }`; reuse the same TOTAL `ReportRow` as `totalRow`; set `defaultSort: { column: 0, dir: "desc" }`.
- For `session`, `sessions`, and `models`: `dataRows` contains every row, with sort values `[full label/title, ...numericSort(totals), cost]` (use full untruncated label/title for label sorting); set `totalRow` and `defaultSort: { column: COST_COLUMN, dir: "desc" }`.
- For `summary`: `dataRows` mirrors all 5 rows with sort `[label, ...numericSort(t)]`.
- For `all`: `dataRows` mirrors all 8 metric rows with sort `[label, rawValue]` matching each metric.
- Keep existing legacy `rows` arrays built exactly as before so current tests and `/tokens` lines remain unchanged.

In `src/rpc.ts`, add optional schema fields to the table row/table output: row `sort` (array of string or number), table `dataRows` (same row schema), `totalRow` (row schema), `defaultSort` (`column`: number, `dir`: enum `asc`/`desc`, required both, no additional properties).

- [ ] **Step 4: Run report tests and full suite**

Run: `node --test test/usage.test.mjs` and `npm test`
Expected: all pass, including pre-existing legacy row assertions.

- [ ] **Step 5: Commit**

```bash
git add src/report.ts src/rpc.ts test/usage.test.mjs
git commit -m "feat: expose full sortable table data in reports"
```

---

### Task 3: GUI Sorting, Pagination, and Documentation

**Files:**
- Modify: `src/gui/init.ts`
- Modify: `test/gui.test.mjs`
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 1 helpers (`SortState`, `nextSort`, `sortRows`, `pageCount`, `clampPage`, `pageLabel`), Task 2 report fields (`dataRows`, `totalRow`, `defaultSort`, row `sort`).
- Produces: rendered header buttons keyed `sort-<columnIndex>`, pagination buttons keyed `page-prev`/`page-next`, page label, pinned TOTAL row.

- [ ] **Step 1: Add failing GUI tests in `test/gui.test.mjs`**

Extend the existing `loadGui` test harness/report fixture as needed for a table with 12 `dataRows` (`row-01`..`row-12`), numeric raw sort values `12..1`, `totalRow` `{ cells: ["TOTAL", "78"], accent: true }`, and `defaultSort: { column: 1, dir: "desc" }`. Assert:
- Initial render on page 1 shows `row-01`..`row-10`, hides `row-11`/`row-12`, shows `Page 1 of 2 · 12 rows`, shows TOTAL, and disables Prev.
- Pressing `page-next` shows `row-11`/`row-12`, updates to `Page 2 of 2 · 12 rows`, keeps TOTAL visible, and disables Next.
- Pressing `sort-1` from default descending sort switches to ascending, resets to page 1, and puts `row-12` first; pressing `sort-1` again returns descending with `row-01` first.
- Switching tabs via the tabs `onChange` handler resets to page 1 and default sort.
- A table payload without `dataRows` (legacy shape) still renders its existing rows, including accent TOTAL, without crashing.
- After navigating to page 2, a refreshed report with only 3 data rows renders page 1 (`Page 1 of 1 · 3 rows`) with no empty page.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test test/gui.test.mjs`
Expected: FAIL because pagination/sort controls and full-row rendering are not implemented.

- [ ] **Step 3: Implement GUI table sorting and pagination**

In `src/gui/init.ts`:
- Import helpers from `./table.ts`. Extend GUI `ReportTableRow` with optional `sort?: (string | number)[]`, and `ReportTable` with optional `dataRows`, `totalRow`, `defaultSort`.
- Update `sanitizeTable` to sanitize `dataRows` (including finite string/number `sort` entries), `totalRow`, and `defaultSort` (valid column index and `asc`/`desc`). For legacy payloads without `dataRows`, derive data rows from `rows` excluding the accent TOTAL row and derive `totalRow` from the accent row.
- Add `sort: SortState | null` and `page: number` to `ReportState` (defaults `null`, `0`). Reset both on tab change and `openPanel`; include page/sort values in the `view.Memo` revision key so presses rebuild the tree.
- Refactor `renderTable(table, options)` to take effective sort state, page, and callbacks. Use `table.dataRows` (or sanitized legacy rows), compute `effectiveSort = state.sort ?? table.defaultSort ?? null`, sort with `sortRows`, clamp page with `clampPage`, and slice the current page with `PAGE_SIZE`.
- Render column headers as `ui.button` with `variant: "ghost"`, `size: "small"`, key `sort-<ci>`, text `title + " ↑"` / `title + " ↓"` when active, preserving first-column grow/truncation and numeric column widths. Pressing a header calls `nextSort(effectiveSort, ci)`, sets page to `0`, and fires the signal without an RPC reload.
- Render page rows, then a divider and `totalRow` at the bottom of the table (never sorted/paged), then a pagination row with `Prev` (`key: "page-prev"`, disabled on first page), `pageLabel(...)`, and `Next` (`key: "page-next"`, disabled on last page). Page buttons clamp and fire the signal.
- In `renderPanel`, pass handlers that update `state.sort`/`state.page` and call `changed.Fire()`. On report load/refresh preserve current sort/page where valid; rendering clamps out-of-range pages.

Update `README.md` feature/panel/limitations text to mention sortable headers, 10-row pagination over all rows, pinned TOTAL, and that `/tokens` text output still uses the existing summarized top-N + `other` behavior. Update the test badge count to the actual `npm test` total.

- [ ] **Step 4: Run GUI tests, full suite, and typecheck**

Run: `node --test test/gui.test.mjs`, `npm test`, and `npm run typecheck`
Expected: all tests pass and both TypeScript configs typecheck (install dev dependencies if needed).

- [ ] **Step 5: Commit**

```bash
git add src/gui/init.ts test/gui.test.mjs README.md
git commit -m "feat: add sorting and pagination to GUI tables"
```
