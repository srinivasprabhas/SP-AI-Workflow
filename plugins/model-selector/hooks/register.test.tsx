import { expect, test } from 'claude-code/testing'

// Hooks registered here sit beneath the mod and stand for the engine.
const SHADOW = 'modelSelector:\n  mode: shadow\n  spoolDir: /spool\n  riskyPaths:\n    - { glob: "db/migrations/**", minModel: opus }\n'

type Seen = { steps: { model: string; effort: unknown }[]; submits: { text: string; context?: readonly string[] }[]; writes: { path: string; text: string }[]; toasts: string[] }

const engine = (on: any, config: string | null): Seen => {
  const seen: Seen = { steps: [], submits: [], writes: [], toasts: [] }
  on('session.start', (_$: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('fs.read', () => (config === null ? { deny: 'ENOENT: no such file' } : { value: config }))
  on('fs.write', (_$: unknown, e: any) => { seen.writes.push({ path: e.path, text: e.text }); return { value: undefined } })
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/home/u\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('command.register', () => ({ value: { command: 'selector-why' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', (_$: unknown, e: any) => { seen.toasts.push(String(e.text ?? e)); return { value: undefined } })
  on('prompt.submit', (_$: unknown, e: any) => { seen.submits.push({ text: e.text, context: e.context }); return { text: e.text, context: e.context } })
  on('turn.complete', () => ({ text: '' }))
  on('turn.step', async function* (_$: unknown, e: any) {
    seen.steps.push({ model: e.model, effort: e.effort })
    return {
      turnId: e.turnId, index: e.index, answer: 'done', toolUses: [{ name: 'Edit', input: { file_path: '/repo/src/a.ts' } }], stopReason: 'end_turn',
      usage: { input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 30000, cache_creation_input_tokens: 500, ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 500, model: e.model },
    }
  })
  return seen
}

const submit = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'user' } })
const step = async ($: any, index = 0) => {
  const s = $.turn.step({ turnId: 't1', index, model: 'claude-opus-5-5', effort: 'high', messageCount: 3 })
  let r = await s.next()
  while (!r.done) r = await s.next()
  return r.value
}
const start = ($: any) => $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

test('shadow mode classifies, badges and adds one context line, and never reroutes', async ($, on) => {
  const seen = engine(on, SHADOW)
  await start($)
  await submit($, 'remove the banner from the settings page')
  expect(seen.submits[0]?.context?.some(c => c.includes('shadow mode') && c.includes('nothing is rerouted'))).toBe(true)
  await step($, 0)
  await step($, 1)
  // The engine beneath received the request exactly as built: same model, same effort.
  expect(seen.steps).toEqual([{ model: 'claude-opus-5-5', effort: 'high' }, { model: 'claude-opus-5-5', effort: 'high' }])
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ plugin: 'model-selector', surface, component: 'AbovePrompt', props: {} as any })
    const row = await ui.find({ type: 'Text', text: /shadow/ })
    expect(row?.text).toContain('would route → Sonnet · R5 routine-edit')
    await ui.unmount()
  }
})

test('a follow-up keeps the task; a model tag is stripped and starts a new one, still without rerouting', async ($, on) => {
  const seen = engine(on, SHADOW)
  await start($)
  await submit($, 'remove the banner from the settings page')
  await submit($, 'yes, go ahead')
  expect(seen.submits[1]?.context ?? []).toEqual([]) // no new task, no new context line
  await submit($, '#opus plan the cache rewrite')
  expect(seen.submits[2]?.text).toBe('plan the cache rewrite')
  await step($, 0)
  expect(seen.steps.at(-1)).toEqual({ model: 'claude-opus-5-5', effort: 'high' })
})

test('the outcome row is written at turn end, with the policy version and no prompt text by default', async ($, on) => {
  const seen = engine(on, SHADOW)
  await start($)
  await submit($, 'find the root cause of the failing checkout')
  await step($, 0)
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done' } as any)
  const w = seen.writes.at(-1)!
  expect(w.path).toMatch(/^\/spool\/[0-9a-f]+\.json$/)
  const row = JSON.parse(w.text)
  expect(row).toMatchObject({ source: 'live', route: 'R4', promptExcerpt: '' })
  expect(row.policyVersion).toMatch(/^0\.1\.0\+[0-9a-f]{6}$/)
  expect(row.steps).toHaveLength(1)
})

test('no config file: the selector is off and leaves prompts alone', async ($, on) => {
  const seen = engine(on, null)
  await start($)
  await submit($, 'remove the banner from the settings page')
  expect(seen.submits[0]).toEqual({ text: 'remove the banner from the settings page', context: undefined })
  const ui = await $.ui.mount({ plugin: 'model-selector', surface: 'terminal', component: 'AbovePrompt', props: {} as any })
  expect(await ui.find({ type: 'Text', text: /shadow/ })).toBeUndefined()
  await ui.unmount()
})

test('an unknown config field turns the selector off and says why (fail-closed)', async ($, on) => {
  const seen = engine(on, 'modelSelector:\n  mode: shadow\n  turbo: true\n')
  await start($)
  expect(seen.toasts.join(' ')).toContain('unknown field turbo')
  await submit($, 'remove the banner')
  expect(seen.submits[0]?.context).toBeUndefined()
})
