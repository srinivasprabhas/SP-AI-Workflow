// Types for the bundled core (built from packages/model-selector and packages/core).
// Kept self-contained so the mod type-checks without the monorepo's sources.
export type ModelTier = 'haiku' | 'sonnet' | 'opus' | 'fable'
export type Route = 'R1' | 'R2' | 'R3' | 'R4' | 'R5'
export type Classification = { label: string | null; scope: string; risk: string; clarity: string; editsExpected: boolean; bulkMechanical: boolean; confidence: number }
export type Prediction = { route: Route; confidence: number; scores: Record<Route, number>; reasons: string[]; classification: Classification }
export type Decision = {
  policy: string
  route: { id: Route; by: 'tag' | 'unsure' | 'rules'; why: string[] }
  routeState: string
  apply: boolean
  main: ModelTier
  effort: string | null
  pattern: string
  subagents: { scouts: ModelTier | null; worker: ModelTier | null; planner: ModelTier | null }
  advisor: ModelTier | null
  considered: { selected: ModelTier; rejected: { model: ModelTier; reasons: string[] }[]; order: ModelTier[] }
  breakEven: unknown
  trace: string[]
}
export type LoadedPolicy = { id: string; version: string; confidence: number; breakEven: { expectedSteps: Record<Route, number> } } & Record<string, unknown>
export type Step = { ts: string; agentId?: string; model: string; effort?: string; planMode: boolean; usage: Record<string, number>; usageReported: boolean; stopReason?: string; tools: string[] }

export declare const POLICY_TEXT: string
export declare const UNSURE: number
export declare function loadPolicy(yamlText: string): LoadedPolicy
export declare function fnv1a(text: string): string
export declare function parseYaml(text: string): unknown
export declare function classifyPrompt(text: string): Prediction
export declare function probe(p: Prediction, s: { tools: string[]; toolErrors: number; readCount: number }): Prediction & { probed: string | null }
export declare function decide(input: {
  classification: Classification
  context: { convTokens: number; currentModel: ModelTier }
  tags?: { model?: ModelTier; manual?: boolean }
  riskyPathFloor?: ModelTier | null
}, policy: LoadedPolicy): Decision
export declare function parseTags(text: string): { text: string; tags: { model?: ModelTier; manual?: boolean; auto?: boolean; newTask?: boolean } }
export declare function readsAsFollowUp(text: string, previous: { askedUser: boolean; open: boolean } | null): boolean
export declare function isInjected(text: string): boolean
export declare function tierOf(model: string): ModelTier
export declare function badgeText(b: { decision: Decision; actual: ModelTier; mode: 'shadow' | 'manual'; probed?: string | null; freshHint?: number | null }): string
export declare function contextLine(d: Decision, actual: ModelTier): string
export declare function freshContextSaving(convTokens: number, steps: number): number
export declare function classifyTool(name: string, input: unknown): string
export declare function editedFile(name: string, input: unknown): string | undefined
export declare function liveRow(t: {
  id: string; sessionId: string; repoId: string; startedAt: string; endedAt: string; promptExcerpt: string
  actual: ModelTier; decision: Decision; probedDecision: Decision | null; probed: string | null; steps: Step[]
  testRuns: number; testFailures: number; toolErrors: number; overrideTag: ModelTier | 'manual' | null
}, policyVersion: string): Record<string, unknown>
