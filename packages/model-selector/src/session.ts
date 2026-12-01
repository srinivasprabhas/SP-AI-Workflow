// Session-side logic the live adapter needs, kept pure so the transcript miner, unit tests and
// the Claude Code mod all run the same rules: prompt tags, task boundaries (§6), the badge
// (§12), the fresh-context hint and the outcome row (§15.2).
import type { Route, Step, TaskCase } from '@sp-ai-workflow/core'
import { ROUTE_NAMES } from '@sp-ai-workflow/core'
import type { Decision } from './decide.ts'
import type { ModelTier } from './policy.ts'

// ---- Tags (§5.3) ---------------------------------------------------------------------------

export type Tags = { model?: ModelTier; manual?: boolean; auto?: boolean; newTask?: boolean }

const TAG_RE = /(^|\s)#(auto|manual|opus|sonnet|haiku|new)\b/gi

/** Strip selector tags (whole tokens only) and report them. `#sonnet` and the like force a boundary. */
export const parseTags = (text: string): { text: string; tags: Tags } => {
  const tags: Tags = {}
  const clean = text.replace(TAG_RE, (_m, lead: string, name: string) => {
    const t = name.toLowerCase()
    if (t === 'auto') tags.auto = true
    else if (t === 'manual') tags.manual = true
    else if (t === 'new') tags.newTask = true
    else tags.model = t as ModelTier
    return lead
  })
  if (tags.model) tags.newTask = true
  return { text: clean.replace(/\s{2,}/g, ' ').trim(), tags }
}

// ---- Task boundary (§6 rule 3) -------------------------------------------------------------

const AFFIRM_RE =
  /^(y|yes|yep|yeah|ok|okay|sure|go|go ahead|do it|proceed|continue|approved?|lgtm|sounds good|looks good|perfect|great|thanks|thank you|please do|ship it|merge it|commit|push|retry|try again|again)\b/i
const FOLLOWUP_WORDS_RE = /\b(it|that|this|those|these|them|also|too|again|same|instead|now|then|above|previous)\b/i
const NEW_WORK_RE =
  /^(please\s+)?(plan|merge|ship|push|deploy|release|fix|add|build|create|implement|write|make|update|remove|delete|refactor|migrate|review|audit|check|investigate|debug|explain|show|find|list|design|test|run|set up|setup|install|upgrade|rename|document|draft|generate|analy[sz]e)\b/i

export const wordCount = (s: string): number => (s.trim().match(/\S+/g) ?? []).length

export type PreviousTurn = {
  /** The last response asked the person something (AskUserQuestion, or text ending in "?"). */
  askedUser: boolean
  /** The last response stopped mid-work (it ended on a tool call: interrupted, or still going). */
  open: boolean
}

/** True when a typed prompt continues the task in flight rather than starting a new one. */
export const readsAsFollowUp = (rawText: string, previous: PreviousTurn | null): boolean => {
  if (!previous) return false
  const text = rawText.trim()
  const words = wordCount(text)
  if (AFFIRM_RE.test(text) && words <= 12) return true
  if (previous.askedUser) return true
  if (words <= 12 && FOLLOWUP_WORDS_RE.test(text)) return true
  // Short steering ("skip the CI", "just reply yes or no") continues, unless it names new work or a target.
  if (words <= 6 && !NEW_WORK_RE.test(text) && !/#\d+|\/|\.\w{1,4}\b/.test(text)) return true
  return previous.open
}

/** App-injected prompts (session events, peer messages) continue the work; they aren't typed asks. */
export const isInjected = (text: string): boolean =>
  /^<(side-sessions-event|cross-session-message|task-notification|ci-monitor-event)\b/.test(text.trim())

// ---- Models and the badge (§12) ------------------------------------------------------------

/** A full model id or alias as a tier; unknown ids count as Opus (the safe side). */
export const tierOf = (model: string): ModelTier =>
  /haiku/i.test(model) ? 'haiku' : /sonnet/i.test(model) ? 'sonnet' : /fable|mythos/i.test(model) ? 'fable' : 'opus'

const NAME: Record<ModelTier, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' }

/** Cache-read cost of carrying `convTokens` on Opus for `steps` requests: what a fresh context avoids. */
export const freshContextSaving = (convTokens: number, steps: number): number => (convTokens * 0.2 * steps) / 1e6

export type BadgeInput = {
  decision: Decision
  actual: ModelTier
  mode: 'shadow' | 'manual'
  probed?: string | null
  freshHint?: number | null
}

export const badgeText = (b: BadgeInput): string => {
  const d = b.decision
  const route = `${d.route.id} ${ROUTE_NAMES[d.route.id as Route]}`
  if (b.mode === 'manual') return `manual · ${NAME[b.actual]} · would be ${NAME[d.main]} (${route})`
  const verb = d.main === b.actual ? `stays ${NAME[d.main]}` : `would route → ${NAME[d.main]}`
  const parts = [`shadow · ${verb}`, route]
  if (d.route.by === 'unsure') parts.push('unsure → Opus')
  if (d.advisor) parts.push(`advisor ${NAME[d.advisor]}`)
  if (d.subagents.scouts) parts.push(`scouts ${NAME[d.subagents.scouts]}`)
  if (b.probed) parts.push('re-checked after first steps')
  if (b.freshHint && b.freshHint >= 0.25) parts.push(`↻ a fresh session would save ~$${b.freshHint.toFixed(2)}`)
  return `→ ${parts.join(' · ')}`
}

/** One short context line for the model at task start: honest about what is (not) happening. */
export const contextLine = (d: Decision, actual: ModelTier): string =>
  `SP-AI-Workflow model selector (shadow mode): this task classifies as ${d.route.id} ${ROUTE_NAMES[d.route.id as Route]}; ` +
  `it would run on ${NAME[d.main]}, but nothing is rerouted — you are running on ${NAME[actual]}. ` +
  'The person sees this in a badge. No action needed.'

// ---- Outcome row (§15.2: one schema for logs and eval cases) -------------------------------

export type LiveTask = {
  id: string
  sessionId: string
  repoId: string
  startedAt: string
  endedAt: string
  promptExcerpt: string // empty unless logPrompts is on
  actual: ModelTier
  decision: Decision
  probedDecision: Decision | null
  probed: string | null
  steps: Step[]
  testRuns: number
  testFailures: number
  toolErrors: number
  overrideTag: ModelTier | 'manual' | null
  /** Which classifier decided, and why a backend was skipped or failed (§8.6 point 5: compare backends). */
  backend?: { by: string; asked: string[] | null; fallback: string | null; jevLatencyMs: number | null; jevConfidence: number | null }
  // ---- r4 measurement fields (§25) ----
  /** Which arm ran the task: shadow (nothing changed) or p0 (the no-classifier baseline). */
  arm?: 'shadow' | 'p0'
  /** The main model P0 ran the task on (null in shadow). */
  p0Main?: ModelTier | null
  /** The classifier's would-be route and confidence, logged next to the outcome (§25.3). */
  classifier?: { route: string; confidence: number; by: string }
  /** Friction and escalation events (§25.2). */
  events?: { kind: FrictionKind; detail: string; ts: string }[]
  editedFiles?: string[]
  lastTestPassed?: boolean | null
  headAtEnd?: string | null
}

export type FrictionKind = 'retry' | 'override' | 'reask' | 'escalation' | 'escalation-would' | 'risky-path' | 'revert'

/** A tool error's identity: the tool plus its message, numbers and paths stripped (§10.6 "same error twice"). */
export const errorSignature = (tool: string, text: string): string =>
  `${tool}:${text.toLowerCase().replace(/\/[\w./-]+/g, '<path>').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 160)}`

const STOP = new Set('the a an and or to of in on for with is are was be this that it i we you me my our please can could would should do does did what how why'.split(' '))
/** Significant words of a prompt (for re-ask detection; kept in session state only, never logged). */
export const significantWords = (text: string): string[] =>
  [...new Set((text.toLowerCase().match(/[a-z0-9_#.-]{3,}/g) ?? []).filter(w => !STOP.has(w)))].slice(0, 80)

/** Share of the smaller set's words found in the other (≥ 0.6 within 30 min counts as a re-ask, §25.2). */
export const overlap = (a: readonly string[], b: readonly string[]): number => {
  if (!a.length || !b.length) return 0
  const [small, big] = a.length <= b.length ? [a, new Set(b)] : [b, new Set(a)]
  return small.filter(w => big.has(w)).length / small.length
}

/** P0's main model for a task (§25.1): Sonnet, raised to Opus only by `#opus` or a risky-path floor. */
export const p0MainFor = (tag: ModelTier | undefined, riskyFloor: ModelTier | null): ModelTier =>
  tag === 'opus' || tag === 'fable' || riskyFloor === 'opus' || riskyFloor === 'fable' ? 'opus' : 'sonnet'

/** Subagent types that only read (they run on Haiku under P0). */
export const isReadOnlyAgent = (subagentType: string): boolean => /^(explore|.*(scout|reader|research|search)).*$/i.test(subagentType)

export const p0Badge = (main: ModelTier, classifierRoute: string, wouldBe: ModelTier, escalated: boolean): string =>
  `→ P0 · ${NAME[main]} · classifier would: ${classifierRoute} → ${NAME[wouldBe]}${escalated ? ' · advisor Opus engaged' : ''}`

export const p0ContextLine = (main: ModelTier): string =>
  `SP-AI-Workflow model selector (P0 baseline): this task runs on ${NAME[main]}. ` +
  'Read-only subagents run on Haiku. Opus is used only via #opus, a risky path, or the advisor after a real failure. The person sees this in a badge.'

/** The note appended to the main loop when an escalation trigger fires (§10.6: a clean restart, not the transcript). */
export const escalationNote = (reason: string, summary: string): string =>
  `Escalation (${reason}). Before the next attempt, hand this task to the \`sp-advisor\` subagent (Opus) as a clean restart: ` +
  `give it the original task and this failure summary, not the conversation. Failure summary: ${summary}`

export type LiveRow = TaskCase & { decisionAfterProbe: Decision | null; overrideTag: string | null; events: NonNullable<LiveTask['events']>; editedFiles: string[] }

export const liveRow = (t: LiveTask, policyVersion: string): LiveRow => {
  const usage = t.steps.reduce(
    (a, s) => ({
      input: a.input + s.usage.input, output: a.output + s.usage.output, cacheRead: a.cacheRead + s.usage.cacheRead,
      cacheWrite5m: a.cacheWrite5m + s.usage.cacheWrite5m, cacheWrite1h: a.cacheWrite1h + s.usage.cacheWrite1h, thinking: a.thinking + s.usage.thinking,
      reportedAttempts: a.reportedAttempts + (s.usageReported ? 1 : 0), unreportedAttempts: a.unreportedAttempts + (s.usageReported ? 0 : 1),
      partial: a.partial || !s.usageReported,
    }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0, reportedAttempts: 0, unreportedAttempts: 0, partial: false },
  )
  const final = t.probedDecision ?? t.decision
  return {
    id: t.id, source: 'live', policyVersion, sessionId: t.sessionId, repoId: t.repoId,
    startedAt: t.startedAt, endedAt: t.endedAt, promptExcerpt: t.promptExcerpt,
    features: {
      mainCalls: t.steps.filter(s => !s.agentId).length, subagentCalls: t.steps.filter(s => s.agentId).length,
      testRuns: t.testRuns, testFailures: t.testFailures, toolErrors: t.toolErrors, actual: t.actual,
      backendBy: t.backend?.by ?? 'rules', backendFallback: t.backend?.fallback ?? '', jevLatencyMs: t.backend?.jevLatencyMs ?? -1,
      arm: t.arm ?? 'shadow', p0Main: t.p0Main ?? '', classifierRoute: t.classifier?.route ?? '', classifierBy: t.classifier?.by ?? '',
      friction: (t.events ?? []).filter(e => e.kind !== 'escalation-would' && e.kind !== 'risky-path').length,
      editedFiles: (t.editedFiles ?? []).length, headAtEnd: t.headAtEnd ?? '',
    },
    events: t.events ?? [],
    editedFiles: t.editedFiles ?? [],
    label: null, scope: null, risk: null, clarity: null,
    route: final.route.id,
    routeBy: t.probedDecision ? 'probe' : final.route.by === 'tag' ? 'tag' : final.route.by === 'unsure' ? 'default' : t.backend?.by === 'jev' || t.backend?.by === 'haiku' ? t.backend.by : 'rules',
    confidence: t.classifier?.confidence ?? null, decision: t.decision, decisionAfterProbe: t.probedDecision,
    // A model tag on a task is the person's correction (§15.3).
    gold: null,
    outcome: {
      success: null, testsPassed: t.lastTestPassed ?? null, kept: 'unknown',
      redoCount: (t.events ?? []).filter(e => e.kind === 'reask').length,
      escalated: (t.events ?? []).some(e => e.kind === 'escalation'),
    },
    costUsdList: 0, // priced at ingest, from the catalog
    usage, steps: t.steps, overrideTag: t.overrideTag,
  }
}
