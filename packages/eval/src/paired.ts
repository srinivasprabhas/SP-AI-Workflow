// r4 M4: a small, capped, paired Sonnet-vs-Opus eval on fixture tasks (SPEC §25.4).
// Each task runs once per model in a throwaway copy, and is judged by its verify command
// (tests, or a deterministic answer check), never by an LLM. Live runs need an explicit
// budget; the default is a dry run that only prints the plan and its estimated cost.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mcnemarExact, wilson } from './stats.ts'

export type PairedTask = { id: string; route: string; dir: string; prompt: string; verify: string; readOnly?: boolean; referenceAnswer?: string }
export type Model = 'opus' | 'sonnet'
export type RunResult = { passed: boolean; costUsd: number; error?: string; answer?: string }
/** Runs one task on one model in `workdir` and reports whether its verify command passed. */
export type Executor = (task: PairedTask, model: Model, workdir: string) => Promise<RunResult>

export const loadTasks = (file: string): { base: string; tasks: PairedTask[] } => {
  const doc = JSON.parse(readFileSync(file, 'utf8')) as { tasks: PairedTask[] }
  return { base: resolve(file, '..'), tasks: doc.tasks }
}

/** Plan-time estimate: $1–2 per pair (SPEC §25.6), so a budget can be stated before anything runs. */
export const estimate = (pairs: number) => ({ lowUsd: pairs * 1, highUsd: pairs * 2 })

export type PairOutcome = { task: PairedTask; opus: RunResult; sonnet: RunResult }
export type PairedRun = { outcomes: PairOutcome[]; spentUsd: number; stoppedAtBudget: boolean; skipped: string[] }

/**
 * Runs each task on Opus then Sonnet, each in a fresh copy of its fixture. Stops before starting
 * a pair once the spend reaches the budget, so the cap is never exceeded by more than one pair.
 */
export const runPaired = async (base: string, tasks: PairedTask[], exec: Executor, budgetUsd: number, scratch = tmpdir()): Promise<PairedRun> => {
  const outcomes: PairOutcome[] = []
  let spent = 0
  const skipped: string[] = []
  for (const task of tasks) {
    if (spent >= budgetUsd) {
      skipped.push(task.id)
      continue
    }
    const run = async (model: Model): Promise<RunResult> => {
      const dir = mkdtempSync(join(scratch, `paired-${task.id}-${model}-`))
      try {
        cpSync(join(base, task.dir), dir, { recursive: true, filter: src => !src.includes(`${task.dir}/.solution`) })
        return await exec(task, model, dir)
      } catch (err) {
        return { passed: false, costUsd: 0, error: String((err as Error).message ?? err) }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    const opus = await run('opus')
    spent += opus.costUsd
    const sonnet = await run('sonnet')
    spent += sonnet.costUsd
    outcomes.push({ task, opus, sonnet })
  }
  return { outcomes, spentUsd: spent, stoppedAtBudget: skipped.length > 0, skipped }
}

/** Runs the task's verify command in `dir`; exit code 0 is a pass. */
export const verifyIn = (dir: string, command: string): boolean => spawnSync('sh', ['-c', command], { cwd: dir, stdio: 'ignore' }).status === 0

/**
 * The live executor: `claude -p` in the throwaway copy, then the verify command. Only used with
 * `--run`. Edits are allowed inside the copy alone; read-only tasks get read tools only.
 */
export const claudeCliExecutor: Executor = async (task, model, dir) => {
  execFileSync('git', ['init', '-q'], { cwd: dir })
  const tools = task.readOnly ? 'Read,Grep,Glob' : 'Read,Grep,Glob,Edit,Write,Bash(node:*)'
  const out = spawnSync(
    'claude',
    ['-p', task.prompt, '--model', model, '--output-format', 'json', '--permission-mode', 'acceptEdits', '--allowedTools', tools],
    { cwd: dir, encoding: 'utf8', timeout: 15 * 60 * 1000, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let costUsd = 0
  let answer = ''
  try {
    const res = JSON.parse(out.stdout) as { result?: string; total_cost_usd?: number; modelUsage?: Record<string, { costUSD?: number }> }
    answer = res.result ?? ''
    costUsd = res.total_cost_usd ?? Object.values(res.modelUsage ?? {}).reduce((a, m) => a + (m.costUSD ?? 0), 0)
  } catch {
    return { passed: false, costUsd: 0, error: `claude -p produced no JSON (exit ${out.status})` }
  }
  mkdirSync(join(dir, '.paired'), { recursive: true })
  writeFileSync(join(dir, '.paired', 'answer.txt'), answer)
  return { passed: verifyIn(dir, task.verify), costUsd, answer: task.readOnly ? answer.slice(0, 2000) : undefined }
}

export const renderPaired = (run: PairedRun, budgetUsd: number): string => {
  const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(0)}%` : '—')
  const routes = [...new Set(run.outcomes.map(o => o.task.route))].sort()
  const lines = [
    '# Paired eval: Sonnet vs Opus (SPEC §25.4)',
    '',
    `Spent **$${run.spentUsd.toFixed(2)}** of a **$${budgetUsd.toFixed(2)}** budget (list-price equivalent).${run.stoppedAtBudget ? ` Stopped at the budget; skipped: ${run.skipped.join(', ')}.` : ''}`,
    'Judged by each task\'s verify command, never an LLM. With 8 pairs per route the intervals are wide (about ±0.3): read direction, not size.',
    '',
    '| route | pairs | both pass | only Opus | only Sonnet | neither | Opus success (95% CI) | Sonnet success (95% CI) | ρ = Sonnet/Opus | McNemar p |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const r of [...routes, 'all']) {
    const os = run.outcomes.filter(o => r === 'all' || o.task.route === r)
    const both = os.filter(o => o.opus.passed && o.sonnet.passed).length
    const onlyO = os.filter(o => o.opus.passed && !o.sonnet.passed).length
    const onlyS = os.filter(o => !o.opus.passed && o.sonnet.passed).length
    const neither = os.length - both - onlyO - onlyS
    const wo = wilson(both + onlyO, os.length)
    const ws = wilson(both + onlyS, os.length)
    lines.push(`| ${r} | ${os.length} | ${both} | ${onlyO} | ${onlyS} | ${neither} | ${pct(wo.p)} (${pct(wo.lo)}–${pct(wo.hi)}) | ${pct(ws.p)} (${pct(ws.lo)}–${pct(ws.hi)}) | ${wo.p ? (ws.p / wo.p).toFixed(2) : '—'} | ${mcnemarExact(onlyO, onlyS).toFixed(3)} |`)
  }
  const errors = run.outcomes.flatMap(o => [o.opus, o.sonnet].filter(x => x.error).map(x => `${o.task.id}: ${x.error}`))
  if (errors.length) lines.push('', '**Run errors** (counted as failures):', ...errors.map(e => `- ${e}`))
  return lines.join('\n') + '\n'
}
