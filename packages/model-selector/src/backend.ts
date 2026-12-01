// Classifier backends for unclear cases (SPEC r3 §8.6): rules | haiku | jev.
// Rules always run first. A backend picks a ROUTE among a shortlist, never a model; decide()
// then applies the policy table and every floor. Any backend failure falls back; routing never
// breaks because of a backend. The network call is injected (a transport), so this file makes
// no calls by itself and tests run on recorded fixtures.
//
// Jev request and response shapes follow TypeSafe's API reference (docs.typesafe.ai/api,
// POST /v1/systemone; read 2026-12-01): `questions` is a map of names to question objects;
// a Choice answer carries `choice`, `confidence` and `probabilities`; a Noul answer carries `noul`.
import type { Route } from '@sp-ai-workflow/core'
import { ROUTE_NAMES, scanSecrets } from '@sp-ai-workflow/core'
import { asClassification, UNSURE, type Prediction } from './classify.ts'

export type Backend = 'rules' | 'haiku' | 'jev'

export const JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone'
/** Pinned: the docs warn that aliases such as `jev-latest` move. */
export const JEV_MODEL = 'jev-1.14.0'
export const JEV_KEY_ENV = 'TYPESAFE_API_KEY'
export const PAYLOAD_CHARS = 600
const SENSITIVE_RAISE = 0.7 // Noul probability at which the task is treated as high-risk (raise only)

const ROUTE_CRITERIA: Record<Route, string> = {
  R1: 'Design or architecture decisions, or high-risk work: production changes, migrations, security, money or credentials.',
  R2: 'Read-only: a question, an explanation, a status check or a lookup; no code or files change.',
  R3: 'Mechanical bulk: the same clear change applied across many files (renames, codemods, version bumps).',
  R4: 'Multi-file or unclear: diagnosing an unknown cause, planning, or building something across several places.',
  R5: 'Routine edit: a small, clear change to one or a few files.',
}

export type JevRequest = {
  model: string
  state: { request: string; harness: 'claude-code' }
  questions: {
    route: { type: 'choice'; instructions: string; criteria: Partial<Record<Route, string>> }
    sensitive: { type: 'noul'; instructions: string; criteria: { true: string; false: string } }
  }
}

/** The routes worth asking about: those with any rule signal, else every route but bulk. */
export const shortlist = (p: Prediction): Route[] => {
  const scored = (Object.entries(p.scores) as [Route, number][]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([r]) => r)
  return scored.length >= 2 ? scored.slice(0, 3) : (['R1', 'R2', 'R4', 'R5'] as Route[])
}

/** The exact payload. Only the prompt's first 600 characters and the route options leave the machine. */
export const buildJevRequest = (text: string, routes: Route[]): JevRequest => ({
  model: JEV_MODEL,
  state: { request: text.slice(0, PAYLOAD_CHARS), harness: 'claude-code' },
  questions: {
    route: {
      type: 'choice',
      instructions: 'Which kind of coding task is this request? Pick the closest option.',
      criteria: Object.fromEntries(routes.map(r => [r, ROUTE_CRITERIA[r]])),
    },
    sensitive: {
      type: 'noul',
      instructions: 'Would carrying out this request change production systems, credentials or permissions, billing, shared infrastructure, or data that cannot be restored?',
      criteria: { true: 'It would change one of those.', false: 'It changes none of those.' },
    },
  },
})

export type JevAnswer = { route: Route; confidence: number; probabilities: Record<string, number>; sensitive: number | null }

/** Parse a response body. Anything outside the offered routes, or malformed, is a failure. */
export const parseJevResponse = (body: unknown, routes: Route[]): { ok: true; answer: JevAnswer } | { ok: false; reason: string } => {
  const a = (body as any)?.answers
  const choice = a?.route?.choice
  if (typeof choice !== 'string') return { ok: false, reason: 'malformed-response' }
  if (!routes.includes(choice as Route)) return { ok: false, reason: 'answer-outside-options' }
  const confidence = typeof a.route.confidence === 'number' ? a.route.confidence : 0
  const probabilities = a.route.probabilities && typeof a.route.probabilities === 'object' ? a.route.probabilities : {}
  const sensitive = typeof a?.sensitive?.noul === 'number' ? a.sensitive.noul : null
  return { ok: true, answer: { route: choice as Route, confidence, probabilities, sensitive } }
}

export type GateInput = { sensitiveRepo: boolean; approved: boolean; apiKey: string | undefined; payloadText: string; sessionFailures: number }

/** §8.6 point 2 and §19.2: checked per request, never stored. The first failing gate is the reason. */
export const gateJev = (g: GateInput): { ok: true } | { ok: false; reason: string } => {
  if (g.sensitiveRepo) return { ok: false, reason: 'repo-marked-sensitive' }
  if (!g.approved) return { ok: false, reason: 'repo-not-approved' }
  if (!g.apiKey) return { ok: false, reason: 'no-api-key' }
  if (g.sessionFailures >= 3) return { ok: false, reason: 'skipped-after-3-failures' }
  const hits = scanSecrets(g.payloadText)
  if (hits.length) return { ok: false, reason: `secret-in-payload:${[...new Set(hits.map(h => h.kind))].join(',')}` }
  return { ok: true }
}

/** A network call: resolves the HTTP status and body text; may reject. Injected so tests never call out. */
export type Transport = (req: { url: string; apiKey: string; body: string }) => Promise<{ status: number; text: string }>

export type BackendContext = {
  backend: Backend
  sessionFailures: number
  jev?: { transport: Transport; apiKey: string | undefined; approved: boolean; sensitiveRepo: boolean; timeoutMs: number }
  /** Haiku classification over the shortlist (the mod passes $.model.classify); undefined = not allowed. */
  haiku?: (text: string, routes: Route[]) => Promise<string | undefined>
  now?: () => number
}

export type BackendResult = {
  prediction: Prediction
  by: 'rules' | 'jev' | 'haiku' | 'unsure'
  asked: Route[] | null
  jev: { latencyMs: number; confidence: number; sensitive: number | null } | null
  fallback: string | null // why a backend was skipped or failed
  failed: boolean // counts toward the session's failure limit
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])

const asPrediction = (base: Prediction, route: Route, confidence: number, reason: string): Prediction => ({
  ...base,
  route,
  confidence,
  reasons: [...base.reasons, reason],
  classification: asClassification(route, confidence),
})

/** Rules first; a backend only for the unclear cases; any failure falls back (§8.6 points 1, 3, 4). */
export const classifyWithBackend = async (text: string, rules: Prediction, ctx: BackendContext): Promise<BackendResult> => {
  const base: BackendResult = { prediction: rules, by: 'rules', asked: null, jev: null, fallback: null, failed: false }
  if (rules.confidence >= UNSURE || ctx.backend === 'rules') return rules.confidence >= UNSURE ? base : { ...base, by: 'unsure' }
  const routes = shortlist(rules)
  let fallback: string | null = null
  let failed = false

  if (ctx.backend === 'jev' && ctx.jev) {
    const payload = buildJevRequest(text, routes)
    const gate = gateJev({ ...ctx.jev, payloadText: payload.state.request, sessionFailures: ctx.sessionFailures })
    if (!gate.ok) fallback = gate.reason
    else {
      const now = ctx.now ?? (() => Date.now())
      const t0 = now()
      try {
        const res = await withTimeout(ctx.jev.transport({ url: JEV_ENDPOINT, apiKey: ctx.jev.apiKey!, body: JSON.stringify(payload) }), ctx.jev.timeoutMs)
        if (res.status !== 200) throw new Error(`http-${res.status}`)
        const parsed = parseJevResponse(JSON.parse(res.text), routes)
        if (!parsed.ok) throw new Error(parsed.reason)
        const a = parsed.answer
        // The Noul guard can only raise risk; floors are applied later by decide().
        const route: Route = a.sensitive !== null && a.sensitive >= SENSITIVE_RAISE ? 'R1' : a.route
        const why = route === a.route ? `jev → ${a.route} (${a.confidence.toFixed(2)})` : `jev → ${a.route}, raised to R1: sensitive ${a.sensitive!.toFixed(2)}`
        return {
          prediction: asPrediction(rules, route, Math.max(UNSURE, a.confidence), why),
          by: 'jev', asked: routes, jev: { latencyMs: now() - t0, confidence: a.confidence, sensitive: a.sensitive }, fallback: null, failed: false,
        }
      } catch (err) {
        fallback = `jev-failed:${(err as Error).message}`
        failed = true
      }
    }
  }

  if ((ctx.backend === 'haiku' || ctx.backend === 'jev') && ctx.haiku) {
    try {
      const label = await ctx.haiku(text, routes)
      if (label && routes.includes(label as Route)) {
        return { prediction: asPrediction(rules, label as Route, UNSURE, `haiku → ${label}`), by: 'haiku', asked: routes, jev: null, fallback, failed }
      }
      fallback = fallback ?? 'haiku-no-answer'
    } catch (err) {
      fallback = fallback ?? `haiku-failed:${(err as Error).message}`
    }
  }
  // Still unclear: unsure → Opus via the policy's floor.
  return { prediction: rules, by: 'unsure', asked: routes, jev: null, fallback: fallback ?? `${ctx.backend}-unavailable`, failed }
}

export const routeOptionsText = (routes: Route[]): string => routes.map(r => `${r} ${ROUTE_NAMES[r]}`).join(', ')
