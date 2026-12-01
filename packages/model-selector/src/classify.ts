// Rules classifier (SPEC r2 §8): prompt text → route scores → a Classification for decide().
// Rules were written against the tuning split only (2026-12-01); the held-out split judges them.
// Each matching rule adds weight to one route and leaves a reason; the explanation lists them.
import type { Route } from '@sp-ai-workflow/core'
import type { Classification } from './decide.ts'

export type RouteScores = Record<Route, number>
export type Prediction = {
  route: Route
  confidence: number
  scores: RouteScores
  reasons: string[]
  classification: Classification
}

type Rule = { route: Route; weight: number; re: RegExp; why: string; unless?: RegExp }

const RULES: Rule[] = [
  // R1: actions on production, merges of numbered PRs, money custody, design work.
  { route: 'R1', weight: 3, re: /\b(merge|apply|deploy|release|turn\b.{0,30}\bon|migrat\w*)\b[^.?!]{0,60}\b(production|prod)\b|\b(production|prod)\b[^.?!]{0,40}\b(merge|deploy|ship|release|migrat\w*)\b/i, why: 'action on production', unless: /\b(not|don'?t|do not|never|no)\b[^.?!]{0,25}\b(production|prod)\b/i },
  { route: 'R1', weight: 3, re: /\bmerge\b[^.?!]{0,30}#\d+/i, why: 'merge a numbered PR' },
  { route: 'R1', weight: 2, re: /\b(escrow|smart contract|custody|hold (any of )?the (amount|funds|money)|private key|security|vulnerab\w*)\b/i, why: 'funds, contracts or security' },
  { route: 'R1', weight: 2, re: /\b(architecture|brainstorm\w*|rulebook|give options|options for|another block|design (a|the|an)\b|trade-?offs?)\b/i, why: 'design or options' },
  // R2: questions, status and explanations with no change asked for.
  { route: 'R2', weight: 2, re: /^\s*(what|why|how|is|are|was|were|do|does|did|can|could|which|where|when|who)\b|\?/i, why: 'a question', unless: /^\s*(please\s+)?(remove|add|make|change|move|put|fix|update|build|implement|create)\b/i },
  { route: 'R2', weight: 2, re: /\b(tell me|let me know|check and (tell|let)|explain|reply (with )?yes or no|give me (an? )?(entire |full )?(understanding|clarity|breakdown)|what percentage|name of the chat|read this repo\w*)\b/i, why: 'asks for an answer' },
  // R4: diagnosis of an unknown cause, planning, multi-place or large work.
  { route: 'R4', weight: 5, re: /\b(root cause|rca|bug reports?|triage|investigat\w*|check why|why (that|this|it|the)\b[^?]{0,60}|not working|working fine|stale|stagnant|settled properly|didn'?t happen|we are solving|the issues|these issues)\b/i, why: 'diagnose an unknown cause' },
  { route: 'R4', weight: 2, re: /(^\s*plan\b|\bplan (the|both|for|it|as|this|that|batch|finding|next)\b|\b(come up with|make|write) a plan\b)/i, why: 'plan first' },
  { route: 'R4', weight: 2, re: /\b(implement(ation)?|continue building|build it|reusable|adjustable)\b/i, why: 'build a larger piece' },
  { route: 'R4', weight: 1, re: /\b(all|every|everywhere|across|also in|pages also)\b/i, why: 'touches several places' },
  // R5: concrete edits, mostly UI and docs.
  { route: 'R5', weight: 2, re: /^\s*(please\s+)?(remove|add|make|change|move|put|show|update|fix|center|align|refine|replace|rename|save|modify|keep|use|push to staging|merge and)\b/i, why: 'opens with a concrete edit' },
  { route: 'R5', weight: 1, re: /\b(remove|add|make|change|move|put|center|align|replace|rename)\b/i, why: 'asks for an edit' },
  { route: 'R5', weight: 1, re: /\b(html|mobile view|web view|button|section|tab|page|card|variation|navbar|background|graph|pdf|sheet)\b/i, why: 'a UI or document target' },
]

/** Remove app-injected blocks and IDE notes; they describe context, not the ask. */
export const cleanPrompt = (text: string): string =>
  text
    .replace(/<(ide_opened_file|ide_selection|system-reminder)>[\s\S]*?<\/\1>/g, ' ')
    // Pasted text is often the actual ask: keep its start, drop the rest.
    .replace(/<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g, (_m, inner: string) => ` ${inner.slice(0, 600)} `)
    .replace(/\s+/g, ' ')
    .trim()

export const classifyPrompt = (rawText: string): Prediction => {
  const text = cleanPrompt(rawText)
  const words = (text.match(/\S+/g) ?? []).length
  const scores: RouteScores = { R1: 0, R2: 0, R3: 0, R4: 0, R5: 0 }
  const reasons: string[] = []
  for (const r of RULES) {
    if (r.re.test(text) && !(r.unless && r.unless.test(text))) {
      scores[r.route] += r.weight
      reasons.push(`${r.route}+${r.weight} ${r.why}`)
    }
  }
  if (words >= 100) {
    scores.R4 += 1
    reasons.push('R4+1 long prompt')
  }
  if (words <= 40 && scores.R5 > 0) {
    scores.R5 += 1
    reasons.push('R5+1 short edit')
  }
  const ranked = (Object.entries(scores) as [Route, number][]).sort((a, b) => b[1] - a[1])
  const [top, second] = [ranked[0]!, ranked[1]!]
  // Confidence from the margin between the top two routes; no signal at all is no confidence.
  const confidence = top[1] <= 0 ? 0 : Math.round((0.5 + (0.5 * (top[1] - second[1])) / top[1]) * 100) / 100
  const route = top[1] > 0 ? top[0] : 'R1'
  return { route, confidence, scores, reasons, classification: asClassification(route, confidence, words) }
}

/** The Classification decide() needs, consistent with the predicted route (§9.1 precedence). */
export const asClassification = (route: Route, confidence: number, words = 20): Classification => ({
  label: null,
  scope: route === 'R4' ? (words >= 100 ? 'L' : 'M') : route === 'R3' ? 'L' : 'S',
  risk: route === 'R1' ? 'high' : 'low',
  clarity: route === 'R4' ? 'partial' : 'clear',
  editsExpected: route !== 'R2',
  bulkMechanical: route === 'R3',
  confidence,
})

/** Below this a prediction is unsure (policy.confidence; Opus unless the probe resolves it). */
export const UNSURE = 0.7

export type ProbeSignals = {
  /** Tool categories used by the task's first main-loop requests (read, edit, test, run, …). */
  tools: string[]
  toolErrors: number
  readCount: number
}

/**
 * One re-evaluation after the first 1–2 steps (§8.4), from what the model actually did.
 * It only moves between neighbouring routes and never touches R1 (risk floors stay).
 */
export const probe = (p: Prediction, s: ProbeSignals): Prediction & { probed: string | null } => {
  const edits = s.tools.includes('edit')
  let next: Route = p.route
  let why: string | null = null
  const tests = s.tools.includes('test')
  if (p.confidence < UNSURE && p.scores.R1 === 0) {
    // No usable signal in the prompt (often a short, context-dependent ask): decide from what happened.
    ;[next, why] = edits ? ['R5', 'unsure prompt; edited in the first steps'] : tests || s.toolErrors > 0 ? ['R4', 'unsure prompt; tests or errors first'] : ['R2', 'unsure prompt; only read or answered']
  } else if (p.route === 'R2' && edits) [next, why] = ['R5', 'edited in the first steps']
  else if (p.route === 'R5' && !edits && (s.toolErrors > 0 || s.readCount >= 6)) [next, why] = ['R4', 'first steps are a wide read or hit errors']
  else if (p.route === 'R4' && !edits && s.tools.length === 0) [next, why] = ['R2', 'answered without tools']
  if (!why) return { ...p, probed: null }
  const confidence = Math.max(p.confidence, 0.75)
  return { ...p, route: next, confidence, reasons: [...p.reasons, `probe → ${next}: ${why}`], classification: asClassification(next, confidence), probed: why }
}
