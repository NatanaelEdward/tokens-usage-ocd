# Tokens Usage OCD

A personal [OpenCode](https://opencode.ai) plugin that shows your **real** token usage — every request, not the context-window snapshot — with per-session, daily, weekly and monthly views, accurate **OpenCode Go** pricing (peak-hour multipliers and context tiers included), a small **Desktop panel**, and `/tokens` chat commands.

Works on OpenCode Desktop 2.6.x (tested on 2.6.4 / 2.6.5, Windows). Server side runs on OpenCode's Bun runtime; tests run on Node.

## Features

- **Real usage, not context:** sums the `tokens` recorded on every assistant request and every compaction request in OpenCode's local database (`opencode.db`, opened read-only). Context-window snapshots are ignored.
- **Views:** summary (today, this week, this month, this session, all time), per-day (last 14 active days), per-week (last 12, Monday start), per-month (last 12), **current session with per-model breakdown + TOTAL**, **all sessions** (top 15, subagents rolled into their parent without double counting), and **all sessions by model + TOTAL**.
- **Accurate OpenCode Go pricing:** per-request cost from the official public Go catalog — per-1M rates, reasoning billed as output, cache read/write rates, context-size tier overrides, and time-of-day multipliers (e.g. DeepSeek V4.1 Flash ×2 on Mon–Fri, UTC 01:00–04:00 and 06:00–10:00). Non-Go providers keep OpenCode's recorded cost; free models are `$0.00`; tiny non-zero costs show `<$0.01`.
- **No token cost to view:** `/tokens` reports are admitted with `resume: false` (no model turn), and hooks strip the report messages from every future model request (normal turns, compaction, generation, titles).
- **Desktop panel:** a "Tokens" session panel with tabs **Summary · Session · All sessions · Days · Weeks · Months · Models**, a Refresh button, and auto-refresh when a turn finishes.
- **No telemetry, no third-party dependencies.** The only network request is a daily public `GET https://opencode.ai/inference/go/v1/models` to refresh Go prices (no key, no user data). It falls back to a cached copy or the bundled snapshot when offline.

## Install

The plugin is a local plugin folder discovered automatically by OpenCode.

```powershell
git clone https://github.com/NatanaelEdward/tokens-usage-ocd "$env:USERPROFILE\.config\opencode\plugins\usage-tracker"
```

(Or copy this folder to `~/.config/opencode/plugins/usage-tracker`.) Restart OpenCode Desktop. The Desktop asks you to approve the GUI part once (capability `server-rpc` — used only to fetch this plugin's own report); approve it in **Settings → Extensions → Plugins** if no prompt appears. Approval is tied to a hash of the GUI files, so editing them asks again.

Requirements: OpenCode 2.6.x. Node.js 22.6+ only for running the tests.

## Usage

### Chat commands

Type in any session:

| Command | Shows |
| --- | --- |
| `/tokens` | Today · This week · This month · This session · All time |
| `/tokens session` | This session (+ its subagents), per model and TOTAL |
| `/tokens sessions` | Top 15 sessions by tokens (+ subagents rolled in) |
| `/tokens models` | All sessions, per model and TOTAL |
| `/tokens day` | Last 14 active days |
| `/tokens week` | Last 12 active weeks (weeks start Monday, local time) |
| `/tokens month` | Last 12 active months |
| `/tokens all` | All-time totals |
| `/tokens help` | Command summary |

Each report is posted in the chat as a message without starting a model turn, and never reaches the model later.

### Desktop panel

Open it from the command palette → **Tokens: Open usage panel**, or type `/tokens-panel` in a session. Tabs:

- **Summary** — today, this week, this month, this session, all time.
- **Session** — the currently open tab's session only (plus its subagents), with one row per model and a **TOTAL** row.
- **All sessions** — every root session, biggest first; subagent sessions are rolled into their parent.
- **Days / Weeks / Months** — per-period rows.
- **Models** — all sessions and all time, per model and **TOTAL**.

The panel re-fetches on open, tab change, **Refresh**, and when a turn finishes (`session.idle`). It does not tick live mid-stream; a request appears once OpenCode has saved it.

### Column meanings

`Total | Input | Output | Think | Cache | Reqs | Cost`

- **Input** — uncached prompt tokens. **Output** — visible output (excluding reasoning). **Think** — reasoning tokens.
- **Cache** — cache read + cache write. **Total** = input + output + think + cache read + cache write.
- **Reqs** — number of recorded steps (assistant requests plus compactions).
- **Cost** — see Pricing.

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

- Reads `opencode.db` **read-only** (via `bun:sqlite`; `node:sqlite` in Node tests). Queries only session id, timestamps, role/type, model ids, token counts, cost and error type. Message text is never read for reports.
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
test/            node:test suites (usage, db, pricing)
```

## Development

```powershell
npm test        # node --test (35 tests)
```

Tests use fixture databases built with `node:sqlite` and run on Node 22.6+. The server plugin itself runs inside OpenCode's Bun runtime and uses `bun:sqlite` when available.

## Limitations

- Only sees usage recorded in this machine's OpenCode database; other OpenCode installations, devices, or harnesses using the same Go account do not appear. Use the OpenCode Console as the billing source of truth.
- Go prices can change; the bundled snapshot is from 2026-12-20 and the runtime refreshes from the public catalog daily.
- Weeks start Monday in local time. Period boundaries use the local timezone; Go peak multipliers use UTC as specified by the catalog.
- The `All sessions` list shows the top 15 root sessions by tokens.
- GUI plugin API is experimental (contract 1.21) and tied to desktop releases; this was tested on OpenCode Desktop 2.6.4/2.6.5.

## Uninstall

1. Delete `~/.config/opencode/plugins/usage-tracker` (or your clone).
2. Optionally delete `~/.cache/opencode/usage-tracker`.
3. Restart OpenCode Desktop. Report messages already in old chats stay as ordinary text; the strip hooks are gone.

## License

MIT
