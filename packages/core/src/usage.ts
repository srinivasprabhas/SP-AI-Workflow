// Usage normalisation: null means "not reported", never 0; totals carry a `partial` flag.
//
// Adapted from Harnest, src/usage.mjs (summarizeUsage / addUsageToTotals), local HEAD c08dc5e.
// MIT License, Copyright (c) 2026 Harsha Nanda. See README "Credits".
// Changes: TypeScript; Anthropic shape only (other providers arrive with the spawning block);
// cache writes are split by TTL, and thinking tokens are kept, for this project's cost model.

import type { Usage } from './task-case.ts'

/** One request's usage as reported. A null field was not reported by the provider. */
export type ReportedUsage = {
  input: number | null // uncached input (Anthropic reports it exclusive of cache tokens)
  output: number | null
  cacheRead: number | null
  cacheWrite5m: number | null
  cacheWrite1h: number | null
  thinking: number | null
  inputSemantics: 'exclusive' | 'inclusive' | null
}

export type UsageTotals = Usage & {
  reportedAttempts: number
  unreportedAttempts: number
  /** True when any attempt, or any field of one, was unreported: the sums are a lower bound. */
  partial: boolean
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Normalise an Anthropic `usage` object. Returns null when nothing usable was reported. */
export const normalizeAnthropicUsage = (raw: unknown): ReportedUsage | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const u = raw as Record<string, any>
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null
  const write = num(u.cache_creation_input_tokens)
  const w1h = num(cc?.ephemeral_1h_input_tokens)
  const w5m = num(cc?.ephemeral_5m_input_tokens) ?? (write !== null ? Math.max(0, write - (w1h ?? 0)) : null)
  const input = num(u.input_tokens)
  const r: ReportedUsage = {
    input,
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite5m: w5m,
    cacheWrite1h: w1h ?? (write !== null ? 0 : null),
    thinking: num(u.output_tokens_details?.thinking_tokens),
    inputSemantics: input === null ? null : 'exclusive',
  }
  return hasValues(r) ? r : null
}

const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h', 'thinking'] as const
// Thinking tokens are a detail of output; their absence doesn't make a total partial.
const REQUIRED = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const

export const hasValues = (r: ReportedUsage | null): boolean => Boolean(r) && FIELDS.some(k => r![k] !== null)

/** Numbers for arithmetic (cost); unreported fields count as 0 here, and `partial` records that. */
export const toUsage = (r: ReportedUsage | null): Usage => ({
  input: r?.input ?? 0,
  output: r?.output ?? 0,
  cacheRead: r?.cacheRead ?? 0,
  cacheWrite5m: r?.cacheWrite5m ?? 0,
  cacheWrite1h: r?.cacheWrite1h ?? 0,
  thinking: r?.thinking ?? 0,
})

export const emptyTotals = (): UsageTotals => ({
  input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0,
  reportedAttempts: 0, unreportedAttempts: 0, partial: false,
})

export const addToTotals = (t: UsageTotals, r: ReportedUsage | null): UsageTotals => {
  if (!hasValues(r)) return { ...t, unreportedAttempts: t.unreportedAttempts + 1, partial: true }
  const next = { ...t, reportedAttempts: t.reportedAttempts + 1 }
  for (const k of FIELDS) next[k] += r![k] ?? 0
  if (REQUIRED.some(k => r![k] === null)) next.partial = true
  return next
}
