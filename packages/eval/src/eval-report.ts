// Renders the counterfactual comparison of policies (SPEC r2 §13) as markdown.
import type { Route } from '@sp-ai-workflow/core'
import { ROUTES, ROUTE_NAMES } from '@sp-ai-workflow/core'
import type { LoadedPolicy } from '@sp-ai-workflow/model-selector'
import { breakEvenRho, evaluateTask, score, type LabelledTask, type PolicyName, type TaskResult } from './counterfactual.ts'

export const POLICIES: PolicyName[] = ['always-opus', 'opusplan', 'always-sonnet', 'delegate-only', 'selector', 'selector-sonnet-session']
export const GRID = [1, 0.95, 0.9, 0.85, 0.8, 0.7]

const usd = (x: number): string => (Number.isFinite(x) ? `$${x.toFixed(2)}` : '—')
const rhoAll = (r: number) => ({ sonnet: r, haiku: r, scout: r })
const fmtRho = (x: number | null): string => (x === null ? 'never cheaper' : x <= 0.3 ? '≤0.30' : x.toFixed(2))

export const renderEval = (tasks: LabelledTask[], policy: LoadedPolicy, split: string): string => {
  const lines: string[] = []
  const excluded = tasks.filter(t => t.gold.success === null).length
  lines.push(
    `# Counterfactual evaluation · split ${split} · policy ${policy.id}`,
    '',
    `Tasks ${tasks.length} (${excluded} with unknown success excluded). Oracle routes from the accepted labels. Effort unchanged (not modelled).`,
    'ρ = success relative to Opus on the same task, applied to Sonnet, Haiku and downgraded subagents alike. Under every policy a failed attempt is redone on Opus (the work still has to get done), priced as a full Opus redo: by the advisor where the route has one, else by the person.',
    '',
    '## Cost per successful task',
    '',
    `| policy | ${GRID.map(r => `ρ=${r}`).join(' | ')} |`,
    `|---|${GRID.map(() => '---').join('|')}|`,
  )
  for (const p of POLICIES) lines.push(`| ${p} | ${GRID.map(r => usd(score(tasks, p, policy, rhoAll(r)).costPerSuccess)).join(' | ')} |`)

  lines.push(
    '',
    '## By route (ρ = 0.9) and break-even ρ* vs always-Opus',
    '',
    '| route | tasks | always-opus | always-sonnet | delegate-only | selector | sonnet-session | ρ* selector | ρ* sonnet-session |',
    '|---|---|---|---|---|---|---|---|---|',
  )
  for (const r of ROUTES as readonly Route[]) {
    const n = tasks.filter(t => t.gold.route === r && t.gold.success !== null).length
    if (!n) continue
    const at = (p: PolicyName) => usd(score(tasks, p, policy, rhoAll(0.9), r).costPerSuccess)
    lines.push(
      `| ${r} ${ROUTE_NAMES[r]} | ${n} | ${at('always-opus')} | ${at('always-sonnet')} | ${at('delegate-only')} | ${at('selector')} | ${at('selector-sonnet-session')} | ${fmtRho(breakEvenRho(tasks, 'selector', policy, r))} | ${fmtRho(breakEvenRho(tasks, 'selector-sonnet-session', policy, r))} |`,
    )
  }
  lines.push(`| **all** | | | | | | | ${fmtRho(breakEvenRho(tasks, 'selector', policy))} | ${fmtRho(breakEvenRho(tasks, 'selector-sonnet-session', policy))} |`)
  const ss = tasks.map(t => evaluateTask(t, 'selector-sonnet-session', policy, rhoAll(1))).filter((x): x is TaskResult => x !== null)
  lines.push(
    '',
    `Sonnet-session variant (ρ = 1): main opus ${ss.filter(r => r.main === 'opus').length}, sonnet ${ss.filter(r => r.main === 'sonnet').length}; step-ups to Opus that rewrite the context: ${ss.filter(r => r.switched).length}.`,
  )

  const res = tasks.map(t => evaluateTask(t, 'selector', policy, rhoAll(1))).filter((x): x is TaskResult => x !== null)
  const count = (f: (r: TaskResult) => boolean) => res.filter(f).length
  lines.push(
    '',
    '## What the selector chose (ρ = 1)',
    '',
    `- Main model: opus ${count(r => r.main === 'opus')}, sonnet ${count(r => r.main === 'sonnet')}, haiku ${count(r => r.main === 'haiku')}.`,
    `- Main-model switches paid (cache rewrite): ${count(r => r.switched)}. Tasks with downgraded subagents: ${count(r => r.downgradedSubagents)}.`,
  )
  return lines.join('\n') + '\n'
}
