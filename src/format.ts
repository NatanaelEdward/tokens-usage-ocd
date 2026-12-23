export function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

function formatScaled(v: number): string {
  const digits = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2
  let text = v.toFixed(digits)
  if (text.includes(".")) text = text.replace(/\.?0+$/, "")
  return text
}

export function formatCount(n: number): string {
  if (!Number.isFinite(n)) return "0"
  const abs = Math.abs(n)
  if (abs < 1000) return String(Math.round(n))
  const suffixes = [
    ["T", 1e12],
    ["B", 1e9],
    ["M", 1e6],
    ["K", 1e3],
  ] as const
  for (let i = 0; i < suffixes.length; i++) {
    const [suffix, size] = suffixes[i]
    if (abs < size) continue
    let text = formatScaled(n / size)
    let label = suffix
    if (Math.abs(Number(text)) >= 1000 && i > 0) {
      const [biggerLabel, biggerSize] = suffixes[i - 1]
      text = formatScaled(n / biggerSize)
      label = biggerLabel
    }
    return text + label
  }
  return String(n)
}

export function formatCost(n: number): string {
  const value = Number.isFinite(n) ? n : 0
  if (value <= 0) return "$0.00"
  const cents = Math.round(value * 100)
  if (cents === 0) return "<$0.01"
  return "$" + (cents / 100).toFixed(2)
}
