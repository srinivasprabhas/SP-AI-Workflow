// Parse Claude Code transcript JSONL (~/.claude/projects/<project>/<session>.jsonl and
// <session>/subagents/agent-*.jsonl) into prompts and API calls. Read-only.
import type { ToolCategory, Usage } from '@sp-ai-workflow/core'
import { emptyUsage } from '@sp-ai-workflow/core'
import { classifyTool, editedFile } from './tools.ts'

export type PromptOrigin = 'human' | 'notification' | 'peer' | 'coordinator' | 'unknown'

export type Prompt = {
  kind: 'prompt'
  ts: string
  text: string
  origin: PromptOrigin
  planMode: boolean
}

export type ApiCall = {
  kind: 'call'
  id: string
  ts: string
  agentId?: string
  model: string
  effort?: string
  planMode: boolean
  usage: Usage
  stopReason?: string
  tools: { name: string; category: ToolCategory; file?: string; isError?: boolean }[]
  text: string // visible text of the response (excerpt material)
  asksUser: boolean // AskUserQuestion, or text ending in a question
}

export type Boundary = { kind: 'boundary'; ts: string; reason: 'compact' }

export type Event = Prompt | ApiCall | Boundary

type Raw = Record<string, any>

const SYSTEM_TAG_RE = /<(system-reminder|command-[a-z]+|local-command-[a-z]+)>[\s\S]*?<\/\1>/g

export const promptText = (content: unknown): string => {
  let t = ''
  if (typeof content === 'string') t = content
  else if (Array.isArray(content))
    t = content
      .filter((b: Raw) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b: Raw) => b.text)
      .join('\n')
  return t.replace(SYSTEM_TAG_RE, '').trim()
}

const originOf = (r: Raw): PromptOrigin => {
  const k = r.origin?.kind
  if (k === 'human') return 'human'
  if (k === 'task-notification') return 'notification'
  if (k === 'peer') return 'peer'
  if (k === 'coordinator') return 'coordinator'
  // Older rows have no origin; promptSource 'sdk' is a typed prompt in the desktop app.
  if (!r.origin && (r.promptSource === 'sdk' || r.promptSource == null)) return 'human'
  return 'unknown'
}

const usageOf = (u: Raw | undefined): Usage => {
  if (!u) return emptyUsage()
  const cc = u.cache_creation ?? {}
  const w1h = cc.ephemeral_1h_input_tokens ?? 0
  const w5m = cc.ephemeral_5m_input_tokens ?? (u.cache_creation_input_tokens ?? 0) - w1h
  return {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite5m: Math.max(0, w5m),
    cacheWrite1h: w1h,
    thinking: u.output_tokens_details?.thinking_tokens ?? 0,
  }
}

/**
 * Parse one transcript file's lines into ordered events.
 * Assistant rows are stored one per content block; they are merged by message id
 * (usage is identical across a message's blocks, checked on the real data).
 */
export const parseLines = (lines: Iterable<string>, agentId?: string): Event[] => {
  const events: Event[] = []
  const calls = new Map<string, ApiCall>()
  const toolIndex = new Map<string, ApiCall['tools'][number]>()
  let planMode = false

  for (const line of lines) {
    if (!line.trim()) continue
    let r: Raw
    try {
      r = JSON.parse(line)
    } catch {
      continue
    }
    if (r.permissionMode) planMode = r.permissionMode === 'plan'

    if (r.type === 'system' && r.subtype === 'compact_boundary') {
      events.push({ kind: 'boundary', ts: r.timestamp, reason: 'compact' })
      continue
    }

    if (r.type === 'assistant' && r.message?.id) {
      const msg = r.message
      if (msg.model === '<synthetic>') continue
      let call = calls.get(msg.id)
      if (!call) {
        call = {
          kind: 'call',
          id: msg.id,
          ts: r.timestamp,
          agentId: agentId ?? r.agentId,
          model: msg.model,
          effort: r.effort ?? undefined,
          planMode,
          usage: usageOf(msg.usage),
          stopReason: msg.stop_reason ?? undefined,
          tools: [],
          text: '',
          asksUser: false,
        }
        calls.set(msg.id, call)
        events.push(call)
      }
      if (msg.stop_reason) call.stopReason = msg.stop_reason
      for (const b of msg.content ?? []) {
        if (b.type === 'text' && typeof b.text === 'string') call.text += (call.text ? '\n' : '') + b.text
        if (b.type === 'tool_use') {
          const t = { name: b.name, category: classifyTool(b.name, b.input), file: editedFile(b.name, b.input) }
          call.tools.push(t)
          if (b.id) toolIndex.set(b.id, t)
          if (b.name === 'AskUserQuestion') call.asksUser = true
        }
      }
      if (/\?\s*$/.test(call.text)) call.asksUser = true
      continue
    }

    if (r.type === 'user' && r.message) {
      const c = r.message.content
      if (Array.isArray(c)) {
        for (const b of c) {
          if (b?.type === 'tool_result' && b.tool_use_id) {
            const t = toolIndex.get(b.tool_use_id)
            if (t) t.isError = Boolean(b.is_error)
          }
        }
      }
      if (r.isMeta || r.isCompactSummary || r.isSidechain) continue
      const text = promptText(c)
      if (!text) continue
      events.push({ kind: 'prompt', ts: r.timestamp, text, origin: originOf(r), planMode })
    }
  }
  return events
}
