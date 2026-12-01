// Usage report (SPEC r2 §16.1): where today's usage goes, before any rule exists.
import type { Step } from '@sp-ai-workflow/core'
import { costOf } from '@sp-ai-workflow/core'
import type { MinedTask } from './mine.ts'

const q = (xs: number[], p: number): number => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]!
}
const pct = (a: number, b: number): string => (b ? `${((100 * a) / b).toFixed(1)}%` : '—')
const usd = (x: number): string => `$${x.toFixed(2)}`
const k = (x: number): string => (x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : `${x}`)

/** What a step mostly did: read-only, edit, test, orchestration, or answer (no tools). */
export const stepKind = (
  s: Step,
): 'read-only' | 'edit' | 'test' | 'run' | 'mcp' | 'git' | 'orchestrate' | 'answer' | 'other' => {
  if (!s.tools.length) return 'answer'
  if (s.tools.includes('edit')) return 'edit'
  if (s.tools.includes('test')) return 'test'
  if (s.tools.every(t => t === 'read' || t === 'web')) return 'read-only'
  if (s.tools.every(t => t === 'orchestrate')) return 'orchestrate'
  if (s.tools.includes('run')) return 'run' // scripts and commands with unknown effect
  if (s.tools.includes('mcp')) return 'mcp'
  if (s.tools.includes('git')) return 'git'
  return 'other'
}

export type UsageSummary = ReturnType<typeof summarize>

export const summarize = (tasks: MinedTask[]) => {
  const steps = tasks.flatMap(t => t.steps.map(s => ({ s, t })))
  const total = steps.reduce((a, { s }) => a + costOf(s.model, s.usage), 0)
  const by = <K extends string>(f: (s: Step) => K) => {
    const m = new Map<K, { calls: number; cost: number }>()
    for (const { s } of steps) {
      const key = f(s)
      const v = m.get(key) ?? { calls: 0, cost: 0 }
      v.calls++
      v.cost += costOf(s.model, s.usage)
      m.set(key, v)
    }
    return [...m.entries()].sort((a, b) => b[1].cost - a[1].cost)
  }
  const promptSide = steps.reduce(
    (a, { s }) => {
      a.read += s.usage.cacheRead
      a.all += s.usage.input + s.usage.cacheRead + s.usage.cacheWrite5m + s.usage.cacheWrite1h
      a.write += s.usage.cacheWrite5m + s.usage.cacheWrite1h
      return a
    },
    { read: 0, write: 0, all: 0 },
  )
  const costParts = steps.reduce(
    (a, { s }) => {
      const z = { ...s.usage, input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }
      a.output += costOf(s.model, { ...z, output: s.usage.output })
      a.cacheRead += costOf(s.model, { ...z, cacheRead: s.usage.cacheRead })
      a.cacheWrite += costOf(s.model, { ...z, cacheWrite5m: s.usage.cacheWrite5m, cacheWrite1h: s.usage.cacheWrite1h })
      a.input += costOf(s.model, { ...z, input: s.usage.input })
      return a
    },
    { output: 0, cacheRead: 0, cacheWrite: 0, input: 0 },
  )
  const ctx = tasks.map(t => Number(t.features.contextAtStart))
  return {
    sessions: new Set(tasks.map(t => `${t.project}/${t.sessionId}`)).size,
    tasks: tasks.length,
    calls: steps.length,
    mainCalls: steps.filter(x => !x.s.agentId).length,
    subCalls: steps.filter(x => x.s.agentId).length,
    total,
    costParts,
    byModel: by(s => s.model),
    byEffort: by(s => s.effort ?? 'unset'),
    byKind: by(s => `${s.agentId ? 'sub' : 'main'}:${stepKind(s)}`),
    byPlan: by(s => (s.planMode ? 'plan-mode' : 'normal')),
    cacheHit: promptSide.read / (promptSide.all || 1),
    cacheWriteShare: promptSide.write / (promptSide.all || 1),
    turnsPerTask: { p50: q(tasks.map(t => Number(t.features.turns)), 0.5), p90: q(tasks.map(t => Number(t.features.turns)), 0.9) },
    callsPerTask: { p50: q(tasks.map(t => t.steps.length), 0.5), p90: q(tasks.map(t => t.steps.length), 0.9) },
    costPerTask: { p50: q(tasks.map(t => t.costUsdList), 0.5), p90: q(tasks.map(t => t.costUsdList), 0.9), max: q(tasks.map(t => t.costUsdList), 1) },
    ctxAtStart: { p10: q(ctx, 0.1), p50: q(ctx, 0.5), p90: q(ctx, 0.9) },
    prefix: { p10: q(tasks.map(t => Number(t.features.sessionPrefix)), 0.1), p50: q(tasks.map(t => Number(t.features.sessionPrefix)), 0.5), p90: q(tasks.map(t => Number(t.features.sessionPrefix)), 0.9) },
    conv: { p50: q(tasks.map(t => Number(t.features.convAtStart)), 0.5), p90: q(tasks.map(t => Number(t.features.convAtStart)), 0.9) },
    // Break-even feasibility: under 10k tokens of conversation beyond the session's own prefix.
    smallStartShare: tasks.filter(t => Number(t.features.convAtStart) < 10_000).length / (tasks.length || 1),
    // Cost of re-reading the session prefix on every request (prefix tokens × cache-read price, summed over calls).
    prefixReadCost: tasks.reduce((a, t) => a + t.steps.filter(s => !s.agentId).length * Number(t.features.sessionPrefix) * 0.2 / 1e6, 0),
    startReasons: tasks.reduce<Record<string, number>>((a, t) => ((a[String(t.features.startReason)] = (a[String(t.features.startReason)] ?? 0) + 1), a), {}),
    redoTasks: tasks.filter(t => t.outcome.redoCount > 0).length,
    testedTasks: tasks.filter(t => Number(t.features.testRuns) > 0).length,
    failingTestTasks: tasks.filter(t => Number(t.features.testFailures) > 0).length,
    byProject: [...tasks.reduce((m, t) => {
      const v = m.get(t.project) ?? { tasks: 0, cost: 0 }
      v.tasks++; v.cost += t.costUsdList; m.set(t.project, v); return m
    }, new Map<string, { tasks: number; cost: number }>())].sort((a, b) => b[1].cost - a[1].cost),
  }
}

export const renderReport = (s: UsageSummary, generatedAt: string): string => {
  const table = (rows: [string, { calls: number; cost: number }][]) =>
    ['| | calls | cost (list) | share |', '|---|---|---|---|',
      ...rows.map(([key, v]) => `| ${key} | ${v.calls} | ${usd(v.cost)} | ${pct(v.cost, s.total)} |`)].join('\n')
  return `# Usage report: where today's usage goes

Generated ${generatedAt} from \`~/.claude/projects\` (read-only). Costs are list-price equivalents, not what the Max plan bills.

## Totals
- Sessions **${s.sessions}**, tasks **${s.tasks}**, API calls **${s.calls}** (main ${s.mainCalls}, subagents ${s.subCalls}).
- Total list-price equivalent **${usd(s.total)}**:
  - output ${usd(s.costParts.output)} (${pct(s.costParts.output, s.total)});
  - cache writes ${usd(s.costParts.cacheWrite)} (${pct(s.costParts.cacheWrite, s.total)});
  - cache reads ${usd(s.costParts.cacheRead)} (${pct(s.costParts.cacheRead, s.total)});
  - uncached input ${usd(s.costParts.input)}.
- **Cache hit rate** (cache read ÷ all prompt-side tokens): **${pct(s.cacheHit, 1)}**; cache writes ${pct(s.cacheWriteShare, 1)}.

## By model
${table(s.byModel)}

## By effort
${table(s.byEffort)}

## Reading vs editing (what each request's tools did)
${table(s.byKind)}

## Plan mode
${table(s.byPlan)}

## Task shape
- Turns per task: p50 ${s.turnsPerTask.p50}, p90 ${s.turnsPerTask.p90}.
- API calls per task: p50 ${s.callsPerTask.p50}, p90 ${s.callsPerTask.p90}.
- Cost per task: p50 ${usd(s.costPerTask.p50)}, p90 ${usd(s.costPerTask.p90)}, max ${usd(s.costPerTask.max)}.
- Context at task start (tokens): p10 ${k(s.ctxAtStart.p10)}, p50 ${k(s.ctxAtStart.p50)}, p90 ${k(s.ctxAtStart.p90)}.
  - The session's own prefix (first request: system prompt, tools, memory) is p10 ${k(s.prefix.p10)}, p50 ${k(s.prefix.p50)}, p90 ${k(s.prefix.p90)}.
  - The conversation carried in beyond it is p50 ${k(s.conv.p50)}, p90 ${k(s.conv.p90)}.
  - **${pct(s.smallStartShare, 1)}** of tasks start with under 10k of conversation. Those are where the break-even rule allows a cheap main-model choice.
- Re-reading the session prefix on every main request costs about **${usd(s.prefixReadCost)}** (${pct(s.prefixReadCost, s.total)} of the total), at the Opus cache-read price.
- Task starts: ${Object.entries(s.startReasons).map(([r, n]) => `${r} ${n}`).join(', ')}.
- Tasks with tests run: ${s.testedTasks}; with a failing test run: ${s.failingTestTasks}; with a redo-style follow-up: ${s.redoTasks}.

## By project
| project | tasks | cost |
|---|---|---|
${s.byProject.map(([p, v]) => `| ${p} | ${v.tasks} | ${usd(v.cost)} |`).join('\n')}
`
}
