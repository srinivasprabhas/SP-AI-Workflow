import { describe, expect, test } from 'vitest'
import { keptStatus, routeSuccess, summarizeSpool, type SpoolRow } from '../src/spool.ts'
import { mcnemarExact, twoProportionP, wilson } from '../src/stats.ts'

describe('stats', () => {
  test('Wilson interval matches the textbook value for 8/10', () => {
    const w = wilson(8, 10)
    expect(w.lo).toBeCloseTo(0.4902, 3)
    expect(w.hi).toBeCloseTo(0.9433, 3)
  })
  test('exact McNemar: 0 vs 6 discordant pairs is significant, 3 vs 3 is not', () => {
    expect(mcnemarExact(0, 6)).toBeCloseTo(0.03125, 5)
    expect(mcnemarExact(3, 3)).toBe(1)
  })
  test('two-proportion test: 27/30 vs 18/30 differ; 27/30 vs 26/30 do not', () => {
    expect(twoProportionP(27, 30, 18, 30)).toBeLessThan(0.05)
    expect(twoProportionP(27, 30, 26, 30)).toBeGreaterThan(0.5)
  })
})

const DAY = 24 * 3600 * 1000
const NOW = Date.parse('2026-12-10T12:00:00Z')
const row = (over: Partial<SpoolRow> & { route?: string; arm?: string } = {}): SpoolRow => ({
  id: 'r', startedAt: '2026-12-08T10:00:00Z', endedAt: '2026-12-08T10:30:00Z', route: over.route ?? 'R5', confidence: 0.9,
  features: { classifierRoute: over.route ?? 'R5', arm: over.arm ?? 'p0' },
  events: [], editedFiles: ['src/a.ts'],
  outcome: { success: null, testsPassed: true, kept: 'kept', redoCount: 0, escalated: false },
  steps: [{ ts: '', model: 'claude-sonnet-5-5', planMode: false, usageReported: true, tools: [], usage: { input: 0, output: 1000, cacheRead: 100_000, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0 } }],
  overrideTag: null, ...over,
})

describe('kept check (read-only git, injected)', () => {
  const git = (log: string, status = '') => (args: string[]) => (args[0] === 'log' ? log : status)
  test('waits a day before deciding', () => {
    expect(keptStatus(row({ endedAt: new Date(NOW - 3600_000).toISOString() }), git('h\tfix'), NOW)).toBe('unknown')
  })
  test.each([
    ['h1\tfix the button', '', 'kept'],
    ['h1\tfix the button\nh2\tRevert "fix the button"', '', 'reverted'],
    ['', '', 'discarded'],
    ['', ' M src/a.ts', 'unknown'],
  ])('log %j, status %j → %s', (log, status, kept) => expect(keptStatus(row(), git(log, status), NOW)).toBe(kept))
  test('a task with no edits has nothing to keep', () => expect(keptStatus(row({ editedFiles: [] }), git(''), NOW)).toBe('unknown'))
})

describe('binary success per route (§25.2)', () => {
  test.each([
    [{}, true],
    [{ events: [{ kind: 'reask', detail: '', ts: '' }] }, false],
    [{ outcome: { success: null, testsPassed: false, kept: 'kept' as const, redoCount: 0, escalated: false } }, false],
    [{ outcome: { success: null, testsPassed: true, kept: 'unknown' as const, redoCount: 0, escalated: false } }, null],
    [{ route: 'R4', outcome: { success: null, testsPassed: null, kept: 'kept' as const, redoCount: 0, escalated: false } }, null],
    [{ route: 'R2', editedFiles: [], outcome: { success: null, testsPassed: null, kept: 'unknown' as const, redoCount: 0, escalated: false } }, true],
    [{ route: 'R2', editedFiles: [], events: [{ kind: 'override', detail: 'opus', ts: '' }] }, false],
  ])('%j → %s', (over, expected) => expect(routeSuccess(row(over as never))).toBe(expected))
  test('escalation-would (shadow) and risky-path notes are not friction', () => {
    expect(routeSuccess(row({ events: [{ kind: 'escalation-would', detail: '', ts: '' }, { kind: 'risky-path', detail: '', ts: '' }] }))).toBe(true)
  })
})

test('summary per arm and route, with cost per success', () => {
  const cells = summarizeSpool([row(), row({ id: 'b', events: [{ kind: 'retry', detail: '', ts: '' }] }), row({ id: 'c', arm: 'shadow', route: 'R2', editedFiles: [] })])
  const p0 = cells.find(c => c.arm === 'p0' && c.route === 'R5')!
  expect(p0).toMatchObject({ n: 2, decided: 2, successes: 1, friction: 1 })
  // Each row: 100k × $0.10 + 1k × $10 per M on Sonnet = $0.02; two rows over one success.
  expect(p0.costPerSuccess).toBeCloseTo(0.04, 6)
  expect(cells.find(c => c.arm === 'shadow')?.route).toBe('R2')
})

import { p0Guard } from '../src/spool.ts'
test('P0 guard flags a route >10 points below its Opus reference only with n ≥ 30', () => {
  const cell = (decided: number, successes: number) => ({ route: 'R4', arm: 'p0', n: decided, decided, successes, ci: { p: successes / decided, lo: 0, hi: 1 }, cost: 0, costPerSuccess: 0, friction: 0, escalations: 0 })
  const ref = { R4: { k: 19, n: 20, source: 'historical labels, optimistic' } }
  expect(p0Guard([cell(30, 24)], ref)).toEqual([{ route: 'R4', p0: 0.8, reference: 0.95, gapPp: 15, n: 30, source: 'historical labels, optimistic' }])
  expect(p0Guard([cell(29, 20)], ref)).toEqual([]) // not enough data yet
  expect(p0Guard([cell(30, 27)], ref)).toEqual([]) // within 10 points
})
