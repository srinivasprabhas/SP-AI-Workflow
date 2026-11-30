// Throwaway routing spike for SP-AI-Workflow's model selector.
// Not production code. Every observation is written with $.ui.log, which a
// `claude -p --output-format stream-json` host receives as `ui_log` lines.
//
// Prompt tags (stripped before the model sees the prompt):
//   #route=<model>   reroute this prompt's main-loop requests (one turn only)
//   #effort=<level>  set effort on this prompt's main-loop requests
//   #agent=<model>   set the model of any subagent spawned during this prompt
//   #subroute=<model> reroute subagent requests at turn.step as well
//   #classify        run a Haiku $.model.complete classifier and log it
import { atom, update, read } from 'claude-code'
import type { Register, ModelEffort } from 'claude-code'

import type { Badge } from '../types'

const badge = atom({ plugin: 'routing-spike', key: 'badge' } as const, null as Badge)

type Plan = {
  route?: string
  effort?: ModelEffort
  agent?: string
  subroute?: string
  classify: boolean
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

const parse = (text: string): { plan: Plan; text: string } => {
  const plan: Plan = { classify: false }
  const clean = text
    .replace(/#(route|effort|agent|subroute)=([\w.-]+)/g, (_m, k: string, v: string) => {
      if (k === 'effort') {
        if ((LEVELS as readonly string[]).includes(v)) plan.effort = v as ModelEffort
      } else {
        plan[k as 'route' | 'agent' | 'subroute'] = v
      }
      return ''
    })
    .replace(/#classify\b/g, () => {
      plan.classify = true
      return ''
    })
    .trim()
  return { plan, text: clean }
}

const usageLine = (u: unknown) => JSON.stringify(u)

export const register: Register = on => {
  // Module variables reset on reload; fine for a spike.
  let plan: Plan = { classify: false }

  on('prompt.submit', async ($, e, next) => {
    if (e.command) return next(e)
    const parsed = parse(e.text)
    plan = parsed.plan
    $.ui.log(
      `SPIKE prompt.submit seen chars=${e.text.length} plan=${JSON.stringify(plan)} sessionModel=${await $.session.model()}`,
    )

    const context = [
      ...(e.context ?? []),
      'routing-spike context: the verification word for this session is PELICAN-7.',
    ]

    if (plan.classify) {
      const r = await $.model.complete({
        model: 'haiku',
        prompt: `Classify this coding request as exactly one word: typo, bugfix, feature, refactor, question.\n\nRequest: ${parsed.text}`,
        maxTokens: 10,
        effort: 'low',
        timeoutMs: 15000,
      })
      $.ui.log(
        `SPIKE model.complete isAnswered=${r.isAnswered} text=${r.isAnswered ? JSON.stringify(r.text) : r.reason} usage=${usageLine(r.usage)}`,
      )
    }

    const model = plan.route ?? (await $.session.model())
    await update($, badge, () => ({
      model,
      label: plan.route ? 'routed by spike' : 'session model',
      why: plan.effort ? `effort ${plan.effort}` : 'no tag',
    }))
    $.ui.status(`→ ${model} · ${plan.route ? 'spike route' : 'unchanged'}`)

    return next({ ...e, text: parsed.text, context })
  })

  on('turn.step', async function* ($, e, next) {
    const isMain = e.agentId === undefined
    const model = isMain ? (plan.route ?? e.model) : (plan.subroute ?? e.model)
    const effort = isMain && plan.effort ? plan.effort : e.effort
    const out = { ...e, model, effort }
    const r = yield* next(out)
    $.ui.log(
      `SPIKE turn.step agent=${e.agentId ?? 'main'} idx=${e.index} msgs=${e.messageCount} inModel=${e.model} outModel=${model} inEffort=${e.effort ?? '-'} outEffort=${effort ?? '-'} stop=${r.stopReason} usage=${usageLine(r.usage)}`,
    )
    return r
  })

  on('agent.spawn', async ($, e, next) => {
    $.ui.log(
      `SPIKE agent.spawn type=${e.subagentType} fork=${e.fork} inModel=${e.model ?? '-'} parentModel=${e.parentModel} setModel=${plan.agent ?? '-'}`,
    )
    return next(plan.agent && !e.fork ? { ...e, model: plan.agent } : e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    $.ui.log(`SPIKE turn.complete reason=${e.reason} sessionModelAfter=${await $.session.model()}`)
    plan = { classify: false }
    return r
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const b = await read($, badge)
    if (b === null) return next(e)
    const { Text } = $.ui.resolve(e)
    return (
      <Text dimColor>
        → {b.model} · {b.label} · {b.why}
      </Text>
    )
  })
}
