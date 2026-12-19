// OpenCode server plugin: /tokens command (posts a report, no model turn) and the usage-tracker RPC for Desktop.
import { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { loadUsageData } from "./db.js"
import { loadGoPrices } from "./pricing.js"
import {
  buildReport,
  containsReport,
  formatReportText,
  HELP_TEXT,
  parseRows,
  REPORT_METADATA_KEY,
  viewForArgs,
  withoutReportMessages,
  wrapReportMessage,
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
  const report = buildReport(view, { entries, sessions, sessionID, now: Date.now() })
  return {
    title: report.title,
    lines: report.lines,
    ...(Array.isArray(report.cards) ? { cards: report.cards } : {}),
    ...(typeof report.heading === "string" ? { heading: report.heading } : {}),
    ...(Array.isArray(report.notes) ? { notes: report.notes } : {}),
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

    // Waits for an idle session (resolves at once when already idle), then admits the report as a
    // user message that never starts a model turn; the hooks below keep it out of every model request.
    const postReport = async (sessionID, text) => {
      try {
        await ctx.session.wait({ sessionID })
      } catch {
        // Session already gone or wait unavailable: post anyway.
      }
      await ctx.session.prompt({
        sessionID,
        text: wrapReportMessage(text),
        metadata: { [REPORT_METADATA_KEY]: { at: Date.now() } },
        delivery: "steer",
        resume: false,
      })
    }

    await ctx.command.transform((editor) => {
      editor.add({
        name: "tokens",
        description: "Token usage: summary (default), day, week, month, session, sessions, all.",
        async execute(invocation) {
          const view = viewForArgs(invocation?.prompt?.text ?? "")
          try {
            const report = await reportFor(view, invocation.sessionID ?? "")
            await postReport(invocation.sessionID, view === "help" ? HELP_TEXT : formatReportText(report))
          } catch (error) {
            await postReport(invocation.sessionID, `Token usage failed: ${errorText(error)}`).catch(() => {})
          }
        },
      })
    })

    // Keep the posted reports out of every model request (normal turns, compaction, generated text, titles).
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
