import { formatReportText, type Report } from "./report.ts"
import { isRecord } from "./guards.ts"

export const REPORT_METADATA_KEY = "usageTracker"

const REPORT_START = "[usage-tracker report]"
const REPORT_END = "[end usage-tracker report]"
const REPORT_BLOCK = /\[usage-tracker report\][\s\S]*?\[end usage-tracker report\]/g

export function wrapReportMessage(report: string | Pick<Report, "title" | "lines">): string {
  const text = typeof report === "string" ? report : formatReportText(report)
  return `${REPORT_START}\n\`\`\`\n${text}\n\`\`\`\n${REPORT_END}`
}

export function containsReport(text: unknown): boolean {
  return typeof text === "string" && text.includes(REPORT_START)
}

/** Cuts complete report blocks out of text; a lone opening marker without an end marker stays. */
export function stripReports(text: string): string {
  if (!text.includes(REPORT_START)) return text
  return text
    .replace(REPORT_BLOCK, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export interface MessageLike {
  readonly role?: unknown
  readonly content?: unknown
  readonly metadata?: Record<string, unknown> | undefined
}

function isTextPart(part: unknown): part is { type: "text"; text: string } {
  return isRecord(part) && part.type === "text" && typeof part.text === "string"
}

/** Drops marked report messages (and cuts report text copies) from a model request's messages. */
export function withoutReportMessages<T extends MessageLike>(messages: readonly T[] | undefined): T[] {
  return (messages ?? []).flatMap((message): T[] => {
    if (!isRecord(message) || message.role !== "user") return [message]
    const metadata = isRecord(message.metadata) ? message.metadata : undefined
    if (metadata?.[REPORT_METADATA_KEY] !== undefined) return []
    const content = message.content
    if (!Array.isArray(content)) return [message]
    let changed = false
    const nextContent = content.map((part) => {
      if (isTextPart(part) && containsReport(part.text)) {
        changed = true
        return { ...part, text: stripReports(part.text) }
      }
      return part
    })
    return changed ? [{ ...message, content: nextContent } as T] : [message]
  })
}
