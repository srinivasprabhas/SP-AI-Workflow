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
}

declare module 'claude-code' {
  interface PluginState {
    'model-selector': { badge: Badge; task: TaskState | null; prefixTokens: number; lastPromptTokens: number }
  }
}
