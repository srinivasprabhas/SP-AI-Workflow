import { expect, test } from 'claude-code/testing'

// Hooks registered here sit beneath the spike and stand for the engine.
const engineBottom = (on: Parameters<Parameters<typeof test>[1]>[1], withSubmit = true) => {
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  if (withSubmit) on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('model.complete', () => ({
    value: {
      isAnswered: true,
      text: 'bugfix',
      usage: { input_tokens: 40, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }))
  on('turn.complete', () => ({ text: '' }))
  on('turn.step', async function* (_$, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: `answered by ${e.model} at ${e.effort ?? 'default'}`,
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        model: e.model,
      },
    }
  })
}

const step = async ($: any, agentId?: string) => {
  const s = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'claude-opus-5-5',
    effort: 'high',
    messageCount: 1,
    ...(agentId ? { agentId } : {}),
  })
  let r = await s.next()
  while (!r.done) r = await s.next()
  return r.value
}

test('prompt.submit reads the text, strips tags and adds context', async ($, on) => {
  engineBottom(on, false)
  let seen: { text: string; context?: readonly string[] } | undefined
  on('prompt.submit', (_$, e) => {
    seen = { text: e.text, context: e.context }
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit({
    text: 'fix the typo #route=sonnet #effort=low',
    wait: false,
    origin: { kind: 'user' } as any,
  })
  expect(seen?.text).toBe('fix the typo')
  expect(seen?.context?.some(c => c.includes('PELICAN-7'))).toBe(true)
})

test('turn.step reroutes main-loop requests and sets effort', async ($, on) => {
  engineBottom(on)
  await $.prompt.submit({ text: 'x #route=sonnet #effort=low', wait: false, origin: { kind: 'user' } as any })
  const main = await step($)
  expect(main.answer).toBe('answered by sonnet at low')
  // A subagent's request is left alone unless #subroute is given.
  const sub = await step($, 'agent-1')
  expect(sub.answer).toBe('answered by claude-opus-5-5 at high')
})

test('the AbovePrompt badge shows the routed model on every surface', async ($, on) => {
  engineBottom(on)
  await $.prompt.submit({ text: 'x #route=sonnet', wait: false, origin: { kind: 'user' } as any })
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'routing-spike',
      surface,
      component: 'AbovePrompt',
      props: {} as any,
    })
    const row = await ui.find({ type: 'Text', text: /sonnet/ })
    expect(row?.text).toContain('→ sonnet · routed by spike')
    await ui.unmount()
  }
})
