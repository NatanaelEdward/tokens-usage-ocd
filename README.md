# Tokens Usage OCD

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#why-lightweight-by-design)
[![tests](https://img.shields.io/badge/tests-40%20passing-brightgreen.svg)](#development)
[![OpenCode](https://img.shields.io/badge/OpenCode-2.6.x-7aa2f7.svg)](#install)

**A lightweight [OpenCode](https://opencode.ai) plugin that shows what you actually spend — real token usage and accurate OpenCode Go cost, per session, day, week and month.**

No accounts. No telemetry. No npm dependencies. No daemon, no local ports, no polling. Just a small local plugin with a Desktop panel and `/tokens` chat commands.

> "Real" means every request — input, output, reasoning, cache read/write, and compaction requests — **not** the context-window snapshot. Cost is priced per request from OpenCode Go's official public price catalog, including peak-hour multipliers and context-size tiers.

![Session tab](docs/panel-session.png)

*The **Session** tab — rendered from the plugin's real report output for the "Anne Frank 3D animation pipeline" session: KPI cards, the open tab's session (+ subagents), one row per model, and the TOTAL.*

## Why lightweight by design

- **0 dependencies** — no npm packages; plain JavaScript.
- **~59 KB total** — ~52 KB of code (7 small files, no build step) plus a 7 KB bundled price snapshot.
- **Read-only** — one SQLite query against `opencode.db` per report; nothing in OpenCode is modified, no background service, no HTTP port. SQLite extracts only the fields needed (model, tokens, cost, timestamp) in one pass, and the result is cached in memory until the database files change (~30 ms repeat views on a 16k-step DB).
- **No polling** — the panel fetches only when you open it, switch tabs, press **Refresh**, or a turn finishes.
- **0 tokens to view** — `/tokens` reports never start a model turn and are stripped from every future model request.
- **1 public request a day** — `GET https://opencode.ai/inference/go/v1/models` to refresh prices (no key, no user data); falls back to cache and then the bundled snapshot when offline.
- **One folder** — server plugin (`server.js`, `usage.js`, `db.js`, `pricing.js`) + Desktop panel (`gui/`).

## Features

- **Real usage, not context:** sums the `tokens` recorded on every assistant request and every compaction request in OpenCode's local database (`opencode.db`, opened read-only). Context-window snapshots are ignored.
- **Views:** summary (today, this week, this month, this session, all time); per-day (14 newest active days + `other` + TOTAL), per-week (12, Monday start) and per-month (12) with the same `other` + TOTAL tail; **current session** with per-model breakdown, cost Share % and TOTAL; **all sessions** (top 15 by cost + `other` + TOTAL; subagents rolled into their parent without double counting); and **models** by cost (top 10 + `other` + TOTAL, cost Share %). A model id offered by both `opencode` and `opencode-go` is tagged `(zen)` / `(go)` so rows stay distinct.
- **Accurate OpenCode Go pricing:** per-request cost from the official public Go catalog — per-1M rates, reasoning billed as output, cache read/write rates, context-size tier overrides, and time-of-day multipliers (e.g. DeepSeek V4.1 Flash ×2 on Mon–Fri, UTC 01:00–04:00 and 06:00–10:00). Non-Go providers keep OpenCode's recorded cost; free models are `$0.00`; tiny non-zero costs show `<$0.01`.
- **No token cost to view:** `/tokens` reports are admitted with `resume: false` (no model turn), and hooks strip the report messages from every future model request (normal turns, compaction, generation, titles).
- **Desktop panel:** a "Tokens" session panel with tabs **Summary · Session · All sessions · Days · Weeks · Months · Models** — KPI cards on top (today/week/month/session, or totals with cached/steps hints), cost-sorted rows with cost Share %, a highlighted TOTAL row, wrapped footnotes, a Refresh button, and auto-refresh when a turn finishes.
- **No telemetry, no third-party dependencies.**

## Screenshots

*Rendered from the plugin's actual report output — real data from the "Anne Frank 3D animation pipeline" session.*

**Session tab** — KPI cards, one row per model, highlighted TOTAL:

![Session tab](docs/panel-session.png)

| Summary — today / week / month / session / all time | Chat — `/tokens session` |
| --- | --- |
| ![Summary tab](docs/panel-summary.png) | ![Chat report](docs/chat-tokens.png) |

The **All sessions**, **Days**, **Weeks**, **Months** and **Models** tabs use the same layout: KPI cards + table, with a highlighted TOTAL row where it applies.

### Chat commands

Type `/tokens` or `/tokens session` in a session — the report is posted in the chat as a message, with no model turn:

## Install

The plugin is a local plugin folder discovered automatically by OpenCode.

```powershell
git clone https://github.com/NatanaelEdward/tokens-usage-ocd "$env:USERPROFILE\.config\opencode\plugins\usage-tracker"
```

(macOS / Linux: `git clone https://github.com/NatanaelEdward/tokens-usage-ocd ~/.config/opencode/plugins/usage-tracker`)

Or copy this folder to `~/.config/opencode/plugins/usage-tracker`. Restart OpenCode Desktop. The Desktop asks you to approve the GUI part once (capability `server-rpc` — used only to fetch this plugin's own report); approve it in **Settings → Extensions → Plugins** if no prompt appears. Approval is tied to a hash of the GUI files, so editing them asks again.

Requirements: OpenCode 2.6.x. Node.js 22.6+ only for running the tests.

## Usage

### Chat commands

Type in any session:

| Command | Shows |
| --- | --- |
| `/tokens` | Today · This week · This month · This session · All time |
| `/tokens session` | This session (+ its subagents), per model, Share % and TOTAL |
| `/tokens sessions` | Top 15 sessions by cost (+ `other` + TOTAL; subagents rolled in) |
| `/tokens models` | Models by cost across all sessions (top 10 + `other` + TOTAL, Share %) |
| `/tokens day` | 14 newest active days (+ `other` + TOTAL) |
| `/tokens week` | 12 newest active weeks (weeks start Monday, local time) + `other` + TOTAL |
| `/tokens month` | 12 newest active months + `other` + TOTAL |
| `/tokens all` | All-time totals |
| `/tokens help` | Command summary |

Each report is posted in the chat as a message without starting a model turn, and never reaches the model later.

### Desktop panel

Open it from the command palette → **Tokens: Open usage panel**, or type `/tokens-panel` in a session. Tabs:

- **Summary** — today, this week, this month, this session, all time.
- **Session** — the currently open tab's session only (plus its subagents), with one row per model, its cost **Share %** and a **TOTAL** row.
- **All sessions** — top 15 root sessions by cost, then one `other (N sessions)` row and a **TOTAL** row; subagent sessions are rolled into their parent.
- **Days / Weeks / Months** — newest 14 days / 12 weeks / 12 months, then an `other (N …)` row for older buckets and a **TOTAL** row.
- **Models** — top 10 models by cost, one `other (N models)` row, and a **TOTAL** row, with cost Share %.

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
- Session hooks read message parts only to drop this plugin's own report messages and to skip title generation for report-only chats.
- The only outbound request is `GET https://opencode.ai/inference/go/v1/models` (public price list, no credentials).
- The GUI part declares only `server-rpc` and calls only this plugin's own RPC (`usage-tracker.report`); it has no network, filesystem, or shell access.
- No dependencies in `package.json`, no install scripts, no telemetry.
- Files written: `~/.cache/opencode/usage-tracker/go-prices.json` (price cache). Reports are posted into your session inbox when you run `/tokens`; the GUI panel writes nothing.

## Project layout

```
server.js        OpenCode server plugin: /tokens command, RPC, report-stripping hooks
usage.js         Pure aggregation, OpenCode Go price math, report formatting
db.js            Read-only opencode.db reader (usage rows + session list)
pricing.js       Go price catalog loader (network + cache + bundled fallback)
go-prices.json   Bundled snapshot of the Go price catalog
gui/plugin.toml  Desktop GUI manifest (contract 1.21, capability server-rpc)
gui/init.js      Desktop "Tokens" panel and /tokens-panel command
docs/            Screenshots used in this README
test/            node:test suites (usage, db, pricing)
```

## Development

```powershell
npm test        # node --test (40 tests)
```

Tests use fixture databases built with `node:sqlite` and run on Node 22.6+. The server plugin itself runs inside OpenCode's Bun runtime and uses `bun:sqlite` when available.

## Limitations

- Only sees usage recorded in this machine's OpenCode database; other OpenCode installations, devices, or harnesses using the same Go account do not appear. Use the OpenCode Console as the billing source of truth.
- Go prices can change; the bundled snapshot is from 2026-12-20 and the runtime refreshes from the public catalog daily.
- Weeks start Monday in local time. Period boundaries use the local timezone; Go peak multipliers use UTC as specified by the catalog.
- Long histories never silently disappear: Models shows the top 10 by cost + an `other (N models)` row, All sessions the top 15 by cost + `other (N sessions)`, and Days/Weeks/Months their newest 14/12/12 buckets + `other (N days/weeks/months)`; each ends with a TOTAL row.
- Models and All sessions sort by cost first, then total tokens (free models naturally fall below paid ones).
- GUI plugin API is experimental (contract 1.21) and tied to desktop releases; this was tested on OpenCode Desktop 2.6.4/2.6.5.

## Uninstall

1. Delete `~/.config/opencode/plugins/usage-tracker` (or your clone).
2. Optionally delete `~/.cache/opencode/usage-tracker`.
3. Restart OpenCode Desktop. Report messages already in old chats stay as ordinary text; the strip hooks are gone.

## License

MIT
