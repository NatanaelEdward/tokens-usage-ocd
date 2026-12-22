// OpenCode server plugin: usage-tracker RPC for Desktop, plus legacy report cleanup hooks.
import { Plugin } from "@opencode/plugin"
import { loadUsageData } from "./db.ts"
import { isRecord } from "./guards.ts"
import { containsReport, withoutReportMessages } from "./legacy.ts"
import { loadGoPrices, peakPricingNotice, type PricingNotice } from "./pricing.ts"
import { buildReport, HELP_TEXT, viewForArgs, type ReportCard, type ReportTable, type ViewArg } from "./report.ts"
import { UsageTrackerRpc } from "./rpc.ts"
import { parseRows } from "./usage.ts"

interface ReportResponse {
  readonly title: string
  readonly lines: string[]
  readonly cards?: ReportCard[]
  readonly heading?: string
  readonly notes?: string[]
  readonly notice?: PricingNotice
  readonly table?: ReportTable
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isTextPart(part: unknown): part is { type: "text"; text: string } {
  return isRecord(part) && part.type === "text" && typeof part.text === "string"
}

function messageContent(message: unknown): readonly unknown[] {
  return isRecord(message) && Array.isArray(message.content) ? message.content : []
}

function hasReportText(message: unknown): boolean {
  return messageContent(message).some((part) => isTextPart(part) && containsReport(part.text))
}

function hasVisibleText(message: unknown): boolean {
  return messageContent(message).some((part) => isTextPart(part) && part.text.trim() !== "")
}

async function reportFor(view: ViewArg, sessionID: string): Promise<ReportResponse> {
  if (view === "help") return { title: "Token usage commands", lines: HELP_TEXT.split("\n") }
  const [{ rows, sessions }, prices] = await Promise.all([loadUsageData(), loadGoPrices()])
  const entries = parseRows(rows, { goPrices: prices.models })
  const now = Date.now()
  const report = buildReport(view, { entries, sessions, sessionID, now })
  const notice = peakPricingNotice(prices.models, now)
  return {
    title: report.title,
    lines: report.lines,
    ...(report.cards !== undefined ? { cards: report.cards } : {}),
    ...(typeof report.heading === "string" ? { heading: report.heading } : {}),
    ...(report.notes !== undefined ? { notes: report.notes } : {}),
    ...(notice ? { notice } : {}),
    ...(report.table !== undefined ? { table: report.table } : {}),
  }
}

export default Plugin.define({
  id: "usage-tracker",
  async setup(ctx) {
    await ctx.rpc.register(UsageTrackerRpc, {
      report: async (input) => {
        const value = isRecord(input) ? input : {}
        const sessionID = typeof value.sessionID === "string" ? value.sessionID : ""
        const view = viewForArgs(typeof value.view === "string" ? value.view : "")
        try {
          return await reportFor(view, sessionID)
        } catch (error) {
          return { title: "Token usage", lines: [`Could not read token usage: ${errorText(error)}`] }
        }
      },
    })

    // Older plugin versions queued report messages in the session inbox; keep any already
    // admitted reports out of every model request (normal turns, compaction, generation, titles).
    await ctx.session.hook("context", (event) => {
      event.messages = withoutReportMessages(event.messages)
    })
    await ctx.session.hook("compaction", (event) => {
      event.messages = withoutReportMessages(event.messages)
    })
    await ctx.session.hook("generate", (event) => {
      event.messages = withoutReportMessages(event.messages)
    })
    await ctx.session.hook("title", (event) => {
      if (!event.messages.some(hasReportText)) return
      event.messages = withoutReportMessages(event.messages)
      if (!event.messages.some(hasVisibleText)) event.result = ""
    })
  },
})
