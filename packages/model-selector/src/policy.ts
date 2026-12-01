// The routing policy (SPEC r2 §5.2): versioned, validated fail-closed (unknown fields are
// rejected, a technique from Harnest src/routing-policy.mjs, MIT © 2026 Harsha Nanda).
import { parse } from 'yaml'
import type { Label, Route } from '@sp-ai-workflow/core'
import { LABELS, ROUTES } from '@sp-ai-workflow/core'

export const MODEL_TIERS = ['haiku', 'sonnet', 'opus', 'fable'] as const
export type ModelTier = (typeof MODEL_TIERS)[number]
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]
export type RouteState = 'off' | 'shadow' | 'enabled' | 'rolled-back'
export type Pattern = 'solo' | 'fan-out' | 'planner-executor' | 'worker-advisor' | 'hybrid'

export type RoutePolicy = {
  name: string
  main: ModelTier
  pattern: Pattern
  scouts: ModelTier | null // read-only subagents
  worker: ModelTier | null // subagents that edit or run things; null = the main model
  planner: ModelTier | null
  advisor: ModelTier | null
  effort: Effort // the route's effort tier (combined with difficulty, §11.4)
  state: RouteState
}

export type Policy = {
  version: string
  routes: Record<Route, RoutePolicy>
  labelRoutes: Partial<Record<Label, Route>>
  floors: { main: ModelTier; unsure: ModelTier }
  confidence: number
  breakEven: {
    margin: number
    avgOutTokensPerStep: number
    expectedSteps: Record<Route, number>
  }
}

export type LoadedPolicy = Policy & { hash: string; id: string }

class PolicyError extends Error {}

const only = (obj: Record<string, unknown>, allowed: readonly string[], where: string): void => {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw new PolicyError(`${where}: unknown field "${k}"`)
  for (const k of allowed) if (!(k in obj)) throw new PolicyError(`${where}: missing field "${k}"`)
}
const oneOf = <T extends string>(v: unknown, set: readonly T[], where: string, nullable = false): T | null => {
  if (nullable && v === null) return null
  if (typeof v !== 'string' || !set.includes(v as T)) throw new PolicyError(`${where}: "${String(v)}" is not one of ${set.join(', ')}${nullable ? ', null' : ''}`)
  return v as T
}
const posNum = (v: unknown, where: string): number => {
  if (typeof v !== 'number' || !(v > 0)) throw new PolicyError(`${where}: must be a positive number`)
  return v
}

const ROUTE_FIELDS = ['name', 'main', 'pattern', 'scouts', 'worker', 'planner', 'advisor', 'effort', 'state'] as const
const PATTERNS: readonly Pattern[] = ['solo', 'fan-out', 'planner-executor', 'worker-advisor', 'hybrid']
const STATES: readonly RouteState[] = ['off', 'shadow', 'enabled', 'rolled-back']

/** Validate a parsed policy object. Throws on any unknown, missing or out-of-range field. */
export const validatePolicy = (raw: unknown): Policy => {
  if (!raw || typeof raw !== 'object') throw new PolicyError('policy: not an object')
  const p = raw as Record<string, any>
  only(p, ['version', 'routes', 'labelRoutes', 'floors', 'confidence', 'breakEven'], 'policy')
  if (typeof p.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(p.version)) throw new PolicyError('policy.version: must be semver x.y.z')
  only(p.routes, ROUTES, 'policy.routes')
  const routes = {} as Record<Route, RoutePolicy>
  for (const r of ROUTES) {
    const v = p.routes[r]
    only(v, ROUTE_FIELDS, `routes.${r}`)
    routes[r] = {
      name: String(v.name),
      main: oneOf(v.main, MODEL_TIERS, `routes.${r}.main`)!,
      pattern: oneOf(v.pattern, PATTERNS, `routes.${r}.pattern`)!,
      scouts: oneOf(v.scouts, MODEL_TIERS, `routes.${r}.scouts`, true),
      worker: oneOf(v.worker, MODEL_TIERS, `routes.${r}.worker`, true),
      planner: oneOf(v.planner, MODEL_TIERS, `routes.${r}.planner`, true),
      advisor: oneOf(v.advisor, MODEL_TIERS, `routes.${r}.advisor`, true),
      effort: oneOf(v.effort, EFFORTS, `routes.${r}.effort`)!,
      state: oneOf(v.state, STATES, `routes.${r}.state`)!,
    }
  }
  const labelRoutes: Partial<Record<Label, Route>> = {}
  for (const [k, v] of Object.entries(p.labelRoutes ?? {})) {
    oneOf(k, LABELS, `labelRoutes key`)
    labelRoutes[k as Label] = oneOf(v, ROUTES, `labelRoutes.${k}`)!
  }
  only(p.floors, ['main', 'unsure'], 'policy.floors')
  only(p.breakEven, ['margin', 'avgOutTokensPerStep', 'expectedSteps'], 'policy.breakEven')
  only(p.breakEven.expectedSteps, ROUTES, 'policy.breakEven.expectedSteps')
  const confidence = posNum(p.confidence, 'policy.confidence')
  if (confidence > 1) throw new PolicyError('policy.confidence: must be ≤ 1')
  return {
    version: p.version,
    routes,
    labelRoutes,
    floors: { main: oneOf(p.floors.main, MODEL_TIERS, 'floors.main')!, unsure: oneOf(p.floors.unsure, MODEL_TIERS, 'floors.unsure')! },
    confidence,
    breakEven: {
      margin: posNum(p.breakEven.margin, 'breakEven.margin'),
      avgOutTokensPerStep: posNum(p.breakEven.avgOutTokensPerStep, 'breakEven.avgOutTokensPerStep'),
      expectedSteps: Object.fromEntries(ROUTES.map(r => [r, posNum(p.breakEven.expectedSteps[r], `breakEven.expectedSteps.${r}`)])) as Record<Route, number>,
    },
  }
}

/** Parse and validate policy YAML; the id `version+hash` goes on every log row. */
export const loadPolicy = (yamlText: string): LoadedPolicy => {
  const policy = validatePolicy(parse(yamlText))
  const hash = fnv1a(yamlText).slice(0, 6)
  return { ...policy, hash, id: `${policy.version}+${hash}` }
}

/** FNV-1a 32-bit, as hex: a content fingerprint that runs anywhere (the mod has no node:crypto). */
export const fnv1a = (text: string): string => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export { PolicyError }
