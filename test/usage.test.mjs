import test from "node:test"
import assert from "node:assert/strict"
import {
  parseRows,
  totals,
  emptyTotals,
  startOfDay,
  startOfWeek,
  startOfMonth,
  dayKey,
  weekKey,
  monthKey,
  sessionTotals,
  subtreeIds,
  buildViews,
  modelTotals,
  modelLabel,
} from "../src/usage.ts"
import { buildReport, formatReportText, viewForArgs, HELP_TEXT } from "../src/report.ts"
import { formatCount, formatCost } from "../src/format.ts"
import {
  wrapReportMessage,
  containsReport,
  stripReports,
  REPORT_METADATA_KEY,
  withoutReportMessages,
} from "../src/legacy.ts"

// Local-time helper so tests do not depend on the machine timezone.
const local = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min, 0, 0).getTime()

function row(sessionID, at, tokens, extra = {}) {
  return {
    session_id: sessionID,
    time_created: at,
    data: JSON.stringify({ tokens, cost: extra.cost ?? 0, ...(extra.top ? { time: { created: at } } : {}) }),
  }
}

function cellsAfterLabel(line, label) {
  return line.slice(label.length).trim().split(/\s+/)
}

// Rows of the table whose header starts with headerPrefix, up to the first blank line.
function tableRows(lines, headerPrefix) {
  const at = lines.findIndex((l) => l.startsWith(headerPrefix))
  if (at < 0) return []
  const out = []
  for (let i = at + 1; i < lines.length && lines[i].trim() !== ""; i++) out.push(lines[i])
  return out
}

test("totals sums the five token buckets, requests and cost", () => {
  const t = totals([
    { input: 100, output: 20, reasoning: 5, cacheRead: 1000, cacheWrite: 0, cost: 0.5 },
    { input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5, cost: 0.25 },
  ])
  assert.deepEqual(t, {
    requests: 2,
    input: 101,
    output: 22,
    reasoning: 8,
    cacheRead: 1004,
    cacheWrite: 5,
    total: 1140,
    cost: 0.75,
  })
})

test("emptyTotals is all zeros", () => {
  assert.deepEqual(emptyTotals(), {
    requests: 0,
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
    cost: 0,
  })
})

test("parseRows keeps only assistant rows that carry token numbers", () => {
  const at = local(2026, 12, 20)
  const entries = parseRows([
    row("s1", at, { input: 10, output: 2, cache: { read: 100 } }, { cost: 0.01 }),
    // tokens as an object in `data` (not a JSON string)
    { session_id: "s1", time_created: at + 1000, data: { tokens: { input: 1, output: 0, reasoning: 4, cache: { read: 0, write: 7 } }, cost: 0 } },
    // no tokens at all: aborted / non-usage message
    { session_id: "s1", time_created: at + 2000, data: JSON.stringify({ model: { id: "x" } }) },
    // tokens with only strings / nulls: not real usage
    { session_id: "s1", time_created: at + 3000, data: JSON.stringify({ tokens: { input: "5", output: null } }) },
    // broken JSON
    { session_id: "s1", time_created: at + 4000, data: "{not json" },
    // missing time
    { session_id: "s1", data: JSON.stringify({ tokens: { input: 1 } }) },
  ])
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0], {
    sessionID: "s1",
    at,
    providerID: "",
    modelID: "",
    input: 10,
    output: 2,
    reasoning: 0,
    cacheRead: 100,
    cacheWrite: 0,
    cost: 0.01,
  })
  assert.deepEqual(entries[1], {
    sessionID: "s1",
    at: at + 1000,
    providerID: "",
    modelID: "",
    input: 1,
    output: 0,
    reasoning: 4,
    cacheRead: 0,
    cacheWrite: 7,
    cost: 0,
  })
})

test("parseRows accepts projected db rows (no message content)", () => {
  const at = local(2026, 12, 20, 12)
  const entries = parseRows([
    {
      session_id: "s1",
      time_created: at,
      provider_id: "opencode-go",
      model_id: "deepseek-v4.1-flash",
      tokens_input: 10,
      tokens_output: 2,
      tokens_reasoning: 1,
      tokens_cache_read: 100,
      tokens_cache_write: 3,
      cost: 0.25,
    },
    {
      session_id: "s1",
      time_created: at,
      provider_id: null,
      model_id: null,
      tokens_input: null,
      tokens_output: null,
      tokens_reasoning: null,
      tokens_cache_read: null,
      tokens_cache_write: null,
      cost: null,
    },
  ])
  assert.equal(entries.length, 1)
  assert.deepEqual(entries[0], {
    sessionID: "s1",
    at,
    providerID: "opencode-go",
    modelID: "deepseek-v4.1-flash",
    input: 10,
    output: 2,
    reasoning: 1,
    cacheRead: 100,
    cacheWrite: 3,
    cost: 0.25,
  })
})

test("local calendar boundaries: day, Monday-start week, month", () => {
  // 2026-12-20 is a Sunday; its week starts Monday 2026-12-14.
  const sunday = local(2026, 12, 20, 15, 30)
  assert.equal(startOfDay(sunday), local(2026, 12, 20, 0, 0))
  assert.equal(startOfWeek(sunday), local(2026, 12, 14, 0, 0))
  assert.equal(startOfMonth(sunday), local(2026, 12, 1, 0, 0))
  assert.equal(dayKey(sunday), "2026-12-20")
  assert.equal(weekKey(sunday), "2026-12-14")
  assert.equal(monthKey(sunday), "2026-12")

  // A Monday starts its own week; January 1 2027 belongs to the week of 2026-12-28.
  const monday = local(2026, 12, 14, 0, 0)
  assert.equal(startOfWeek(monday), monday)
  const newYear = local(2027, 1, 1)
  assert.equal(startOfWeek(newYear), local(2026, 12, 28, 0, 0))
  assert.equal(weekKey(newYear), "2026-12-28")
  assert.equal(monthKey(newYear), "2027-01")
})

test("formatCount and formatCost produce compact table cells", () => {
  assert.equal(formatCount(0), "0")
  assert.equal(formatCount(999), "999")
  assert.equal(formatCount(1000), "1K")
  assert.equal(formatCount(1250), "1.25K")
  assert.equal(formatCount(35800), "35.8K")
  assert.equal(formatCount(12400000), "12.4M")
  assert.equal(formatCount(308832390), "309M")
  assert.equal(formatCount(1688037388), "1.69B")
  assert.equal(formatCount(-1250), "-1.25K")
  assert.equal(formatCount(999499), "999K")
  assert.equal(formatCount(999999), "1M")
  assert.equal(formatCount(999950), "1M")
  assert.equal(formatCount(-999999), "-1M")
  assert.equal(formatCost(0), "$0.00")
  assert.equal(formatCost(0.075), "$0.08")
  assert.equal(formatCost(16.4508), "$16.45")
})

test("parseRows clamps negative token and cost values to zero", () => {
  const now = local(2026, 12, 20)
  const entries = parseRows([
    row("s1", now, { input: -5, output: 10, reasoning: -1, cache: { read: -100, write: 5 } }, { cost: -2 }),
  ])
  assert.equal(entries.length, 1)
  assert.deepEqual(
    {
      input: entries[0].input,
      output: entries[0].output,
      reasoning: entries[0].reasoning,
      cacheRead: entries[0].cacheRead,
      cacheWrite: entries[0].cacheWrite,
      cost: entries[0].cost,
    },
    { input: 0, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 5, cost: 0 },
  )
})

test("dayKey and monthKey pad years below 1000 so keys sort chronologically", () => {
  const ancient = local(999, 1, 2)
  assert.equal(dayKey(ancient), "0999-01-02")
  assert.equal(monthKey(ancient), "0999-01")
  assert.match(weekKey(ancient), /^\d{4}-\d{2}-\d{2}$/)
})

test("subtreeIds finds descendants regardless of session order and survives cycles", () => {
  const chain = Array.from({ length: 200 }, (_, i) => ({ id: `c${i}`, parent_id: i === 0 ? null : `c${i - 1}` }))
  const ids = subtreeIds([...chain].reverse(), "c0")
  assert.equal(ids.size, 200)
  assert.ok(ids.has("c199"))
  const cyclic = subtreeIds(
    [
      { id: "a", parent_id: "b" },
      { id: "b", parent_id: "a" },
    ],
    "a",
  )
  assert.equal(cyclic.size, 2)
  assert.ok(cyclic.has("a") && cyclic.has("b"))
  assert.deepEqual([...subtreeIds([], "missing")], ["missing"])
})

test("buildViews rolls a deep session chain up to its root", () => {
  const now = local(2026, 12, 20, 18)
  const sessions = Array.from({ length: 300 }, (_, i) => ({
    id: `c${i}`,
    title: i === 0 ? "Root" : "",
    parent_id: i === 0 ? null : `c${i - 1}`,
  }))
  const entries = parseRows([row("c299", now, { input: 7 }), row("c0", now, { input: 3 }), row("c299", now, { input: 1 })])
  const views = buildViews(entries, sessions, "c299", now)
  assert.equal(views.sessions.length, 1)
  assert.equal(views.sessions[0].sessionID, "c0")
  assert.equal(views.sessions[0].title, "Root")
  assert.equal(views.sessions[0].totals.total, 11)
  assert.equal(views.session.total, 8)
  assert.equal(buildViews(entries, sessions, "c0", now).session.total, 11)
})

test("report truncation does not split a surrogate pair", () => {
  const now = local(2026, 12, 20, 18)
  const title = "x".repeat(26) + "😀😀😀"
  const entries = parseRows([row("s1", now, { input: 10 })])
  const report = buildReport("sessions", {
    entries,
    sessions: [{ id: "s1", title, parent_id: null }],
    sessionID: "s1",
    now,
  })
  assert.equal(report.table.dataRows[0].cells[0], "x".repeat(26) + "😀…")
})

test("session rollup follows parent links without double counting", () => {
  const now = local(2026, 12, 20)
  const sessions = [
    { id: "root", title: "Root chat", parent_id: null },
    { id: "child", title: "Child agent", parent_id: "root" },
    { id: "grand", title: "Grand child", parent_id: "child" },
    { id: "other", title: "Other chat", parent_id: null },
  ]
  const entries = parseRows([
    row("root", now, { input: 100 }),
    row("child", now, { input: 50 }),
    row("grand", now, { input: 25 }),
    row("other", now, { input: 10 }),
  ])
  assert.equal(sessionTotals(entries, sessions, "root").total, 175)
  assert.equal(sessionTotals(entries, sessions, "child").total, 75)
  assert.equal(sessionTotals(entries, sessions, "missing").total, 0)

  const views = buildViews(entries, sessions, "root", now)
  assert.deepEqual(
    views.sessions.map((s) => [s.sessionID, s.title, s.totals.total]),
    [
      ["root", "Root chat", 175],
      ["other", "Other chat", 10],
    ],
  )
  // The session window includes the subagent sessions too.
  assert.equal(views.session.total, 175)
})

test("buildViews buckets days, weeks and months in local time", () => {
  const now = local(2026, 12, 20, 18)
  const entries = parseRows([
    row("s1", local(2026, 12, 20, 9), { input: 1 }),
    row("s1", local(2026, 12, 20, 23), { input: 2 }),
    row("s1", local(2026, 12, 14, 0), { input: 4 }),
    row("s1", local(2026, 12, 13, 23, 59), { input: 8 }),
    row("s1", local(2026, 11, 30, 12), { input: 16 }),
  ])
  const views = buildViews(entries, [], "s1", now)
  assert.equal(views.today.total, 3)
  assert.equal(views.week.total, 7) // Dec 14..20
  assert.equal(views.month.total, 15) // Dec 1..20
  assert.equal(views.all.total, 31)
  assert.deepEqual(
    views.days.map((d) => [d.key, d.totals.total]),
    [
      ["2026-12-20", 3],
      ["2026-12-14", 4],
      ["2026-12-13", 8],
      ["2026-11-30", 16],
    ],
  )
  assert.deepEqual(
    views.weeks.map((w) => [w.key, w.totals.total]),
    [
      ["2026-12-14", 7],
      ["2026-12-07", 8],
      ["2026-11-30", 16],
    ],
  )
  assert.deepEqual(
    views.months.map((m) => [m.key, m.totals.total]),
    [
      ["2026-12", 15],
      ["2026-11", 16],
    ],
  )
})

test("summary report shows today, this week, this month, this session and all time", () => {
  const now = local(2026, 12, 20, 18)
  const sessions = [{ id: "root", title: "Root", parent_id: null }]
  const entries = parseRows([
    row("root", local(2026, 12, 20, 9), { input: 1000 }),
    row("root", local(2026, 12, 15, 9), { input: 2000 }),
    row("other", local(2026, 12, 2, 9), { input: 3000 }),
    row("other", local(2026, 11, 1, 9), { input: 4000 }),
  ])
  const report = buildReport("summary", { entries, sessions, sessionID: "root", now })
  assert.equal(report.title, "Token usage (all requests)")
  const header = report.lines.find((l) => l.startsWith("Period"))
  assert.ok(header && header.includes("Total") && header.endsWith("Cost"))

  const rowFor = (label) => report.lines.find((l) => l.startsWith(label + " "))
  assert.deepEqual(cellsAfterLabel(rowFor("Today"), "Today"), ["1K", "1K", "0", "0", "0", "1", "$0.00"])
  assert.equal(cellsAfterLabel(rowFor("This week"), "This week")[0], "3K")
  assert.equal(cellsAfterLabel(rowFor("This month"), "This month")[0], "6K")
  assert.equal(cellsAfterLabel(rowFor("This session"), "This session")[0], "3K")
  assert.equal(cellsAfterLabel(rowFor("All time"), "All time")[0], "10K")
  assert.ok(report.lines.some((l) => l.includes("cache")))
  assert.deepEqual(report.cards, [
    { label: "Today", value: "1K", hint: "$0.00 · 1 step" },
    { label: "This week", value: "3K", hint: "$0.00 · 2 steps" },
    { label: "This month", value: "6K", hint: "$0.00 · 3 steps" },
    { label: "This session", value: "3K", hint: "$0.00 · 2 steps" },
  ])
  assert.deepEqual(
    report.table.columns.map((c) => [c.title, c.align, c.mono]),
    [
      ["Period", "left", true],
      ["Total", "right", true],
      ["Input", "right", true],
      ["Output", "right", true],
      ["Think", "right", true],
      ["Cache", "right", true],
      ["Steps", "right", true],
      ["Cost", "right", true],
    ],
  )
  assert.equal(report.table.rows.length, 5)
  assert.deepEqual(report.table.rows[0], { cells: ["Today", "1K", "1K", "0", "0", "0", "1", "$0.00"] })
  assert.ok(Array.isArray(report.notes) && report.notes[0].includes("cache"))
})

test("days report lists newest days first and caps at 14", () => {
  const now = local(2026, 12, 20, 18)
  const rows = []
  for (let i = 0; i < 20; i++) {
    const day = new Date(now)
    day.setDate(day.getDate() - i)
    rows.push({ session_id: "s", time_created: day.getTime(), data: JSON.stringify({ tokens: { input: i + 1 } }) })
  }
  const report = buildReport("days", { entries: parseRows(rows), sessions: [], sessionID: "s", now })
  const dataRows = tableRows(report.lines, "Day ")
  assert.equal(dataRows.length, 16) // 14 days + other row + TOTAL
  assert.equal(dataRows[0].split(/\s+/)[0], "2026-12-20")
  assert.equal(dataRows[13].split(/\s+/)[0], "2026-12-07")
  // Inputs 15..20 fall into the other row; inputs 1..14 are shown.
  assert.ok(dataRows[14].startsWith("other (6 days)"))
  assert.deepEqual(cellsAfterLabel(dataRows[14], "other (6 days)"), ["105", "105", "0", "0", "0", "6", "$0.00"])
  assert.ok(dataRows[15].startsWith("TOTAL "))
  assert.deepEqual(cellsAfterLabel(dataRows[15], "TOTAL"), ["210", "210", "0", "0", "0", "20", "$0.00"])
  assert.equal(report.table.rows[14].muted, true)
  assert.equal(report.table.rows[15].accent, true)
  assert.equal(report.table.columns[0].title, "Day")
})

test("weeks and months reports have the right keys and order", () => {
  const now = local(2026, 12, 20, 18)
  const entries = parseRows([
    row("s", local(2026, 12, 20, 9), { input: 1 }),
    row("s", local(2026, 12, 14, 9), { input: 2 }),
    row("s", local(2026, 11, 30, 9), { input: 4 }),
  ])
  const weeks = buildReport("weeks", { entries, sessions: [], sessionID: "s", now })
  const weekRows = tableRows(weeks.lines, "Week ").map((l) => l.split(/\s+/)[0])
  assert.deepEqual(weekRows, ["2026-12-14", "2026-11-30", "TOTAL"])

  const months = buildReport("months", { entries, sessions: [], sessionID: "s", now })
  const monthRows = tableRows(months.lines, "Month").map((l) => l.split(/\s+/)[0])
  assert.deepEqual(monthRows, ["2026-12", "2026-11", "TOTAL"])
})

test("modelTotals groups by provider and model, sorted by total", () => {
  const at = local(2026, 12, 20, 12)
  const mk = (sessionID, model, input) => ({
    session_id: sessionID,
    time_created: at,
    data: JSON.stringify({ ...(model ? { model } : {}), tokens: { input } }),
  })
  const entries = parseRows([
    mk("s1", { providerID: "opencode-go", id: "deepseek-v4.1-flash" }, 100),
    mk("s1", { providerID: "opencode-go", id: "deepseek-v4.1-flash" }, 50),
    mk("s2", { providerID: "opencode-go", id: "muse-ember-1.1" }, 200),
    mk("s1", { providerID: "9router", id: "FUCKING-FREE" }, 10),
    mk("s3", null, 5),
  ])
  const rows = modelTotals(entries)
  assert.deepEqual(
    rows.map((r) => [modelLabel(r.providerID, r.modelID), r.totals.total, r.totals.requests]),
    [
      ["muse-ember-1.1", 200, 1],
      ["deepseek-v4.1-flash", 150, 2],
      ["9router/FUCKING-FREE", 10, 1],
      ["(unknown)", 5, 1],
    ],
  )
})

test("session report breaks down the current session by model with a TOTAL row", () => {
  const now = local(2026, 12, 20, 18)
  const sessions = [
    { id: "root", title: "Root chat", parent_id: null },
    { id: "child", title: "Child agent", parent_id: "root" },
  ]
  const mk = (sessionID, model, tokens, cost = 0) => ({
    session_id: sessionID,
    time_created: now,
    data: JSON.stringify({ model, tokens, cost }),
  })
  const entries = parseRows([
    mk("root", { providerID: "opencode-go", id: "muse-ember-1.1" }, { input: 100, output: 20, reasoning: 3, cache: { read: 1000, write: 4 } }, 0.5),
    mk("child", { providerID: "opencode-go", id: "deepseek-v4.1-flash" }, { input: 1, output: 2, cache: { read: 3 } }),
  ])
  const report = buildReport("session", { entries, sessions, sessionID: "root", now })
  assert.ok(report.title.includes("this session"))
  assert.ok(report.lines.some((l) => l.startsWith("Session: Root chat")))
  const header = report.lines.find((l) => l.startsWith("Model "))
  assert.ok(header && header.endsWith("Share"))
  const rows = tableRows(report.lines, "Model ")
  assert.equal(rows.length, 3)
  assert.ok(rows[0].startsWith("muse-ember-1.1"))
  assert.deepEqual(cellsAfterLabel(rows[0], "muse-ember-1.1"), ["1.13K", "100", "20", "3", "1K", "1", "$0.50", "100%"])
  assert.ok(rows[1].startsWith("deepseek-v4.1-flash"))
  assert.deepEqual(cellsAfterLabel(rows[1], "deepseek-v4.1-flash"), ["6", "1", "2", "0", "3", "1", "$0.00", "0%"])
  assert.ok(rows[2].startsWith("TOTAL "))
  assert.deepEqual(cellsAfterLabel(rows[2], "TOTAL"), ["1.13K", "101", "22", "3", "1.01K", "2", "$0.50", "100%"])
  assert.deepEqual(report.cards, [
    { label: "Total tokens", value: "1.13K", hint: "1.01K cached" },
    { label: "Cost", value: "$0.50", hint: "2 models · list price" },
    { label: "Steps", value: "2", hint: "101 in · 25 out" },
  ])
  assert.equal(report.heading, "Session: Root chat")
  assert.deepEqual(
    report.table.columns.map((c) => c.title),
    ["Model", "Total", "Input", "Output", "Think", "Cache", "Steps", "Cost", "Share"],
  )
  assert.deepEqual(report.table.rows[0].cells, ["muse-ember-1.1", "1.13K", "100", "20", "3", "1K", "1", "$0.50", "100%"])
  assert.equal(report.table.rows[2].accent, true)
})

test("models report breaks down all sessions by model with a TOTAL row", () => {
  const now = local(2026, 12, 20, 18)
  const mk = (sessionID, model, input) => ({
    session_id: sessionID,
    time_created: now,
    data: JSON.stringify({ model, tokens: { input } }),
  })
  const entries = parseRows([
    mk("s1", { providerID: "opencode-go", id: "deepseek-v4.1-flash" }, 1000),
    mk("s1", { providerID: "opencode-go", id: "muse-ember-1.1" }, 2000),
    mk("s2", { providerID: "opencode-go", id: "deepseek-v4.1-flash" }, 500),
  ])
  const report = buildReport("models", { entries, sessions: [], sessionID: "s1", now })
  assert.equal(report.title, "Token usage by model (all sessions)")
  const rows = tableRows(report.lines, "Model ")
  assert.equal(rows.length, 3)
  assert.ok(rows[0].startsWith("muse-ember-1.1"))
  assert.deepEqual(cellsAfterLabel(rows[0], "muse-ember-1.1"), ["2K", "2K", "0", "0", "0", "1", "$0.00", "0%"])
  assert.ok(rows[1].startsWith("deepseek-v4.1-flash"))
  assert.deepEqual(cellsAfterLabel(rows[1], "deepseek-v4.1-flash"), ["1.5K", "1.5K", "0", "0", "0", "2", "$0.00", "0%"])
  assert.ok(rows[2].startsWith("TOTAL "))
  assert.deepEqual(cellsAfterLabel(rows[2], "TOTAL"), ["3.5K", "3.5K", "0", "0", "0", "3", "$0.00", "0%"])
  assert.deepEqual(report.cards, [
    { label: "Total tokens", value: "3.5K", hint: "0 cached" },
    { label: "Cost", value: "$0.00", hint: "2 models · Go + recorded" },
    { label: "Steps", value: "3", hint: "3.5K in · 0 out" },
  ])
})

test("models report sorts by cost and folds the long tail into an other row", () => {
  const now = local(2026, 12, 20, 18)
  const rows = []
  for (let i = 1; i <= 12; i++) {
    rows.push({
      session_id: "s",
      time_created: now,
      data: JSON.stringify({
        model: { providerID: "opencode-go", id: `model-${String(i).padStart(2, "0")}` },
        tokens: { input: i * 100 },
        cost: i / 100,
      }),
    })
  }
  const report = buildReport("models", { entries: parseRows(rows), sessions: [], sessionID: "s", now })
  const dataRows = tableRows(report.lines, "Model ")
  assert.equal(dataRows.length, 12) // top 10 by cost + other + TOTAL
  assert.ok(dataRows[0].startsWith("model-12"))
  assert.ok(dataRows[9].startsWith("model-03"))
  assert.ok(dataRows[10].startsWith("other (2 models)"))
  // Remaining model-02 ($0.02, 200 in) + model-01 ($0.01, 100 in) = $0.03 of $0.78.
  assert.deepEqual(cellsAfterLabel(dataRows[10], "other (2 models)"), ["300", "300", "0", "0", "0", "2", "$0.03", "4%"])
  assert.ok(dataRows[11].startsWith("TOTAL "))
  assert.deepEqual(cellsAfterLabel(dataRows[11], "TOTAL"), ["7.8K", "7.8K", "0", "0", "0", "12", "$0.78", "100%"])
  assert.equal(report.cards[1].value, "$0.78")
  assert.equal(report.table.rows[10].muted, true)
  assert.equal(report.table.rows[11].accent, true)
})

test("models report disambiguates a model offered by both opencode and opencode-go", () => {
  const now = local(2026, 12, 20, 18)
  const mk = (providerID, id, input) => ({
    session_id: "s",
    time_created: now,
    data: JSON.stringify({ model: { providerID, id }, tokens: { input } }),
  })
  const entries = parseRows([
    mk("opencode-go", "muse-ember-1.1-free", 100),
    mk("opencode", "muse-ember-1.1-free", 2000),
    mk("opencode-go", "deepseek-v4.1-flash", 50),
  ])
  const report = buildReport("models", { entries, sessions: [], sessionID: "s", now })
  const rows = tableRows(report.lines, "Model ")
  assert.ok(rows[0].startsWith("muse-ember-1.1-free (zen)"))
  assert.ok(rows[1].startsWith("muse-ember-1.1-free (go)"))
  assert.ok(rows[2].startsWith("deepseek-v4.1-flash "))
})

test("all view has totals cards", () => {
  const now = local(2026, 12, 20, 18)
  const entries = parseRows([row("s", now, { input: 1000, output: 100 }, { cost: 0.25 })])
  const report = buildReport("all", { entries, sessions: [], sessionID: "s", now })
  assert.deepEqual(report.cards, [
    { label: "Total tokens", value: "1.1K", hint: "0 cached" },
    { label: "Cost", value: "$0.25", hint: "Go + recorded" },
    { label: "Steps", value: "1", hint: "1K in · 100 out" },
  ])
  assert.deepEqual(
    report.table.columns.map((c) => [c.title, c.align, c.mono]),
    [
      ["Metric", "left", false],
      ["Value", "right", true],
    ],
  )
  assert.deepEqual(report.table.rows[0].cells, ["Steps", "1"])
})

test("sessions report lists root sessions by total, newest usage first, capped at 15", () => {
  const now = local(2026, 12, 20, 18)
  const sessions = [
    { id: "root", title: "Root chat", parent_id: null },
    { id: "kid", title: "Kid agent", parent_id: "s0" },
  ]
  const rows = [row("root", now, { input: 5 }), row("kid", now, { input: 1000 })]
  for (let i = 0; i < 20; i++) {
    sessions.push({ id: `s${i}`, title: `Chat ${i}`, parent_id: null })
    rows.push(row(`s${i}`, now - i * 1000, { input: 10 + i }))
  }
  const report = buildReport("sessions", { entries: parseRows(rows), sessions, sessionID: "root", now })
  const dataRows = tableRows(report.lines, "Session ")
  assert.equal(dataRows.length, 17) // top 15 + other row + TOTAL
  const header = report.lines.find((l) => l.startsWith("Session "))
  assert.ok(header && header.endsWith("Share"))
  // Chat 0 is a root that spent 10 + its child's 1000; its kid is not a separate row.
  assert.ok(dataRows[0].includes("Chat 0"))
  assert.equal(cellsAfterLabel(dataRows[0], "Chat 0 ")[0], "1.01K")
  assert.ok(!dataRows.some((l) => l.includes("Kid agent")))
  // Chat 19 (29 input) is second, and the small Root chat fell outside the top 15.
  assert.ok(dataRows.some((l) => l.includes("Chat 19")))
  assert.ok(!dataRows.some((l) => l.includes("Root chat")))
  assert.ok(dataRows[15].startsWith("other (6 sessions)"))
  assert.deepEqual(cellsAfterLabel(dataRows[15], "other (6 sessions)"), ["70", "70", "0", "0", "0", "6", "$0.00", "0%"])
  assert.ok(dataRows[16].startsWith("TOTAL "))
  assert.deepEqual(cellsAfterLabel(dataRows[16], "TOTAL"), ["1.4K", "1.4K", "0", "0", "0", "22", "$0.00", "0%"])
  assert.deepEqual(report.cards.map((c) => c.label), ["Sessions", "Total tokens", "Cost"])
  assert.equal(report.cards[0].value, "21")
  assert.equal(report.table.columns[0].title, "Session")
  assert.equal(report.table.columns[0].mono, false) // session titles in the UI font
  assert.equal(report.table.rows[15].muted, true)
  assert.equal(report.table.rows[16].accent, true)
})

test("report tables expose every period row with raw sort keys and a pinned total", () => {
  const now = local(2026, 1, 16, 18)
  const rows = []
  for (let i = 1; i <= 16; i++) {
    rows.push({
      session_id: "s",
      time_created: local(2026, 1, i),
      data: JSON.stringify({ tokens: { input: i * 100 }, cost: i }),
    })
  }
  const report = buildReport("days", { entries: parseRows(rows), sessions: [], sessionID: "s", now })
  assert.equal(report.table.rows.length, 16)
  assert.equal(report.table.rows[14].cells[0], "other (2 days)")
  assert.equal(report.table.rows[15].cells[0], "TOTAL")
  assert.equal(report.table.rows[15].accent, true)
  assert.equal(report.table.dataRows.length, 16)
  assert.equal(report.table.totalRow.cells[0], "TOTAL")
  assert.equal(report.table.totalRow.accent, true)
  assert.deepEqual(report.table.defaultSort, { column: 0, dir: "desc" })
  assert.ok(report.table.dataRows.every((r) => Array.isArray(r.sort) && r.sort.length === report.table.columns.length))
  assert.equal(report.table.dataRows[0].sort[0], "2026-01-16")
  assert.equal(report.table.dataRows[0].sort[1], 1600)
  assert.equal(report.table.dataRows[0].sort[7], 16)
})

test("model and session reports expose all rows with cost-descending default sort", () => {
  const now = local(2026, 12, 20, 18)
  const modelRows = []
  for (let i = 1; i <= 12; i++) {
    modelRows.push({
      session_id: `s${i}`,
      time_created: now,
      data: JSON.stringify({
        model: { providerID: "opencode-go", id: `model-${String(i).padStart(2, "0")}` },
        tokens: { input: i * 100 },
        cost: i,
      }),
    })
  }
  const modelEntries = parseRows(modelRows)
  const models = buildReport("models", { entries: modelEntries, sessions: [], sessionID: "s1", now })
  assert.equal(models.table.dataRows.length, 12)
  assert.ok(!models.table.dataRows.some((r) => r.cells[0].startsWith("other")))
  assert.equal(models.table.totalRow.cells[0], "TOTAL")
  assert.equal(models.table.totalRow.accent, true)
  assert.deepEqual(models.table.defaultSort, { column: 7, dir: "desc" })
  assert.ok(models.table.dataRows.every((r) => r.sort.length === 9))
  assert.equal(models.table.dataRows[0].sort[0], "model-12")
  assert.equal(models.table.dataRows[0].sort[7], 12)
  assert.equal(models.table.dataRows[0].sort[8], 12)
  assert.equal(typeof models.table.dataRows[1].sort[7], "number")

  const longTitle = "A very long session title that exceeds the thirty character display limit"
  const sessions = modelRows.map((r, i) => ({ id: r.session_id, title: i === 11 ? longTitle : `Chat ${i + 1}`, parent_id: null }))
  const sessionsReport = buildReport("sessions", { entries: modelEntries, sessions, sessionID: "s1", now })
  assert.equal(sessionsReport.table.dataRows.length, 12)
  assert.equal(sessionsReport.table.totalRow.cells[0], "TOTAL")
  assert.deepEqual(sessionsReport.table.defaultSort, { column: 7, dir: "desc" })
  assert.equal(sessionsReport.table.dataRows[0].sort[0], longTitle)
  assert.ok(sessionsReport.table.dataRows[0].cells[0].endsWith("…"))

  const sessionReport = buildReport("session", { entries: modelEntries, sessions, sessionID: "s1", now })
  assert.equal(sessionReport.table.dataRows.length, 1)
  assert.equal(sessionReport.table.totalRow.cells[0], "TOTAL")
  assert.deepEqual(sessionReport.table.defaultSort, { column: 7, dir: "desc" })
  assert.ok(sessionReport.table.dataRows.every((r) => r.sort.length === 9))

  const weeks = buildReport("weeks", { entries: modelEntries, sessions, sessionID: "s1", now })
  assert.equal(weeks.table.dataRows.length, 1)
  assert.equal(weeks.table.totalRow.cells[0], "TOTAL")
  assert.deepEqual(weeks.table.defaultSort, { column: 0, dir: "desc" })
  const months = buildReport("months", { entries: modelEntries, sessions, sessionID: "s1", now })
  assert.equal(months.table.dataRows.length, 1)
  assert.equal(months.table.totalRow.cells[0], "TOTAL")
  assert.deepEqual(months.table.defaultSort, { column: 0, dir: "desc" })
})

test("summary and all-time reports expose sortable data rows without a total row", () => {
  const now = local(2026, 12, 20, 18)
  const entries = parseRows([row("s", now, { input: 1000, output: 100 }, { cost: 0.25 })])
  const summary = buildReport("summary", { entries, sessions: [], sessionID: "s", now })
  assert.equal(summary.table.dataRows.length, 5)
  assert.equal(summary.table.totalRow, undefined)
  assert.equal(summary.table.defaultSort, undefined)
  assert.deepEqual(summary.table.dataRows[0].sort, ["Today", 1100, 1000, 100, 0, 0, 1, 0.25])
  assert.deepEqual(summary.table.dataRows[4].sort, ["All time", 1100, 1000, 100, 0, 0, 1, 0.25])

  const all = buildReport("all", { entries, sessions: [], sessionID: "s", now })
  assert.equal(all.table.dataRows.length, 8)
  assert.equal(all.table.totalRow, undefined)
  assert.equal(all.table.defaultSort, undefined)
  assert.deepEqual(all.table.dataRows[0].sort, ["Steps", 1])
  assert.deepEqual(all.table.dataRows[1].sort, ["Total", 1100])
  assert.deepEqual(all.table.dataRows[7].sort, ["Cost", 0.25])
})

test("reports handle no usage without throwing", () => {
  const now = local(2026, 12, 20, 18)
  for (const view of ["summary", "days", "weeks", "months", "session", "sessions", "models", "all"]) {
    const report = buildReport(view, { entries: [], sessions: [], sessionID: "none", now })
    assert.ok(report.title.length > 0)
    assert.ok(Array.isArray(report.lines) && report.lines.length > 0)
  }
})

test("formatReportText puts the title on top with a blank line", () => {
  assert.equal(formatReportText({ title: "T", lines: ["a", "b"] }), "T\n\na\nb")
})

test("viewForArgs maps command arguments to report views", () => {
  assert.equal(viewForArgs(""), "summary")
  assert.equal(viewForArgs("   "), "summary")
  assert.equal(viewForArgs("summary"), "summary")
  assert.equal(viewForArgs("DAY"), "days")
  assert.equal(viewForArgs("days"), "days")
  assert.equal(viewForArgs("week"), "weeks")
  assert.equal(viewForArgs("weeks extra"), "weeks")
  assert.equal(viewForArgs("month"), "months")
  assert.equal(viewForArgs("session"), "session")
  assert.equal(viewForArgs("sessions"), "sessions")
  assert.equal(viewForArgs("model"), "models")
  assert.equal(viewForArgs("models"), "models")
  assert.equal(viewForArgs("all"), "all")
  assert.equal(viewForArgs("bogus"), "help")
  assert.equal(viewForArgs("help"), "help")
})

test("HELP_TEXT lists the supported arguments", () => {
  for (const word of ["/tokens", "day", "week", "month", "session", "sessions", "models", "all"]) {
    assert.ok(HELP_TEXT.includes(word), `help mentions ${word}`)
  }
})

test("report messages are wrapped in start/end markers and fenced", () => {
  const wrapped = wrapReportMessage("T\n\nlines")
  assert.ok(wrapped.startsWith("[usage-tracker report]\n```\n"))
  assert.ok(wrapped.endsWith("\n```\n[end usage-tracker report]"))
  assert.ok(wrapped.includes("T\n\nlines"))
  assert.equal(containsReport(wrapped), true)
  assert.equal(containsReport("normal chat text"), false)
  assert.equal(REPORT_METADATA_KEY, "usageTracker")
})

test("stripReports removes whole report blocks and leaves other text intact", () => {
  const wrapped = wrapReportMessage("Token usage\n\nperiod | total")
  assert.equal(stripReports(`before\n${wrapped}\nafter`), "before\n\nafter")
  assert.equal(stripReports(wrapped), "")
  assert.equal(stripReports("no report here"), "no report here")
  // An opening marker without its closing marker is not swallowed.
  const half = "text [usage-tracker report] without end"
  assert.equal(stripReports(half), half)
  // Two reports in one message are both cut.
  assert.equal(stripReports(`${wrapped}\nkeep\n${wrapped}`), "keep")
})

test("withoutReportMessages drops marked reports and strips report text from copies", () => {
  const wrapped = wrapReportMessage("Token usage")
  const messages = [
    { role: "user", metadata: { [REPORT_METADATA_KEY]: { at: 1 } }, content: [{ type: "text", text: wrapped }] },
    { role: "user", content: [{ type: "text", text: `question\n${wrapped}\nmore` }] },
    { role: "assistant", content: [{ type: "text", text: "plain assistant" }] },
    { role: "user", metadata: { other: 1 }, content: [{ type: "text", text: "plain user" }] },
  ]
  const out = withoutReportMessages(messages)
  assert.equal(out.length, 3)
  assert.equal(out[0].content[0].text, "question\n\nmore")
  assert.equal(out[1].role, "assistant")
  assert.equal(out[2].content[0].text, "plain user")
  // Input messages are not mutated.
  assert.ok(messages[1].content[0].text.startsWith("question\n[usage-tracker report]"))
})
