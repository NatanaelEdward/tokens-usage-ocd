import { Rpc } from "@opencode/plugin/rpc"

export const UsageTrackerRpc = Rpc.define({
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
                    sort: {
                      type: "array",
                      items: { anyOf: [{ type: "string" }, { type: "number" }] },
                    },
                  },
                  required: ["cells"],
                  additionalProperties: false,
                },
              },
              dataRows: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    cells: { type: "array", items: { type: "string" } },
                    accent: { type: "boolean" },
                    muted: { type: "boolean" },
                    sort: {
                      type: "array",
                      items: { anyOf: [{ type: "string" }, { type: "number" }] },
                    },
                  },
                  required: ["cells"],
                  additionalProperties: false,
                },
              },
              totalRow: {
                type: "object",
                properties: {
                  cells: { type: "array", items: { type: "string" } },
                  accent: { type: "boolean" },
                  muted: { type: "boolean" },
                  sort: {
                    type: "array",
                    items: { anyOf: [{ type: "string" }, { type: "number" }] },
                  },
                },
                required: ["cells"],
                additionalProperties: false,
              },
              defaultSort: {
                type: "object",
                properties: {
                  column: { type: "number" },
                  dir: { type: "string", enum: ["asc", "desc"] },
                },
                required: ["column", "dir"],
                additionalProperties: false,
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
