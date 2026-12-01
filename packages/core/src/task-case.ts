import type { UsageTotals } from './usage.ts'

// One schema for outcome logs and eval cases (SPEC r2 §15.2).
// A row written by the live adapter, the transcript miner or a fixture has this shape,
// so a live failure can be exported straight into the eval set.

export type Source = 'live' | 'transcript' | 'fixture'

export const LABELS = [
  'typo-rename', 'bug-known', 'bug-unknown', 'test-unit', 'test-integration', 'test-e2e',
  'feature-small', 'feature-large', 'refactor',
  'migration-schema', 'migration-data', 'migration-framework', 'migration-language',
  'migration-dependency', 'migration-api',
  'architecture', 'review-code', 'review-security', 'incident', 'performance', 'docs',
  'explore', 'ci-cd', 'build-deploy', 'deps', 'data-db', 'scaffold', 'observability',
  'release-git', 'prompt-agent',
] as const
export type Label = (typeof LABELS)[number]

export const ROUTES = ['R1', 'R2', 'R3', 'R4', 'R5'] as const
export type Route = (typeof ROUTES)[number]
export const ROUTE_NAMES: Record<Route, string> = {
  R1: 'design-or-high-risk',
  R2: 'read-only',
  R3: 'mechanical-bulk',
  R4: 'multi-file-or-unclear',
  R5: 'routine-edit',
}

export type Scope = 'XS' | 'S' | 'M' | 'L' | '?'
export type Risk = 'low' | 'med' | 'high'
export type Clarity = 'clear' | 'partial' | 'vague'

/** Token usage of one API call or a sum of calls, as the API reports it. */
export type Usage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite5m: number
  cacheWrite1h: number
  thinking: number
}

export const emptyUsage = (): Usage => ({
  input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0,
})

export const addUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
  cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
  thinking: a.thinking + b.thinking,
})

/** One model request of a task (main loop or a subagent). */
export type Step = {
  ts: string
  agentId?: string
  model: string
  effort?: string
  planMode: boolean
  usage: Usage // numbers for arithmetic
  usageReported: boolean // false: the response carried no usage (counted as 0 in `usage`)
  stopReason?: string
  tools: string[] // tool categories used by this response (see ToolCategory)
}

export type ToolCategory = 'read' | 'edit' | 'test' | 'git' | 'run' | 'orchestrate' | 'web' | 'mcp' | 'other'

export type TaskCase = {
  id: string
  source: Source
  policyVersion: string | null
  sessionId: string
  repoId: string // hashed or a project slug for transcripts
  startedAt: string
  endedAt: string
  promptExcerpt: string
  features: Record<string, number | string | boolean>
  // Classifier outputs (null until classified)
  label: Label | null
  scope: Scope | null
  risk: Risk | null
  clarity: Clarity | null
  route: Route | null
  routeBy: 'rules' | 'haiku' | 'jev' | 'probe' | 'tag' | 'default' | null
  confidence: number | null
  decision: unknown | null
  // Gold labels (human, Claude-proposed, or a user override)
  gold: {
    label: Label
    scope: Scope
    risk: Risk
    clarity: Clarity
    route: Route
    success: boolean | null
    by: 'claude-proposed' | 'user' | 'user-override'
    confidence?: 'high' | 'low'
    /** How a person checked it: individually reviewed, accepted in bulk without review, or never shown. */
    review?: 'user-reviewed' | 'user-accepted-unreviewed' | 'not-shown'
    note?: string
  } | null
  // Outcome
  outcome: {
    success: boolean | null
    testsPassed: boolean | null
    kept: 'kept' | 'reverted' | 'discarded' | 'unknown'
    redoCount: number
    escalated: boolean
  }
  costUsdList: number
  /** Whole-trajectory totals; `partial` when any step's usage was unreported. */
  usage: UsageTotals
  steps: Step[]
}
