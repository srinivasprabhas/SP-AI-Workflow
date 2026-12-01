import type { Usage } from './task-case.ts'

// List prices in USD per million tokens.
// Source: Claude Code 2.1.330 claude-api reference, model table cached 2026-11-03.
// Cache writes follow the standard multipliers (5-minute = 1.25x input, 1-hour = 2x input).
// Haiku 5.5's cache read price is not listed there; 0.1x input is assumed.
// The catalog (SPEC §18) will replace this table.
export type Price = { input: number; output: number; cacheRead: number }

export const PRICES: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
}

export const ALIASES: Record<string, string> = {
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
  fable: 'claude-fable-5-2',
}

export const resolveModel = (m: string): string => ALIASES[m] ?? m

/** Cost of a usage block at a model's list price; unknown models cost 0 and are reported by the caller. */
export const costOf = (model: string, u: Usage): number => {
  const p = PRICES[resolveModel(model)]
  if (!p) return 0
  const perM = 1_000_000
  return (
    (u.input * p.input +
      u.cacheWrite5m * p.input * 1.25 +
      u.cacheWrite1h * p.input * 2 +
      u.cacheRead * p.cacheRead +
      u.output * p.output) /
    perM
  )
}

export const knownModel = (model: string): boolean => resolveModel(model) in PRICES
