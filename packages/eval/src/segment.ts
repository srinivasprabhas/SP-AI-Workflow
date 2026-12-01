// Task segmentation (SPEC r2 §6): follow-ups inherit the task; a new task starts at a
// session start, a compaction, or a typed prompt that doesn't read as a follow-up.
import { readsAsFollowUp } from '@sp-ai-workflow/model-selector'
import type { ApiCall, Event, Prompt } from './transcript.ts'

export type Turn = { prompt: Prompt; calls: ApiCall[] }
export type Segment = {
  index: number
  turns: Turn[]
  subagentCalls: ApiCall[]
  startReason: 'session-start' | 'compact' | 'new-subject'
}

export { wordCount } from '@sp-ai-workflow/model-selector'

/** True when a prompt continues the current task (§6 rule 3); the text rule is shared with the live mod. */
export const isFollowUp = (prompt: Prompt, previous: Turn | undefined): boolean => {
  if (!previous) return false
  // Anything not typed by the person (notifications, peer sessions, coordinators) continues the work in flight.
  if (prompt.origin !== 'human') return true
  const lastCall = previous.calls.at(-1)
  return readsAsFollowUp(prompt.text, { askedUser: Boolean(lastCall?.asksUser), open: lastCall?.stopReason === 'tool_use' })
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
