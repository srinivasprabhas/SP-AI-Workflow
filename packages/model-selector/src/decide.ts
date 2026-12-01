// The route → model decision with a full explanation object (SPEC r2 §9, §11, §12).
// Technique from Harnest src/routing-policy.mjs (MIT © 2026 Harsha Nanda): hard filters with
// reason codes, then ordering, then an explanation that tests can assert on. Unlike Harnest,
// there are no additive bonuses: candidates are ordered lexicographically.
import type { Clarity, Label, Risk, Route, Scope } from '@sp-ai-workflow/core'
import { PRICES, ALIASES } from '@sp-ai-workflow/core'
import type { Effort, LoadedPolicy, ModelTier, Pattern } from './policy.ts'
import { MODEL_TIERS } from './policy.ts'

export type Classification = {
  label: Label | null
  scope: Scope
  risk: Risk
  clarity: Clarity
  editsExpected: boolean
  bulkMechanical: boolean
  confidence: number
}

export type DecideInput = {
  classification: Classification
  /** Tokens the conversation carries beyond the session's own prefix, and the model it is cached on. */
  context: { convTokens: number; currentModel: ModelTier }
  tags?: { model?: ModelTier; manual?: boolean; effort?: Effort; route?: Route }
  riskyPathFloor?: ModelTier | null
  /** §5.3 / Q3: lets `#haiku` put the main loop on Haiku. Default false: `#haiku` keeps main at the floor and moves subagents to Haiku. */
  allowHaikuMain?: boolean
  effortMode?: 'fixed' | 'auto'
}

export type Rejection = { model: ModelTier; reasons: string[] }

export type Decision = {
  policy: string
  route: { id: Route; by: 'tag' | 'unsure' | 'rules'; why: string[] }
  routeState: string
  apply: boolean // false when the route is off, shadow or rolled back (log only)
  main: ModelTier
  effort: Effort | null // null = leave the session's effort alone
  effortSource: 'tag' | 'derived' | 'fixed'
  pattern: Pattern
  subagents: { scouts: ModelTier | null; worker: ModelTier | null; planner: ModelTier | null }
  advisor: ModelTier | null
  considered: { selected: ModelTier; rejected: Rejection[]; order: ModelTier[] }
  breakEven: { from: ModelTier; to: ModelTier; switchCost: number; saving: number; steps: number; ok: boolean } | null
  trace: string[]
}

const rank = (m: ModelTier): number => MODEL_TIERS.indexOf(m)
const maxTier = (a: ModelTier, b: ModelTier): ModelTier => (rank(a) >= rank(b) ? a : b)
const EFFORT_RANK: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** Route by precedence (§9.1): the first condition that holds wins, so routes never overlap. */
export const deriveRoute = (c: Classification, policy: LoadedPolicy): { id: Route; by: 'unsure' | 'rules'; why: string[] } => {
  if (c.confidence < policy.confidence) return { id: 'R1', by: 'unsure', why: [`confidence ${c.confidence} < ${policy.confidence}`] }
  const mapped = c.label ? policy.labelRoutes[c.label] : undefined
  if (c.risk === 'high') return { id: 'R1', by: 'rules', why: ['risk high'] }
  if (mapped === 'R1') return { id: 'R1', by: 'rules', why: [`label ${c.label} → R1`] }
  if (!c.editsExpected && mapped !== 'R4') return { id: 'R2', by: 'rules', why: ['no edits expected'] }
  if (c.bulkMechanical && c.clarity === 'clear' && (c.scope === 'M' || c.scope === 'L')) return { id: 'R3', by: 'rules', why: ['clear, same change over many files'] }
  if (c.scope === 'M' || c.scope === 'L') return { id: 'R4', by: 'rules', why: [`scope ${c.scope}`] }
  if (c.clarity !== 'clear') return { id: 'R4', by: 'rules', why: [`clarity ${c.clarity}`] }
  if (mapped === 'R4') return { id: 'R4', by: 'rules', why: [`label ${c.label} → R4`] }
  return { id: 'R5', by: 'rules', why: ['routine: scope ≤ S, clear, risk ≤ med'] }
}

const priceOf = (m: ModelTier) => PRICES[ALIASES[m]!]!

/** §11.3: change the main model only if the saving over the expected steps beats the cache rewrite. */
export const breakEven = (from: ModelTier, to: ModelTier, convTokens: number, steps: number, avgOut: number, margin: number) => {
  const a = priceOf(from)
  const b = priceOf(to)
  const switchCost = (convTokens * b.input * 2) / 1e6 // 1-hour cache write = 2× input
  const saving = (convTokens * (a.cacheRead - b.cacheRead) + avgOut * (a.output - b.output)) / 1e6
  return { from, to, switchCost, saving, steps, ok: saving * steps > margin * switchCost }
}

export const decide = (input: DecideInput, policy: LoadedPolicy): Decision => {
  const trace: string[] = []
  const c = input.classification
  const tags = input.tags ?? {}

  // 1. Route: explicit tag > policy (state) > derived.
  const derived = deriveRoute(c, policy)
  const route = tags.route ? { id: tags.route, by: 'tag' as const, why: ['#route tag'] } : derived
  const rp = policy.routes[route.id]
  trace.push(`route ${route.id} (${rp.name}) by ${route.by}: ${route.why.join('; ')}`)
  const apply = !tags.manual && rp.state === 'enabled'
  if (!apply) trace.push(tags.manual ? 'manual: log only' : `route state ${rp.state}: log only`)

  // 2. Main model: hard filters with reason codes, then the lowest tier left that reaches the target.
  const haikuTag = tags.model === 'haiku'
  const haikuMain = haikuTag && input.allowHaikuMain === true
  const target = haikuTag && !haikuMain ? policy.floors.main : (tags.model ?? rp.main)
  const floorMain = haikuMain ? 'haiku' : policy.floors.main
  if (haikuTag && !haikuMain) trace.push(`#haiku: main stays at the ${policy.floors.main} floor; subagents on haiku`)
  const rejected: Rejection[] = []
  const order: ModelTier[] = []
  let be: Decision['breakEven'] = null
  for (const m of MODEL_TIERS) {
    const reasons: string[] = []
    if (rank(m) < rank(target)) reasons.push(tags.model ? 'below-tagged-model' : 'below-route-model')
    if (rank(m) < rank(floorMain)) reasons.push('below-main-floor')
    if (input.riskyPathFloor && rank(m) < rank(input.riskyPathFloor)) reasons.push('below-risky-path-floor')
    if (route.by === 'unsure' && rank(m) < rank(policy.floors.unsure)) reasons.push('below-unsure-floor')
    if (reasons.length) rejected.push({ model: m, reasons })
    else order.push(m)
  }
  let main = order[0] ?? 'opus'
  // Break-even: a change from the model the context is cached on must pay for its rewrite.
  // A tag is the person's choice and skips it; so does raising to a stronger model for safety.
  const from = input.context.currentModel
  if (main !== from && !tags.model && rank(main) < rank(from)) {
    be = breakEven(from, main, input.context.convTokens, policy.breakEven.expectedSteps[route.id], policy.breakEven.avgOutTokensPerStep, policy.breakEven.margin)
    if (!be.ok) {
      rejected.push({ model: main, reasons: ['break-even-fails'] })
      trace.push(`keep ${from}: switching to ${main} costs $${be.switchCost.toFixed(3)} > ${policy.breakEven.margin} × ${be.steps} steps × $${be.saving.toFixed(4)}`)
      main = from
    }
  }
  trace.push(`main ${main}`)

  // 3. Effort: explicit > policy-fixed > derived (route tier vs difficulty, capped at high).
  let effort: Effort | null
  let effortSource: Decision['effortSource']
  if (tags.effort) {
    effort = tags.effort
    effortSource = 'tag'
  } else if (input.effortMode !== 'auto') {
    effort = null
    effortSource = 'fixed'
  } else {
    const difficulty: Effort = c.risk === 'high' || c.scope === 'M' || c.scope === 'L' ? 'high' : c.scope === 'S' ? 'medium' : 'low'
    const d = EFFORT_RANK[Math.max(EFFORT_RANK.indexOf(rp.effort), EFFORT_RANK.indexOf(difficulty))]!
    effort = EFFORT_RANK.indexOf(d) > EFFORT_RANK.indexOf('high') ? 'high' : d
    effortSource = 'derived'
  }
  trace.push(`effort ${effort ?? 'session'} (${effortSource})`)

  // 4. Subagents and advisor; the risky-path floor applies to the advisor too.
  const advisor = rp.advisor && input.riskyPathFloor ? maxTier(rp.advisor, input.riskyPathFloor) : rp.advisor

  return {
    policy: policy.id,
    route: route,
    routeState: rp.state,
    apply,
    main,
    effort,
    effortSource,
    pattern: rp.pattern,
    subagents: haikuTag
      ? { scouts: 'haiku', worker: 'haiku', planner: rp.planner }
      : { scouts: rp.scouts, worker: rp.worker ?? main, planner: rp.planner },
    advisor,
    considered: { selected: main, rejected, order },
    breakEven: be,
    trace,
  }
}
