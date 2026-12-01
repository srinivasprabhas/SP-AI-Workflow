// Step 3: the rules classifier and probe, scored against the accepted labels (SPEC r2 §8, §13).
import type { Route } from '@sp-ai-workflow/core'
import { ROUTES } from '@sp-ai-workflow/core'
import { classifyPrompt, probe, UNSURE, type LoadedPolicy, type Prediction } from '@sp-ai-workflow/model-selector'
import { score, type EvalOptions, type LabelledTask, type PolicyName } from './counterfactual.ts'
import { GRID } from './eval-report.ts'

/** Probe signals from the task's first two main-loop requests, as the live adapter would see them. */
export const probeSignals = (t: LabelledTask) => {
  const first = t.steps.filter(s => !s.agentId).slice(0, 2)
  return { tools: [...new Set(first.flatMap(s => s.tools))], toolErrors: 0, readCount: first.filter(s => s.tools.includes('read')).length }
}

export const predict = (t: LabelledTask, withProbe: boolean): Prediction => {
  const p = classifyPrompt(t.material.prompts[0]?.text ?? '')
  return withProbe ? probe(p, probeSignals(t)) : p
}

/** Unsure falls to R1 (Opus) exactly as the policy's confidence floor does. */
export const predictedRoute = (p: Prediction): Route | 'unsure' => (p.confidence < UNSURE ? 'unsure' : p.route)

// Cheapest to most capable main loop, for telling under-routing (risky) from over-routing (wasteful).
const STRENGTH: Record<Route | 'unsure', number> = { R2: 0, R5: 1, R3: 1, R4: 2, R1: 3, unsure: 3 }

export const renderClassifierEval = (tasks: LabelledTask[], policy: LoadedPolicy, split: string): string => {
  const lines = [`# Classifier evaluation · split ${split} · policy ${policy.id}`, '']
  for (const withProbe of [false, true]) {
    const conf = new Map<string, number>()
    let ok = 0, unsure = 0, under = 0, over = 0
    for (const t of tasks) {
      const r = predictedRoute(predict(t, withProbe))
      if (r === t.gold.route) ok++
      if (r === 'unsure') unsure++
      if (STRENGTH[r] < STRENGTH[t.gold.route]) under++
      if (STRENGTH[r] > STRENGTH[t.gold.route]) over++
      const k = `${t.gold.route}→${r}`
      conf.set(k, (conf.get(k) ?? 0) + 1)
    }
    const n = tasks.length
    lines.push(
      `## ${withProbe ? 'Prompt + probe (first 2 steps)' : 'Prompt only'}`,
      '',
      `- Route accuracy **${(ok / n).toFixed(2)}** (${ok}/${n}); unsure ${unsure} (${((100 * unsure) / n).toFixed(0)}%).`,
      `- Under-routed (a cheaper main loop than the label): **${under}**; over-routed (stronger than needed): ${over}.`,
      '',
      '| gold \\ predicted | ' + [...ROUTES, 'unsure'].join(' | ') + ' |',
      '|---|' + [...ROUTES, 'unsure'].map(() => '---').join('|') + '|',
      ...ROUTES.filter(g => tasks.some(t => t.gold.route === g)).map(
        g => `| ${g} | ` + [...ROUTES, 'unsure'].map(p => conf.get(`${g}→${p}`) ?? '').join(' | ') + ' |',
      ),
      '',
    )
  }
  const classify: EvalOptions = { classify: t => predict(t, true).classification }
  const policies: [string, PolicyName, EvalOptions][] = [
    ['always-opus', 'always-opus', {}],
    ['always-sonnet', 'always-sonnet', {}],
    ['selector, Opus start · oracle routes', 'selector', {}],
    ['selector, Opus start · classifier', 'selector', classify],
    ['selector, Sonnet start · oracle routes', 'selector-sonnet-session', {}],
    ['selector, Sonnet start · classifier', 'selector-sonnet-session', classify],
  ]
  const usd = (x: number) => (Number.isFinite(x) ? `$${x.toFixed(2)}` : '—')
  lines.push(
    '## Cost per successful task with classifier routes',
    '',
    'Uniform ρ cannot charge misrouting its real cost: an under-routed hard task likely has a lower ρ than the grid assumes.',
    '',
    `| policy | ${GRID.map(r => `ρ=${r}`).join(' | ')} |`,
    `|---|${GRID.map(() => '---').join('|')}|`,
    ...policies.map(([name, p, o]) => `| ${name} | ${GRID.map(r => usd(score(tasks, p, policy, { sonnet: r, haiku: r, scout: r }, undefined, o).costPerSuccess)).join(' | ')} |`),
  )
  return lines.join('\n') + '\n'
}
