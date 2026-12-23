import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  goPriceFor,
  trimGoModels,
  loadGoPrices,
  BUNDLED_GO_PRICES,
  GO_MODELS_URL,
  goPricesCachePath,
  peakPricingNotice,
} from "../src/pricing.ts"
import { parseRows } from "../src/usage.ts"
import { formatCost } from "../src/format.ts"

const deepseek = BUNDLED_GO_PRICES.find((m) => m.id === "deepseek-v4.1-flash")
const luna = BUNDLED_GO_PRICES.find((m) => m.id === "gpt-6-luna")
const muse = BUNDLED_GO_PRICES.find((m) => m.id === "muse-ember-1.1")
const utc = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h, mi)

test("goPriceFor: deepseek base rates at an off-peak time", () => {
  // Sunday 2026-12-20 12:00 UTC: no multiplier.
  const usage = { input: 100000, output: 10000, reasoning: 5000, cacheRead: 1000000, cacheWrite: 0 }
  // 0.1M*0.15 + 0.015M*0.6 + 1M*0.003 = 0.015 + 0.009 + 0.003 = 0.027
  assert.ok(Math.abs(goPriceFor(deepseek, usage, utc(2026, 12, 20, 12)) - 0.027) < 1e-9)
})

test("goPriceFor: deepseek doubles only inside the Mon-Fri UTC windows", () => {
  const usage = { input: 100000, output: 10000, reasoning: 5000, cacheRead: 1000000, cacheWrite: 0 }
  // 2026-12-21 is a Monday. 02:00 UTC is inside 01:00-04:00; 06:00 inside 06:00-10:00 (gte 06:00).
  assert.ok(Math.abs(goPriceFor(deepseek, usage, utc(2026, 12, 21, 2)) - 0.054) < 1e-9)
  assert.ok(Math.abs(goPriceFor(deepseek, usage, utc(2026, 12, 21, 6)) - 0.054) < 1e-9)
  for (const [h, m] of [
    [4, 0],
    [10, 0],
    [0, 59],
    [5, 30],
  ]) {
    assert.ok(Math.abs(goPriceFor(deepseek, usage, utc(2026, 12, 21, h, m)) - 0.027) < 1e-9, `${h}:${m} should be base`)
  }
  // Saturday 02:00 UTC stays at base rates.
  assert.ok(Math.abs(goPriceFor(deepseek, usage, utc(2026, 12, 26, 2)) - 0.027) < 1e-9)
})

test("goPriceFor: muse rates have no multiplier", () => {
  const usage = { input: 1000000, output: 1000000, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  // 0.07 + 0.35 = 0.42
  assert.ok(Math.abs(goPriceFor(muse, usage, utc(2026, 12, 21, 2)) - 0.42) < 1e-9)
})

test("goPriceFor: gpt-6-luna context override and tiered cache write", () => {
  const small = { input: 200000, output: 10000, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  // 0.2M*0.1 + 0.01M*0.5 = 0.025
  assert.ok(Math.abs(goPriceFor(luna, small, utc(2026, 12, 21, 12)) - 0.025) < 1e-9)
  const big = { input: 300000, output: 10000, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  // context 300000 > 272000: 0.3M*0.2 + 0.01M*0.75 = 0.0675
  assert.ok(Math.abs(goPriceFor(luna, big, utc(2026, 12, 21, 12)) - 0.0675) < 1e-9)
  // Cache write price is a retention map; use its cheapest entry (0.125) while context stays under the tier.
  const cwSmall = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 100000 }
  assert.ok(Math.abs(goPriceFor(luna, cwSmall, utc(2026, 12, 21, 12)) - 0.0125) < 1e-9)
  // A big cache write also crosses the 272000 tier, where cache write is 0.25.
  const cwBig = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 1000000 }
  assert.ok(Math.abs(goPriceFor(luna, cwBig, utc(2026, 12, 21, 12)) - 0.25) < 1e-9)
  // Cache read counts toward the context size: 200000 + 100000 > 272000.
  const ctxRead = { input: 200000, output: 0, reasoning: 0, cacheRead: 100000, cacheWrite: 0 }
  // 0.2M*0.2 + 0.1M*0.02 = 0.042
  assert.ok(Math.abs(goPriceFor(luna, ctxRead, utc(2026, 12, 21, 12)) - 0.042) < 1e-9)
})

test("goPriceFor: missing or free models cost zero", () => {
  assert.equal(goPriceFor(undefined, { input: 100000 }, utc(2026, 12, 21, 12)), 0)
  const free = { id: "free", cost: { text: { input: { price: 0 }, output: { price: 0 } } } }
  assert.equal(goPriceFor(free, { input: 100000 }, utc(2026, 12, 21, 12)), 0)
})

test("parseRows applies Go prices only to opencode-go rows with a known model", () => {
  const at = utc(2026, 12, 21, 2) // Monday peak: deepseek x2
  const row = (prov, mid, tokens, cost = 0) => ({
    session_id: "s",
    time_created: at,
    data: JSON.stringify({ model: { providerID: prov, id: mid }, tokens, cost }),
  })
  const entries = parseRows(
    [
      row("opencode-go", "deepseek-v4.1-flash", { input: 100000, output: 10000, reasoning: 5000, cache: { read: 1000000 } }),
      row("anthropic", "claude-sonnet-5-5", { input: 1000, output: 1000 }, 0.42),
      row("opencode-go", "muse-ember-1.1-free", { input: 1000 }, 0),
      row("opencode-go", "unknown-model", { input: 1000 }, 0.5),
    ],
    { goPrices: BUNDLED_GO_PRICES },
  )
  assert.ok(Math.abs(entries[0].cost - 0.054) < 1e-9)
  assert.equal(entries[1].cost, 0.42)
  assert.equal(entries[2].cost, 0)
  assert.equal(entries[3].cost, 0.5)
})

test("trimGoModels keeps only priced catalog entries", () => {
  const models = trimGoModels({
    data: [
      { id: "a", name: "Model A", cost: { text: { input: { price: 1 } } }, go: { monthly_usage: { go: 10 } } },
      { id: "b" },
      { id: 5, cost: {} },
    ],
  })
  assert.deepEqual(models, [{ id: "a", name: "Model A", cost: { text: { input: { price: 1 } } } }])
})

test("loadGoPrices fetches once, caches, then serves from cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-prices-"))
  const cacheFile = join(dir, "go-prices.json")
  try {
    let calls = 0
    const fetchImpl = async (url) => {
      calls += 1
      assert.equal(url, GO_MODELS_URL)
      return { ok: true, json: async () => ({ data: [{ id: "m1", name: "M1", cost: { text: { input: { price: 2 } } } }] }) }
    }
    const first = await loadGoPrices({ cacheFile, fetchImpl, now: 1_000_000 })
    assert.equal(first.source, "network")
    assert.equal(first.models[0].id, "m1")
    assert.ok(existsSync(cacheFile))
    assert.equal(JSON.parse(readFileSync(cacheFile, "utf8")).fetchedAt, 1_000_000)

    const noFetch = async () => {
      throw new Error("should not fetch")
    }
    const second = await loadGoPrices({ cacheFile, fetchImpl: noFetch, now: 1_060_000 })
    assert.equal(second.source, "cache")
    assert.equal(second.models[0].id, "m1")
    assert.equal(calls, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("loadGoPrices shares one in-flight fetch across concurrent calls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-prices-"))
  const cacheFile = join(dir, "go-prices.json")
  try {
    let calls = 0
    const fetchImpl = async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 25))
      return { ok: true, json: async () => ({ data: [{ id: "m1", name: "M1", cost: { text: { input: { price: 2 } } } }] }) }
    }
    const results = await Promise.all(
      Array.from({ length: 5 }, () => loadGoPrices({ cacheFile, fetchImpl, now: 1_000_000 })),
    )
    assert.equal(calls, 1)
    assert.ok(results.every((r) => r.source === "network" && r.models[0].id === "m1"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("loadGoPrices falls back to stale cache, then the bundled snapshot, on failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "usage-tracker-prices-"))
  const cacheFile = join(dir, "go-prices.json")
  try {
    writeFileSync(cacheFile, JSON.stringify({ fetchedAt: 1000, models: [{ id: "old", name: "Old", cost: {} }] }))
    const failing = async () => ({ ok: false, status: 503 })
    const stale = await loadGoPrices({ cacheFile, fetchImpl: failing, now: 1000 + 48 * 3600 * 1000 })
    assert.equal(stale.source, "stale-cache")
    assert.equal(stale.models[0].id, "old")

    rmSync(cacheFile)
    const bundled = await loadGoPrices({ cacheFile, fetchImpl: failing, now: 1000 })
    assert.equal(bundled.source, "bundled")
    assert.ok(bundled.models.some((m) => m.id === "deepseek-v4.1-flash"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("goPricesCachePath lives under ~/.cache/opencode/usage-tracker", () => {
  assert.ok(goPricesCachePath().endsWith(join(".cache", "opencode", "usage-tracker", "go-prices.json")))
})

test("formatCost shows <$0.01 for tiny non-zero costs", () => {
  assert.equal(formatCost(0.002), "<$0.01")
  assert.equal(formatCost(0), "$0.00")
  assert.equal(formatCost(0.0049), "<$0.01")
  assert.equal(formatCost(0.005), "$0.01")
})

test("peakPricingNotice describes the bundled DeepSeek peak windows and active state", () => {
  // Monday 02:00 UTC is inside the 01:00-04:00 peak window.
  assert.deepEqual(peakPricingNotice(BUNDLED_GO_PRICES, utc(2026, 12, 21, 2)), {
    tone: "peak",
    label: "On-peak now (×2)",
    detail: "On-peak: Mon–Fri 01:00–04:00, 06:00–10:00 UTC (DeepSeek Go ×2) · Off-peak: all other times",
  })
  // Monday 04:00 UTC and Sunday 02:00 UTC are off-peak.
  for (const at of [utc(2026, 12, 21, 4), utc(2026, 12, 20, 2)]) {
    assert.deepEqual(peakPricingNotice(BUNDLED_GO_PRICES, at), {
      tone: "off-peak",
      label: "Off-peak now",
      detail: "On-peak: Mon–Fri 01:00–04:00, 06:00–10:00 UTC (DeepSeek Go ×2) · Off-peak: all other times",
    })
  }
})

test("peakPricingNotice is null when no Go model has a peak multiplier", () => {
  assert.equal(peakPricingNotice([], utc(2026, 12, 21, 2)), null)
  assert.equal(peakPricingNotice([luna, muse], utc(2026, 12, 21, 2)), null)
})
