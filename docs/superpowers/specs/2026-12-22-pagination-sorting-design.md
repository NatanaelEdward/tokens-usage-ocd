# Pagination and sorting for GUI tables

## Intent

Let the Desktop Tokens panel sort every table by clicking column headers and browse all rows through pagination instead of truncating them into `other` rows. `/tokens` text reports remain unchanged.

## Goals

- Full row sets reach the GUI for Days, Weeks, Months, All sessions, Models, Session, Summary, and All time.
- Clickable headers sort by raw values (not formatted strings); first click descending, second ascending, with an active indicator.
- Pagination replaces `other (N ...)` rows in the GUI, keeping the TOTAL row pinned at the bottom.
- Controls show `Prev`, `Next`, and `Page X of Y · N rows`, with 10 rows per page by default.
- Sorting or switching tabs resets to page 1.

## Non-goals

- Changing `/tokens` text output, truncation limits, or `other` rows in `report.lines` / existing report shape consumed by tests.
- Server-side RPC paging; the existing cached data load stays as-is.

## Design

- Extend the report table payload sent to the GUI with all data rows, per-cell raw sort values, and a separate pinned total row. Existing `rows` and `lines` remain intact for compatibility.
- The GUI sanitizes the extended table, separates total from sortable rows, sorts locally on raw values with stable tie-breaking, and slices the current page.
- Column headers become pressable controls with sort direction indicators. Pagination and page-size state live in per-session panel state and reset on view or sort change.
- Numeric/date columns use numeric sort keys; label columns sort lexicographically.
- Session table shows all models when they exceed one page; Summary and All time are sortable too.

## Approaches considered

- Client-side sorting and pagination over full rows (chosen): instant interaction, no extra RPC round trips, fits the in-memory cached data.
- Server-side RPC paging/sorting: smaller payloads but more RPC state and latency for every click; unnecessary at current data volumes.
- Paginating only the existing truncated rows: rejected because it would not expose older sessions, days, weeks, months, or models hidden behind `other`.
