export type Badge = string | null

/** The task in flight, as the mod tracks it (JSON-safe). */
export type TaskState = {
  id: string
  startedAt: string
  promptExcerpt: string
  actual: 'haiku' | 'sonnet' | 'opus' | 'fable'
  decision: unknown
  probedDecision: unknown | null
  probed: string | null
  overrideTag: 'haiku' | 'sonnet' | 'opus' | 'fable' | 'manual' | null
  steps: unknown[]
  mainSteps: number
  firstTools: string[]
  readCount: number
  testRuns: number
  testFailures: number
  toolErrors: number
  lastAskedUser: boolean
  lastOpen: boolean
  backend: { by: string; asked: string[] | null; fallback: string | null; jevLatencyMs: number | null; jevConfidence: number | null }
  // r4 measurement and P0 (SPEC §25)
  arm: 'shadow' | 'p0'
  p0Main: 'haiku' | 'sonnet' | 'opus' | 'fable' | null
  classifier: { route: string; confidence: number; by: string }
  /** Significant words of the opening prompt: session state only, for re-ask detection; never logged. */
  words: string[]
  events: { kind: 'retry' | 'override' | 'reask' | 'escalation' | 'escalation-would' | 'risky-path' | 'revert'; detail: string; ts: string }[]
  editedFiles: string[]
  lastTestPassed: boolean | null
  headAtEnd: string | null
  lastErrorSig: string | null
  consecutiveErrors: number
  testFails: Record<string, number>
  escalated: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'model-selector': { badge: Badge; task: TaskState | null; prefixTokens: number; lastPromptTokens: number }
  }
}
