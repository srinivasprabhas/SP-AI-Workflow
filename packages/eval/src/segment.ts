// Task segmentation (SPEC r2 §6): follow-ups inherit the task; a new task starts at a
// session start, a compaction, or a typed prompt that doesn't read as a follow-up.
import type { ApiCall, Event, Prompt } from './transcript.ts'

export type Turn = { prompt: Prompt; calls: ApiCall[] }
export type Segment = {
  index: number
  turns: Turn[]
  subagentCalls: ApiCall[]
  startReason: 'session-start' | 'compact' | 'new-subject'
}

const AFFIRM_RE =
  /^(y|yes|yep|yeah|ok|okay|sure|go|go ahead|do it|proceed|continue|approved?|lgtm|sounds good|looks good|perfect|great|thanks|thank you|please do|ship it|merge it|commit|push|retry|try again|again)\b/i
const FOLLOWUP_WORDS_RE = /\b(it|that|this|those|these|them|also|too|again|same|instead|now|then|above|previous)\b/i

const NEW_WORK_RE =
  /^(please\s+)?(plan|merge|ship|push|deploy|release|fix|add|build|create|implement|write|make|update|remove|delete|refactor|migrate|review|audit|check|investigate|debug|explain|show|find|list|design|test|run|set up|setup|install|upgrade|rename|document|draft|generate|analy[sz]e)\b/i

export const wordCount =(s: string): number => (s.trim().match(/\S+/g) ?? []).length

/** True when a typed prompt continues the current task (§6 rule 3, follow-up side). */
export const isFollowUp = (prompt: Prompt, previous: Turn | undefined): boolean => {
  if (!previous) return false
  // Anything not typed by the person (notifications, peer sessions, coordinators) continues the work in flight.
  if (prompt.origin !== 'human') return true
  const text = prompt.text.trim()
  const words = wordCount(text)
  if (AFFIRM_RE.test(text) && words <= 12) return true
  const lastCall = previous.calls.at(-1)
  if (lastCall?.asksUser) return true // an answer to the model's question
  if (words <= 12 && FOLLOWUP_WORDS_RE.test(text)) return true
  // Short instructions in a running session ("skip the CI", "Just reply yes or no") steer the
  // task in flight, unless they name new work (a verb below) or a new target (#123, a path).
  if (words <= 6 && !NEW_WORK_RE.test(text) && !/#\d+|\/|\.\w{1,4}\b/.test(text)) return true
  // An open turn (the model stopped mid-work, e.g. interrupted) is continued.
  if (lastCall && lastCall.stopReason === 'tool_use') return true
  return false
}

/** Group a main-session event stream into turns, then turns into task segments. */
export const segment = (mainEvents: Event[], subagentCalls: ApiCall[] = []): Segment[] => {
  const segments: Segment[] = []
  let current: Segment | undefined
  let pendingCompact = false
  let prevTurn: Turn | undefined

  for (const e of mainEvents) {
    if (e.kind === 'boundary') {
      pendingCompact = true
      continue
    }
    if (e.kind === 'prompt') {
      const turn: Turn = { prompt: e, calls: [] }
      const startReason: Segment['startReason'] | null = !current
        ? 'session-start'
        : pendingCompact
          ? 'compact'
          : isFollowUp(e, prevTurn)
            ? null
            : 'new-subject'
      if (startReason) {
        current = { index: segments.length, turns: [], subagentCalls: [], startReason }
        segments.push(current)
      }
      current!.turns.push(turn)
      prevTurn = turn
      pendingCompact = false
      continue
    }
    // An API call before any prompt (rare) is ignored; otherwise it belongs to the open turn.
    if (prevTurn) prevTurn.calls.push(e)
  }

  // Attribute subagent calls to the segment whose time window holds them.
  if (segments.length && subagentCalls.length) {
    const starts = segments.map(s => s.turns[0]!.prompt.ts)
    for (const c of subagentCalls) {
      let i = 0
      while (i + 1 < starts.length && starts[i + 1]! <= c.ts) i++
      segments[i]!.subagentCalls.push(c)
    }
  }
  return segments
}
