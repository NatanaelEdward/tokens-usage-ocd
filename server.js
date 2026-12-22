// OpenCode server plugin: usage-tracker RPC for Desktop, plus legacy report cleanup hooks.
import { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { loadUsageData } from "./db.js"
import { loadGoPrices } from "./pricing.js"
import {
  buildReport,
  containsReport,
  HELP_TEXT,
  parseRows,
  peakPricingNotice,
  viewForArgs,
  withoutReportMessages,
} from "./usage.js"

const UsageTrackerRpc = Rpc.define({
  id: "usage-tracker",
  methods: {
    report: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          view: { type: "string" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          title: { type: "string" },
          lines: { type: "array", items: { type: "string" } },
          cards: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                value: { type: "string" },
                hint: { type: "string" },
              },
              required: ["label", "value"],
              additionalProperties: false,
            },
          },
          heading: { type: "string" },
          notes: { type: "array", items: { type: "string" } },
          notice: {
            type: "object",
            properties: {
              tone: { type: "string", enum: ["peak", "off-peak"] },
              label: { type: "string" },
              detail: { type: "string" },
            },
            required: ["tone", "label", "detail"],
            additionalProperties: false,
          },
          table: {
            type: "object",
            properties: {
              columns: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    align: { type: "string", enum: ["left", "right"] },
                    mono: { type: "boolean" },
                  },
                  required: ["title", "align", "mono"],
                  additionalProperties: false,
                },
              },
              rows: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    cells: { type: "array", items: { type: "string" } },
                    accent: { type: "boolean" },
                    muted: { type: "boolean" },
                  },
                  required: ["cells"],
                  additionalProperties: false,
                },
              },
            },
            required: ["columns", "rows"],
            additionalProperties: false,
          },
        },
        required: ["title", "lines"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

async function reportFor(view, sessionID) {
  if (view === "help") return { title: "Token usage commands", lines: HELP_TEXT.split("\n") }
  const [{ rows, sessions }, prices] = await Promise.all([loadUsageData(), loadGoPrices()])
  const entries = parseRows(rows, { goPrices: prices.models })
  const now = Date.now()
  const report = buildReport(view, { entries, sessions, sessionID, now })
  const notice = peakPricingNotice(prices.models, now)
  return {
    title: report.title,
    lines: report.lines,
    ...(Array.isArray(report.cards) ? { cards: report.cards } : {}),
    ...(typeof report.heading === "string" ? { heading: report.heading } : {}),
    ...(Array.isArray(report.notes) ? { notes: report.notes } : {}),
    ...(notice ? { notice } : {}),
    ...(report.table ? { table: report.table } : {}),
  }
}

function hasReportText(message) {
  return (
    Array.isArray(message?.content) &&
    message.content.some((part) => part?.type === "text" && typeof part.text === "string" && containsReport(part.text))
  )
}

export default Plugin.define({
  id: "usage-tracker",
  async setup(ctx) {
    await ctx.rpc.register(UsageTrackerRpc, {
      report: async (input) => {
        const sessionID = typeof input?.sessionID === "string" ? input.sessionID : ""
        const view = viewForArgs(typeof input?.view === "string" ? input.view : "")
        try {
          return await reportFor(view, sessionID)
        } catch (error) {
          return { title: "Token usage", lines: [`Could not read token usage: ${errorText(error)}`] }
        }
      },
    })

    // Older plugin versions queued report messages in the session inbox; keep any already
    // admitted reports out of every model request (normal turns, compaction, generation, titles).
    for (const hook of ["context", "compaction", "generate"]) {
      await ctx.session.hook(hook, (event) => {
        event.messages = withoutReportMessages(event.messages)
      })
    }
    await ctx.session.hook("title", (event) => {
      if (!event.messages.some(hasReportText)) return
      event.messages = withoutReportMessages(event.messages)
      const textLeft = event.messages.some((message) =>
        Array.isArray(message?.content)
          ? message.content.some((part) => part?.type === "text" && typeof part.text === "string" && part.text.trim() !== "")
          : false,
      )
      if (!textLeft) event.result = ""
    })
  },
})
