// Counterfactual evaluator (SPEC r2 §13, §16.4): cost per successful task for a policy,
// replayed on recorded trajectories. It reprices recorded tokens; it cannot observe whether a
// cheaper model would have succeeded, so success is a parameter ρ (a model's success rate
// relative to Opus on the same task), reported as a sensitivity grid and a break-even ρ*.
import type { Route, Step, Usage } from '@sp-ai-workflow/core'
import { ALIASES, costOf } from '@sp-ai-workflow/core'
import { decide, type Classification, type LoadedPolicy, type ModelTier } from '@sp-ai-workflow/model-selector'
import type { MinedTask } from './mine.ts'
import { stepKind } from './report.ts'

export type LabelledTask = MinedTask & {
  split: 'tuning' | 'heldout'
  gold: NonNullable<MinedTask['gold']>
}

/** Relative success vs Opus. Opus is 1 by definition; Haiku scouts get their own factor. */
export type Rho = { sonnet: number; haiku: number; scout: number }

/**
 * selector: sessions start on Opus (today), the selector steps down where break-even allows.
 * selector-sonnet-session: sessions start on Sonnet; the selector steps up to Opus where the route needs it.
 * delegate-only: the main loop stays on Opus; only subagents follow the route.
 */
export type PolicyName = 'always-opus' | 'always-sonnet' | 'opusplan' | 'selector' | 'selector-sonnet-session' | 'delegate-only'

export type TaskResult = {
  id: string
  route: Route
  cost: number // expected cost, escalation included
  success: number // expected successes (0..1); excluded tasks are not returned
  main: ModelTier
  switched: boolean
  downgradedSubagents: boolean
}

const id = (m: ModelTier) => ALIASES[m]!
const relSuccess = (m: ModelTier, rho: Rho): number => (m === 'sonnet' ? rho.sonnet : m === 'haiku' ? rho.haiku : 1)

/** Cost of a step's recorded tokens at another model; `rewrite` turns its cache reads into 1-hour writes. */
const stepCost = (s: Step, model: ModelTier, rewrite = false): number => {
  const u: Usage = rewrite ? { ...s.usage, cacheRead: 0, cacheWrite1h: s.usage.cacheWrite1h + s.usage.cacheRead } : s.usage
  return costOf(id(model), u)
}

/** A gold label as the classifier input it stands for (oracle classification, step 2). */
export const goldClassification = (t: LabelledTask): Classification => ({
  label: t.gold.label,
  scope: t.gold.scope,
  risk: t.gold.risk,
  clarity: t.gold.clarity,
  editsExpected: t.gold.route !== 'R2',
  bulkMechanical: t.gold.route === 'R3',
  confidence: 1,
})

/** Subagents grouped by id: read-only ones are scouts, the rest are workers. */
const subagentRoles = (t: LabelledTask): Map<string, 'scout' | 'worker'> => {
  const roles = new Map<string, 'scout' | 'worker'>()
  for (const s of t.steps) {
    if (!s.agentId) continue
    const k = stepKind(s)
    const readOnly = k === 'read-only' || k === 'answer' || k === 'orchestrate'
    if (!readOnly) roles.set(s.agentId, 'worker')
    else if (!roles.has(s.agentId)) roles.set(s.agentId, 'scout')
  }
  return roles
}

const opusCost = (t: LabelledTask): number => t.steps.reduce((a, s) => a + stepCost(s, 'opus'), 0)

export type EvalOptions = {
  /** Where routes come from: the accepted labels (oracle) or the classifier. Default: oracle. */
  classify?: (t: LabelledTask) => Classification
}

export const evaluateTask = (t: LabelledTask, policyName: PolicyName, policy: LoadedPolicy, rho: Rho, opts: EvalOptions = {}): TaskResult | null => {
  if (t.gold.success === null) return null
  const s0 = t.gold.success ? 1 : 0
  const base = { id: t.id, route: t.gold.route }
  if (policyName === 'always-opus') {
    return { ...base, cost: opusCost(t), success: s0, main: 'opus', switched: false, downgradedSubagents: false }
  }
  if (policyName === 'always-sonnet' || policyName === 'opusplan') {
    // A session that ran on Sonnet from the start pays no switch; opusplan keeps Opus for plan-mode steps.
    const cost = t.steps.reduce((a, s) => a + stepCost(s, policyName === 'opusplan' && s.planMode ? 'opus' : 'sonnet'), 0)
    const allPlan = t.steps.length > 0 && t.steps.every(s => s.planMode)
    const p = allPlan ? 1 : rho.sonnet
    // The work still has to get done: a failed attempt is redone on Opus (by the person, not an advisor).
    return { ...base, cost: cost + (1 - p) * opusCost(t) * s0, success: s0, main: 'sonnet', switched: false, downgradedSubagents: false }
  }

  // selector / delegate-only: decide() on the oracle classification, every route treated as enabled.
  const sessionModel: ModelTier = policyName === 'selector-sonnet-session' ? 'sonnet' : 'opus'
  const d = decide(
    { classification: (opts.classify ?? goldClassification)(t), context: { convTokens: Number(t.features.convAtStart), currentModel: sessionModel } },
    policy,
  )
  const main: ModelTier = policyName === 'delegate-only' ? 'opus' : d.main
  const roles = subagentRoles(t)
  const firstMain = t.steps.findIndex(s => !s.agentId)
  // A main model other than the one the session's context is cached on rewrites that context once.
  const switched = main !== sessionModel && Number(t.features.convAtStart) > 0
  let cost = 0
  let downgraded = false
  t.steps.forEach((s, i) => {
    if (!s.agentId) return void (cost += stepCost(s, main, switched && i === firstMain))
    const role = roles.get(s.agentId)
    const m = (role === 'scout' ? d.subagents.scouts : d.subagents.worker) ?? main
    if (m !== 'opus') downgraded = true
    cost += stepCost(s, m)
  })
  cost += costOf(id('haiku'), { input: 400, output: 5, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0 }) // fallback classifier
  // Probability the cheaper setup succeeds where Opus did.
  const p = relSuccess(main, rho) * (downgraded ? rho.scout : 1)
  // A failure is redone on Opus: by the advisor's clean restart where the route has one, else by the
  // person. Both are priced as a full Opus redo (conservative: a clean restart carries less context).
  return { ...base, cost: cost + (1 - p) * opusCost(t) * s0, success: s0, main, switched, downgradedSubagents: downgraded }
}

export type PolicyScore = { policy: PolicyName; tasks: number; cost: number; successes: number; costPerSuccess: number }

export const score = (tasks: LabelledTask[], policyName: PolicyName, policy: LoadedPolicy, rho: Rho, route?: Route, opts: EvalOptions = {}): PolicyScore => {
  const rs = tasks
    .filter(t => !route || t.gold.route === route)
    .map(t => evaluateTask(t, policyName, policy, rho, opts))
    .filter((r): r is TaskResult => r !== null)
  const cost = rs.reduce((a, r) => a + r.cost, 0)
  const successes = rs.reduce((a, r) => a + r.success, 0)
  return { policy: policyName, tasks: rs.length, cost, successes, costPerSuccess: successes ? cost / successes : Infinity }
}

/** The ρ (same for Sonnet, Haiku and scouts) at which a policy ties always-Opus; null if it never does in [0.3, 1]. */
export const breakEvenRho = (tasks: LabelledTask[], policyName: PolicyName, policy: LoadedPolicy, route?: Route, opts: EvalOptions = {}): number | null => {
  const gap = (r: number) => {
    const rho = { sonnet: r, haiku: r, scout: r }
    return score(tasks, policyName, policy, rho, route, opts).costPerSuccess - score(tasks, 'always-opus', policy, rho, route).costPerSuccess
  }
  if (gap(1) >= 0) return null // not cheaper even when it never fails
  let lo = 0.3
  let hi = 1
  if (gap(lo) < 0) return lo // still cheaper at the bottom of the range
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (gap(mid) < 0) hi = mid
    else lo = mid
  }
  return hi
}
