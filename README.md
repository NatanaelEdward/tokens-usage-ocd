# Tokens Usage OCD

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#why-lightweight-by-design)
[![tests](https://img.shields.io/badge/tests-59%20passing-brightgreen.svg)](#development)
[![OpenCode](https://img.shields.io/badge/OpenCode-2.6.x-7aa2f7.svg)](#install)

**A lightweight [OpenCode](https://opencode.ai) plugin that shows what you actually spend — real token usage and accurate OpenCode Go cost, per session, day, week and month.**

No accounts. No telemetry. No runtime npm dependencies. No daemon, no local ports, no polling. Just a small local plugin with a Desktop panel and `/tokens` slash command.

> "Real" means every request — input, output, reasoning, cache read/write, and compaction requests — **not** the context-window snapshot. Cost is priced per request from OpenCode Go's official public price catalog, including peak-hour multipliers and context-size tiers.

![Session tab](docs/panel-session.png)

*The **Session** tab — rendered from the plugin's real report output for the "Anne Frank 3D animation pipeline" session: KPI cards, the open tab's session (+ subagents), one row per model, and the TOTAL.*

## Why lightweight by design

- **0 runtime dependencies** — plain TypeScript run directly by OpenCode (type stripping, no build step); dev-only typechecker packages are not loaded at runtime.
- **~82 KB total** — ~75 KB of TypeScript source and config (12 small files) plus a 7 KB bundled price snapshot.
- **Read-only** — one SQLite query against `opencode.db` per report; nothing in OpenCode is modified, no background service, no HTTP port. SQLite extracts only the fields needed (model, tokens, cost, timestamp) in one pass, and the result is cached in memory until the database files change (~30 ms repeat views on a 16k-step DB).
- **No polling** — the panel fetches only when you open it, switch tabs, press **Refresh**, or a turn finishes.
- **0 tokens to view** — `/tokens` opens the Desktop panel at the requested tab; it never posts a message or starts a model turn.
- **1 public request a day** — `GET https://opencode.ai/inference/go/v1/models` to refresh prices (no key, no user data); falls back to cache and then the bundled snapshot when offline.
- **One folder** — typed server plugin (`src/index.ts` + `src/` modules) + Desktop panel (`src/gui/init.ts`).

## Features

- **Real usage, not context:** sums the `tokens` recorded on every assistant request and every compaction request in OpenCode's local database (`opencode.db`, opened read-only). Context-window snapshots are ignored.
- **Views:** summary (today, this week, this month, this session, all time); per-day (14 newest active days + `other` + TOTAL), per-week (12, Monday start) and per-month (12) with the same `other` + TOTAL tail; **current session** with per-model breakdown, cost Share % and TOTAL; **all sessions** (top 15 by cost + `other` + TOTAL; subagents rolled into their parent without double counting); and **models** by cost (top 10 + `other` + TOTAL, cost Share %). A model id offered by both `opencode` and `opencode-go` is tagged `(zen)` / `(go)` so rows stay distinct. Text reports keep these summarized tails; Desktop panel tables show every row with sortable headers and pagination instead of `other` rows.
- **Accurate OpenCode Go pricing:** per-request cost from the official public Go catalog — per-1M rates, reasoning billed as output, cache read/write rates, context-size tier overrides, and time-of-day multipliers (e.g. DeepSeek V4.1 Flash ×2 on Mon–Fri, UTC 01:00–04:00 and 06:00–10:00). Non-Go providers keep OpenCode's recorded cost; free models are `$0.00`; tiny non-zero costs show `<$0.01`.
- **No token cost to view:** `/tokens` is a Desktop GUI slash command: it opens the panel at the requested tab and never puts anything in the session inbox or model context.
- **Desktop panel:** a "Tokens" session panel with tabs **Summary · All time · Session · All sessions · Days · Weeks · Months · Models** — KPI cards on top (today/week/month/session, or totals with cached/steps hints), clickable column headers for sorting, 10-row pagination over all rows with `Prev`/`Next` and `Page X of Y`, a pinned highlighted TOTAL row, wrapped footnotes, a Refresh button, and auto-refresh when a turn finishes.
- **Peak-hour notice:** a compact bar at the bottom of every panel tab shows the Go on-peak windows (currently Mon–Fri 01:00–04:00, 06:00–10:00 UTC, DeepSeek Go ×2) and that all other times are off-peak, plus whether it is on-peak or off-peak right now. It is derived from the Go price catalog and evaluated in UTC, so the same hours and state apply in every country and timezone.
- **No telemetry, no third-party dependencies.**

## Screenshots

*Rendered from the plugin's actual report output — real data from the "Anne Frank 3D animation pipeline" session.*

**Session tab** — KPI cards, one row per model, highlighted TOTAL:

![Session tab](docs/panel-session.png)

| Summary — today / week / month / session / all time |
| --- |
| ![Summary tab](docs/panel-summary.png) |

The **All time**, **All sessions**, **Days**, **Weeks**, **Months** and **Models** tabs use the same layout: KPI cards + table, with a highlighted TOTAL row where it applies.

## Install

### From GitHub

```sh
opencode plugin add 'github:NatanaelEdward/tokens-usage-ocd#main'
```

OpenCode installs the package, adds it to `~/.config/opencode/opencode.json`, and loads its server plugin and Desktop GUI. The `#main` branch follows new commits on startup and every 24 hours; a bare `github:NatanaelEdward/tokens-usage-ocd` (or a tag/commit) stays pinned to the installed revision. Remove any old local clone from `~/.config/opencode/plugins/usage-tracker` first so the plugin is not loaded twice.

The Desktop asks you to approve the GUI part once (capability `server-rpc` — used only to fetch this plugin's own report); approve it in **Settings → Extensions → Plugins** if no prompt appears. Approval is tied to a hash of the GUI files, so editing them asks again.

### From a local folder

The plugin is also a local plugin folder discovered automatically by OpenCode.

```powershell
git clone https://github.com/NatanaelEdward/tokens-usage-ocd "$env:USERPROFILE\.config\opencode\plugins\usage-tracker"
```

(macOS / Linux: `git clone https://github.com/NatanaelEdward/tokens-usage-ocd ~/.config/opencode/plugins/usage-tracker`)

Or copy this folder to `~/.config/opencode/plugins/usage-tracker`.

Requirements: OpenCode 2.6.x. Node.js 22.18+ only for running the tests.

## Usage

### `/tokens` slash command

Type `/tokens` in any session — it opens the **Tokens** side panel at the matching tab, without sending a chat message or starting a model turn:

| Command | Opens |
| --- | --- |
| `/tokens` | Summary tab: Today · This week · This month · This session · All time |
| `/tokens all` | All time tab: all-time metric breakdown |
| `/tokens session` | Session tab: this session (+ its subagents), per model, Share % and TOTAL |
| `/tokens sessions` | All sessions tab: all root sessions by cost, sortable and paginated (subagents rolled in) |
| `/tokens models` | Models tab: all models by cost across sessions, sortable and paginated, Share % |
| `/tokens day` | Days tab: all active days, sortable and paginated |
| `/tokens week` | Weeks tab: all active weeks (weeks start Monday, local time), sortable and paginated |
| `/tokens month` | Months tab: all active months, sortable and paginated |
| `/tokens help` | A command summary toast |

### Desktop panel

Open it from the command palette → **Tokens: Open usage panel**, or type `/tokens` (for example `/tokens session`) in a session. Tabs:

- **Summary** — today, this week, this month, this session, all time.
- **All time** — all-time metric breakdown with totals and cached/steps hints.
- **Session** — the currently open tab's session only (plus its subagents), with one row per model, its cost **Share %** and a **TOTAL** row.
- **All sessions** — all root sessions, sorted by cost by default, with a **TOTAL** row; subagent sessions are rolled into their parent.
- **Days / Weeks / Months** — all active days / weeks / months, newest first by default, with a **TOTAL** row.
- **Models** — all models by cost by default, with cost Share % and a **TOTAL** row.

Click a column header to sort descending; click it again for ascending. Every table shows 10 rows per page with **Prev**, **Next**, and `Page X of Y · N rows`; sorting or switching tabs returns to page 1. The TOTAL row stays pinned below the page rows.

The panel re-fetches on open, tab change, **Refresh**, and when a turn finishes (`session.idle`). It does not tick live mid-stream; a request appears once OpenCode has saved it.

### Column meanings

`Total | Input | Output | Think | Cache | Steps | Cost` — plus `Share` on Session, All sessions and Models.

- **Input** — uncached prompt tokens. **Output** — visible output (excluding reasoning). **Think** — reasoning tokens.
- **Cache** — cache read + cache write. **Total** = input + output + think + cache read + cache write.
- **Steps** — recorded requests: assistant model steps plus compaction steps (not user turns).
- **Cost** — see Pricing.
- **Share** — this row's cost as a share of the table's total cost (`<1%` when non-zero but under 1%).

## Pricing

For models routed through `opencode-go`, cost is computed per request from the public Go catalog (`https://opencode.ai/inference/go/v1/models`):

```
promptSize = input + cacheRead + cacheWrite
cost = ( input*inPrice + (output + reasoning)*outPrice + cacheRead*cacheReadPrice + cacheWrite*cacheWritePrice )
       * multiplier / 1_000_000
```

- **Prices** are USD per 1M tokens from `cost.text` of the model entry.
- **Context tiers:** `overrides` apply when `promptSize` is greater than the listed threshold (for example GPT-6 Luna switches rates above 272,000 tokens).
- **Peak multipliers:** `cost.multipliers` with `utc_days` / `utc_hours` conditions (UTC). DeepSeek models are ×2 on Mon–Fri, 01:00–04:00 and 06:00–10:00 UTC. Unknown condition types never apply.
- **Cache write** can be a number or a retention map (`{"30m": x, "12h": y}`); the cheapest entry is used.
- **Other providers** keep OpenCode's recorded `cost`. Free models cost `$0.00`.
- **Price freshness:** cached for 24 hours at `~/.cache/opencode/usage-tracker/go-prices.json`; on network failure the stale cache is used, then the bundled `go-prices.json` snapshot (last refreshed 2026-12-20).

OpenCode records `cost: 0` locally for Go models, which is why local tooling usually shows `$0.00`. This plugin prices those tokens itself. Expect small differences from the Console: Console is the authoritative meter, can include usage from other clients/devices on the same Go account, and may round differently.

## Privacy and safety

- Reads `opencode.db` **read-only** (via `bun:sqlite`; `node:sqlite` in Node tests). SQLite extracts only session id, timestamp, model ids, token counts and cost — message content never leaves the database for reports.
- Session hooks read message parts only to drop legacy report messages left by plugin versions up to 1.0.4; current versions post nothing to sessions.
- The only outbound request is `GET https://opencode.ai/inference/go/v1/models` (public price list, no credentials).
- The GUI part declares only `server-rpc` and calls only this plugin's own RPC (`usage-tracker.report`); it has no network, filesystem, or shell access.
- No runtime dependencies in `package.json`, no install scripts, no telemetry. Dev dependencies are only for `npm run typecheck` and never loaded by the plugin.
- Files written: `~/.cache/opencode/usage-tracker/go-prices.json` (price cache). `/tokens` and the GUI panel write nothing to your sessions.

## Project layout

```
src/index.ts              OpenCode server plugin: RPC registration, legacy report cleanup hooks
src/rpc.ts                Typed usage-tracker report RPC contract
src/usage.ts              Pure aggregation: usage rows to totals, sessions, models and views
src/pricing.ts            Go price catalog loader, price math and peak-hour notice
src/report.ts             Report builders, table/card formatting and /tokens view aliases
src/legacy.ts             Legacy report markers and model-request cleanup
src/format.ts             Compact token count and cost formatting
src/guards.ts             Runtime type guards for untrusted data
src/db.ts                 Read-only opencode.db reader (usage rows + session list)
src/types/bun.d.ts        Minimal Bun sqlite type declarations
src/data/go-prices.json   Bundled snapshot of the Go price catalog
src/gui/plugin.toml       Desktop GUI manifest (contract 1.21, capability server-rpc)
src/gui/init.ts           Desktop "Tokens" panel and /tokens slash command
src/gui/table.ts          Pure table sorting and pagination helpers for the GUI
src/gui/tsconfig.json     GUI typecheck config
tsconfig.json             Server/shared typecheck config
docs/                     Screenshots used in this README
test/                     node:test suites (usage, db, pricing, gui)
```

## Development

```powershell
npm test        # node --test (59 tests)
npm install     # dev dependencies for typechecking only
npm run typecheck
```

Tests use fixture databases built with `node:sqlite` and run on Node 22.18+ (TypeScript type stripping is built in). The server plugin runs inside OpenCode's Bun runtime and uses `bun:sqlite` when available; the Desktop GUI is loaded from TypeScript directly by OpenCode Desktop. There is no build step.

## Limitations

- Only sees usage recorded in this machine's OpenCode database; other OpenCode installations, devices, or harnesses using the same Go account do not appear. Use the OpenCode Console as the billing source of truth.
- Go prices can change; the bundled snapshot is from 2026-12-20 and the runtime refreshes from the public catalog daily.
- Weeks start Monday in local time. Period boundaries use the local timezone; Go peak multipliers use UTC as specified by the catalog.
- `/tokens` text reports never silently drop history: Models shows the top 10 by cost + an `other (N models)` row, All sessions the top 15 by cost + `other (N sessions)`, and Days/Weeks/Months their newest 14/12/12 buckets + `other (N days/weeks/months)`; each ends with a TOTAL row. The Desktop panel instead exposes every row through sortable, 10-row pages.
- Models and All sessions default to cost first, then total tokens (free models naturally fall below paid ones); column headers can re-sort any table.
- GUI plugin API is experimental (contract 1.21) and tied to desktop releases; this was tested on OpenCode Desktop 2.6.6.

## Uninstall

1. Delete `~/.config/opencode/plugins/usage-tracker` (or your clone).
2. Optionally delete `~/.cache/opencode/usage-tracker`.
3. Restart OpenCode Desktop. Legacy report messages from older plugin versions stay as ordinary text once the hooks are gone.

## License

MIT
