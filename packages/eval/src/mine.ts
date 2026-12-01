// Mine ~/.claude/projects into TaskCase rows (source: 'transcript'). Read-only on the input.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Step, TaskCase, ToolCategory } from '@sp-ai-workflow/core'
import { addToTotals, costOf, emptyTotals, toUsage, type UsageTotals } from '@sp-ai-workflow/core'
import { segment, type Segment } from './segment.ts'
import { parseLines, type ApiCall } from './transcript.ts'

export type MineOptions = {
  root: string
  /** Project folder names to skip (e.g. this tool's own scratch runs). */
  exclude?: (projectDir: string) => boolean
}

export type MinedTask = TaskCase & {
  project: string
  /** Material for labelling: never leaves the machine (kept in .local-data). */
  material: {
    prompts: { origin: string; text: string }[]
    lastText: string
    filesEdited: string[]
    toolCounts: Partial<Record<ToolCategory, number>>
    testRuns: number
    testFailures: number
    toolErrors: number
  }
}

const readLines = (file: string): string[] => readFileSync(file, 'utf8').split('\n')

/** The opening prompt identifies a task: its timestamp plus the start of its text. */
export const taskKey = (p: { ts: string; text: string }): string => `${p.ts}|${p.text.slice(0, 200)}`

export const projectSlug = (dir: string): string =>
  dir.replace(/^-Users-[^-]+-/, '').replace(/^Desktop-/, '') || dir

const toStep = (c: ApiCall): Step => ({
  ts: c.ts,
  agentId: c.agentId,
  model: c.model,
  effort: c.effort,
  planMode: c.planMode,
  usage: toUsage(c.usage),
  usageReported: c.usage !== null,
  stopReason: c.stopReason,
  tools: [...new Set(c.tools.map(t => t.category))],
})

/** Context size the first main request of a task carried (prompt-side tokens). */
export const contextAtStart = (seg: Segment): number => {
  const first = seg.turns.flatMap(t => t.calls)[0]
  if (!first) return 0
  const u = toUsage(first.usage)
  return u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h
}

export const buildTask = (project: string, sessionId: string, seg: Segment, sessionPrefix = 0): MinedTask => {
  const mainCalls = seg.turns.flatMap(t => t.calls)
  const all = [...mainCalls, ...seg.subagentCalls]
  let usage: UsageTotals = emptyTotals()
  let cost = 0
  const toolCounts: Partial<Record<ToolCategory, number>> = {}
  const files = new Set<string>()
  let testRuns = 0
  let testFailures = 0
  let toolErrors = 0
  for (const c of all) {
    usage = addToTotals(usage, c.usage)
    cost += costOf(c.model, toUsage(c.usage))
    for (const t of c.tools) {
      toolCounts[t.category] = (toolCounts[t.category] ?? 0) + 1
      if (t.file) files.add(t.file)
      if (t.category === 'test') {
        testRuns++
        if (t.isError) testFailures++
      }
      if (t.isError) toolErrors++
    }
  }
  const lastTest = [...all].reverse().flatMap(c => [...c.tools].reverse()).find(t => t.category === 'test')
  const first = seg.turns[0]!.prompt
  const lastTurn = seg.turns.at(-1)!
  const endedAt = (all.at(-1) ?? { ts: lastTurn.prompt.ts }).ts
  const humanRedo = seg.turns.slice(1).filter(t => t.prompt.origin === 'human' &&
    /\b(still|again|doesn'?t work|didn'?t work|wrong|not working|broken|revert|undo)\b/i.test(t.prompt.text)).length
  // Stable across segmentation changes: keyed on the task's opening prompt, not its position.
  const id = createHash('sha256').update(`${project}/${sessionId}/${taskKey(first)}`).digest('hex').slice(0, 16)

  return {
    id,
    source: 'transcript',
    policyVersion: null,
    sessionId,
    repoId: project,
    project,
    startedAt: first.ts,
    endedAt,
    promptExcerpt: first.text.slice(0, 300),
    features: {
      startReason: seg.startReason,
      turns: seg.turns.length,
      humanTurns: seg.turns.filter(t => t.prompt.origin === 'human').length,
      mainCalls: mainCalls.length,
      subagentCalls: seg.subagentCalls.length,
      subagents: new Set(seg.subagentCalls.map(c => c.agentId)).size,
      contextAtStart: contextAtStart(seg),
      // Conversation carried into the task beyond the session's first request (≈ system + tools prefix).
      convAtStart: Math.max(0, contextAtStart(seg) - sessionPrefix),
      sessionPrefix,
      filesEdited: files.size,
      testRuns,
      testFailures,
      toolErrors,
      planModeCalls: all.filter(c => c.planMode).length,
      promptWords: (first.text.match(/\S+/g) ?? []).length,
    },
    label: null, scope: null, risk: null, clarity: null, route: null, routeBy: null,
    confidence: null, decision: null, gold: null,
    outcome: {
      success: null,
      testsPassed: lastTest ? !lastTest.isError : null,
      kept: 'unknown',
      redoCount: humanRedo,
      escalated: false,
    },
    costUsdList: cost,
    usage,
    steps: all.map(toStep),
    material: {
      prompts: seg.turns.map(t => ({ origin: t.prompt.origin, text: t.prompt.text })),
      lastText: [...mainCalls].reverse().find(c => c.text)?.text ?? '',
      filesEdited: [...files].map(f => basename(f)),
      toolCounts,
      testRuns,
      testFailures,
      toolErrors,
    },
  }
}

export type SessionFiles = { project: string; sessionId: string; main: string; subagents: string[] }

export const listSessions = (opts: MineOptions): SessionFiles[] => {
  const out: SessionFiles[] = []
  for (const dir of readdirSync(opts.root)) {
    const pdir = join(opts.root, dir)
    if (!statSync(pdir).isDirectory() || opts.exclude?.(dir)) continue
    for (const f of readdirSync(pdir)) {
      if (!f.endsWith('.jsonl')) continue
      const sessionId = f.slice(0, -'.jsonl'.length)
      const subDir = join(pdir, sessionId, 'subagents')
      const subagents = existsSync(subDir)
        ? readdirSync(subDir).filter(s => s.endsWith('.jsonl')).map(s => join(subDir, s))
        : []
      out.push({ project: projectSlug(dir), sessionId, main: join(pdir, f), subagents })
    }
  }
  return out
}

/**
 * Forked or resumed sessions copy earlier history into a new transcript file. `seen` carries
 * API message ids and task-opening prompts across sessions, so copied calls and tasks count once.
 */
export type Seen = { calls: Set<string>; prompts: Set<string> }

export const mineSession = (s: SessionFiles, seen: Seen = { calls: new Set(), prompts: new Set() }): MinedTask[] => {
  const main = parseLines(readLines(s.main))
  const sub = s.subagents.flatMap(f => {
    const agentId = basename(f).replace(/^agent-|\.jsonl$/g, '')
    return parseLines(readLines(f), agentId).filter((e): e is ApiCall => e.kind === 'call')
  })
  const segs = segment(main, sub)
  const prefix = segs.length ? contextAtStart(segs[0]!) : 0
  const fresh = (c: ApiCall): boolean => {
    const key = `${c.agentId ?? 'main'}:${c.id}`
    if (seen.calls.has(key)) return false
    seen.calls.add(key)
    return true
  }
  const out: MinedTask[] = []
  for (const seg of segs) {
    const first = seg.turns[0]!.prompt
    const key = taskKey(first)
    const isCopy = seen.prompts.has(key)
    seen.prompts.add(key)
    const turns = seg.turns.map(t => ({ ...t, calls: t.calls.filter(fresh) }))
    const subagentCalls = seg.subagentCalls.filter(fresh)
    if (isCopy) continue
    if (!turns.some(t => t.calls.length) && !subagentCalls.length) continue
    out.push(buildTask(s.project, s.sessionId, { ...seg, turns, subagentCalls }, prefix))
  }
  return out
}

/** Oldest transcript first, so an original keeps its calls and a later fork's copy is dropped. */
export const mine = (opts: MineOptions): MinedTask[] => {
  const seen: Seen = { calls: new Set(), prompts: new Set() }
  return listSessions(opts)
    .map(sess => ({ sess, t: statSync(sess.main).birthtimeMs || statSync(sess.main).mtimeMs }))
    .sort((a, b) => a.t - b.t)
    .flatMap(({ sess }) => mineSession(sess, seen))
}
