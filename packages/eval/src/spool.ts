// r4 M1: per-route success from the live outcome spool (SPEC §25.2–25.5).
// Reads the mod's spool rows, checks kept/reverted with git (24 h after a task), decides binary
// success per route, and reports per arm (shadow vs P0) with Wilson intervals and cost per success.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Step } from '@sp-ai-workflow/core'
import { costOf } from '@sp-ai-workflow/core'
import { wilson } from './stats.ts'

export type Kept = 'kept' | 'reverted' | 'discarded' | 'unknown'
export type SpoolRow = {
  id: string
  startedAt: string
  endedAt: string
  route: string | null
  confidence: number | null
  features: Record<string, unknown>
  events: { kind: string; detail: string; ts: string }[]
  editedFiles: string[]
  outcome: { success: boolean | null; testsPassed: boolean | null; kept: Kept; redoCount: number; escalated: boolean; keptCheckedAt?: string }
  steps: Step[]
  overrideTag: string | null
}

export const loadSpool = (dir: string): SpoolRow[] => {
  let files: string[] = []
  try {
    files = readdirSync(dir).filter(f => f.endsWith('.json'))
  } catch {
    return []
  }
  return files.map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as SpoolRow)
}

/** Runs git in the repo; returns stdout, or null when git fails. Injected so tests need no repo. */
export type Git = (args: string[]) => string | null

const DAY_MS = 24 * 3600 * 1000

/** §15.4 / §25.2: kept, reverted or discarded, decided only once the task is a day old. */
export const keptStatus = (row: SpoolRow, git: Git, now = Date.now()): Kept => {
  if (!row.editedFiles.length) return 'unknown'
  if (now - Date.parse(row.endedAt) < DAY_MS) return 'unknown'
  const files = row.editedFiles
  const log = git(['log', `--since=${row.startedAt}`, '--format=%H%x09%s', '--', ...files])
  if (log === null) return 'unknown'
  const commits = log.split('\n').filter(Boolean)
  if (commits.some(l => /\tRevert\b/i.test(l))) return 'reverted'
  if (commits.length) return 'kept'
  const status = git(['status', '--porcelain', '--', ...files])
  if (status === null) return 'unknown'
  return status.trim() === '' ? 'discarded' : 'unknown' // still uncommitted: not decided yet
}

const FRICTION = new Set(['retry', 'override', 'reask', 'escalation', 'revert'])

/** The route a row is analysed under: the classifier's logged route (gold labels don't exist for live rows yet). */
export const analysisRoute = (r: SpoolRow): string => String(r.features.classifierRoute || r.route || 'unknown')

/** §25.2 binary success; null = not decided yet (no verify run, change not yet a day old, …). */
export const routeSuccess = (r: SpoolRow): boolean | null => {
  const route = analysisRoute(r)
  const friction = r.events.filter(e => FRICTION.has(e.kind)).length
  const kept = r.outcome.kept
  const edited = r.editedFiles.length > 0
  if (route === 'R1') return friction > 0 || kept === 'reverted' ? false : edited ? (kept === 'kept' ? true : kept === 'discarded' ? false : null) : true
  if (friction > 0 || kept === 'reverted') return false
  if (route === 'R2') return true // no re-ask, override or escalation: the read-only task held
  if (edited && kept === 'discarded') return false
  const verified = r.outcome.testsPassed
  if (route === 'R5' && verified === null) return edited ? (kept === 'kept' ? true : null) : true
  if (verified === null) return null // R3/R4 need a verify or test run
  if (!verified) return false
  return edited ? (kept === 'kept' ? true : null) : true
}

export const rowCost = (r: SpoolRow): number => r.steps.reduce((a, s) => a + costOf(s.model, s.usage), 0)

export type Cell = { route: string; arm: string; n: number; decided: number; successes: number; ci: ReturnType<typeof wilson>; cost: number; costPerSuccess: number; friction: number; escalations: number }

export const summarizeSpool = (rows: SpoolRow[]): Cell[] => {
  const cells = new Map<string, SpoolRow[]>()
  for (const r of rows) {
    const key = `${String(r.features.arm || 'shadow')}|${analysisRoute(r)}`
    cells.set(key, [...(cells.get(key) ?? []), r])
  }
  return [...cells.entries()]
    .map(([key, rs]) => {
      const [arm, route] = key.split('|') as [string, string]
      const decided = rs.map(routeSuccess).filter((x): x is boolean => x !== null)
      const successes = decided.filter(Boolean).length
      const cost = rs.reduce((a, r) => a + rowCost(r), 0)
      return {
        route, arm, n: rs.length, decided: decided.length, successes, ci: wilson(successes, decided.length), cost,
        costPerSuccess: successes ? cost / successes : Infinity,
        friction: rs.filter(r => r.events.some(e => FRICTION.has(e.kind))).length,
        escalations: rs.filter(r => r.outcome.escalated).length,
      }
    })
    .sort((a, b) => a.arm.localeCompare(b.arm) || a.route.localeCompare(b.route))
}

/** Update each row's kept status in place (only rows a day old with edited files). Returns how many changed. */
export const runKeptCheck = (dir: string, git: Git, now = Date.now()): number => {
  let changed = 0
  for (const f of readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const path = join(dir, f)
    const row = JSON.parse(readFileSync(path, 'utf8')) as SpoolRow
    const kept = keptStatus(row, git, now)
    if (kept !== row.outcome.kept) {
      row.outcome = { ...row.outcome, kept, keptCheckedAt: new Date(now).toISOString() }
      if (kept === 'reverted' && !row.events.some(e => e.kind === 'revert')) row.events.push({ kind: 'revert', detail: 'revert commit after the task', ts: new Date(now).toISOString() })
      writeFileSync(path, JSON.stringify(row))
      changed++
    }
  }
  return changed
}

/** Success per route under Opus, as a reference for the P0 guard (historical labels, or shadow-arm rows). */
export type Reference = Record<string, { k: number; n: number; source: string }>

export type GuardFlag = { route: string; p0: number; reference: number; gapPp: number; n: number; source: string }

/**
 * §25 Q23 guard, report-only: flag a route where P0's success is more than `thresholdPp` points below
 * the Opus reference, once P0 has at least `minN` decided tasks there. It never switches anything back:
 * automatic rollback waits for the user's answer to Q23.
 */
export const p0Guard = (cells: Cell[], reference: Reference, thresholdPp = 10, minN = 30): GuardFlag[] =>
  cells
    .filter(c => c.arm === 'p0' && c.decided >= minN && reference[c.route] && reference[c.route]!.n > 0)
    .map(c => {
      const ref = reference[c.route]!
      const refP = ref.k / ref.n
      return { route: c.route, p0: c.ci.p, reference: refP, gapPp: Math.round((refP - c.ci.p) * 100), n: c.decided, source: ref.source }
    })
    .filter(f => f.gapPp > thresholdPp)

export const renderSpoolReport = (cells: Cell[], generatedAt: string, flags: GuardFlag[] = [], guardNote = ''): string => {
  const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(0)}%` : '—')
  const usd = (x: number) => (Number.isFinite(x) ? `$${x.toFixed(2)}` : '—')
  return [
    `# Per-route success from the live spool (SPEC §25)`,
    '',
    `Generated ${generatedAt}. Success is binary per §25.2; "decided" excludes tasks still waiting on a verify run or the 24 h kept check. Intervals are Wilson 95%. Costs are list-price equivalents.`,
    '',
    '| arm | route | tasks | decided | success | 95% CI | friction | escalations | cost per success |',
    '|---|---|---|---|---|---|---|---|---|',
    ...cells.map(c => `| ${c.arm} | ${c.route} | ${c.n} | ${c.decided} | ${pct(c.ci.p)} | ${pct(c.ci.lo)}–${pct(c.ci.hi)} | ${c.friction} | ${c.escalations} | ${usd(c.costPerSuccess)} |`),
    '',
    'A route needs n ≥ 30 decided tasks before any decision (§25.5). With fewer, read the interval, not the point estimate.',
    '',
    '## P0 guard (report-only)',
    '',
    guardNote,
    flags.length
      ? flags.map(f => `- **${f.route}: P0 ${(100 * f.p0).toFixed(0)}% vs Opus reference ${(100 * f.reference).toFixed(0)}% (${f.source}), ${f.gapPp} pp lower, n = ${f.n}.** Decide whether to send this route back to Opus (set \`mode: shadow\` to stop P0 entirely).`).join('\n')
      : '- No route is more than 10 points below its Opus reference with n ≥ 30 decided P0 tasks.',
  ].join('\n') + '\n'
}
