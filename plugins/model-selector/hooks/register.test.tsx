import { expect, test } from 'claude-code/testing'
import { fnv1a } from './vendor/selector.js'

// Hooks registered here sit beneath the mod and stand for the engine.
const SHADOW = 'modelSelector:\n  mode: shadow\n  spoolDir: /spool\n  riskyPaths:\n    - { glob: "db/migrations/**", minModel: opus }\n'

type Seen = {
  steps: { model: string; effort: unknown }[]; submits: { text: string; context?: readonly string[] }[]
  writes: { path: string; text: string }[]; toasts: string[]; fetches: { url: string; auth?: string; body?: string }[]; classifies: number
  spawns: { type: string; model?: string }[]; appends: string[]; agents: string[]
}
type Opts = { env?: Record<string, string>; approvals?: string; fetch?: (url: string) => unknown; classify?: string; sessionModel?: string }

const engine = (on: any, config: string | null, opts: Opts = {}): Seen => {
  const seen: Seen = { steps: [], submits: [], writes: [], toasts: [], fetches: [], classifies: 0, spawns: [], appends: [], agents: [] }
  on('agent.spawn', (_$: unknown, e: any) => { seen.spawns.push({ type: e.subagentType, model: e.model }); return { model: e.model ?? 'inherit', agentId: 'a1' } })
  on('agent.register', (_$: unknown, e: any) => { seen.agents.push(e.name); return { value: { agent: e.name } } })
  on('session.append', (_$: unknown, e: any, next: any) => { seen.appends.push(e.message.content[0].text); return next(e) })
  on('process.run', (_$: unknown, e: any) => ({ value: { exitCode: 0, stdout: e.argv?.[0] === 'git' ? 'abc123\n' : '/home/u\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  const env: Record<string, string> = { HOME: '/home/u', ...opts.env }
  on('env.get', (_$: unknown, e: any) => ({ value: env[e.name] }))
  on('http.fetch', (_$: unknown, e: any) => {
    seen.fetches.push({ url: e.url, auth: e.init?.headers?.authorization, body: e.init?.body })
    return opts.fetch ? opts.fetch(e.url) : { deny: 'no network in tests' }
  })
  on('model.classify', () => { seen.classifies++; return { value: opts.classify } })
  on('session.start', (_$: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.model', () => ({ value: opts.sessionModel ?? 'claude-opus-5-5' }))
  on('fs.read', (_$: unknown, e: any) => {
    if (String(e.path).endsWith('approvals.yaml')) return opts.approvals ? { value: opts.approvals } : { deny: 'ENOENT: no such file' }
    return config === null ? { deny: 'ENOENT: no such file' } : { value: config }
  })
  on('fs.write', (_$: unknown, e: any) => { seen.writes.push({ path: e.path, text: e.text }); return { value: undefined } })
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
const step = async ($: any, index = 0, model = 'claude-opus-5-5') => {
  const s = $.turn.step({ turnId: 't1', index, model, effort: 'high', messageCount: 3 })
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

// ---- Jev backend (SPEC r3 §8.6): fixtures only, no network ----------------------------------------
const JEV = SHADOW.replace('  mode: shadow\n', '  mode: shadow\n  classifier: { backend: jev, timeoutMs: 300 }\n')
const UNCLEAR = 'the account is ready'
const jevOk = (choice: string) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ model: 'jev-1.14.0', answers: { route: { type: 'choice', choice, confidence: 0.88, probabilities: { [choice]: 0.9 } }, sensitive: { type: 'noul', noul: 0.04 } }, usage: { input_tokens: 400, output_tokens: 2 } }) } })
const badgeOn = async ($: any) => {
  const ui = await $.ui.mount({ plugin: 'model-selector', surface: 'terminal', component: 'AbovePrompt', props: {} as any })
  const row = await ui.find({ type: 'Text', text: /shadow/ })
  await ui.unmount()
  return row?.text ?? ''
}
// The approvals file lists repo ids (fnv1a of the repo root), computed the way the mod does.
const repoApproval = async (): Promise<string> => `jev:\n  - "${fnv1a('/repo')}"\n`

test('jev with no API key: no network call, falls back (to Haiku, as configured) and logs why', async ($, on) => {
  const seen = engine(on, JEV, { approvals: await repoApproval(), classify: 'R2' })
  await start($)
  await submit($, UNCLEAR)
  expect(seen.fetches).toHaveLength(0)
  expect(seen.classifies).toBe(1)
  await step($, 0)
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done' } as any)
  const row = JSON.parse(seen.writes.at(-1)!.text)
  expect(row.features).toMatchObject({ backendBy: 'haiku', backendFallback: 'no-api-key' })
})

test('jev on a repo marked sensitive: never called, even with a key and approval', async ($, on) => {
  const seen = engine(on, JEV.replace('  mode: shadow\n', '  mode: shadow\n  sensitive: true\n'), { env: { TYPESAFE_API_KEY: 'test-key' }, approvals: await repoApproval(), fetch: () => jevOk('R5') })
  await start($)
  await submit($, UNCLEAR)
  expect(seen.fetches).toHaveLength(0)
})

test('jev without the per-repo approval: never called', async ($, on) => {
  const seen = engine(on, JEV, { env: { TYPESAFE_API_KEY: 'test-key' }, fetch: () => jevOk('R5') })
  await start($)
  await submit($, UNCLEAR)
  expect(seen.fetches).toHaveLength(0)
})

test('jev approved, with a key: one call to TypeSafe with a bearer key, and its route reaches the badge', async ($, on) => {
  const seen = engine(on, JEV, { env: { TYPESAFE_API_KEY: 'test-key' }, approvals: await repoApproval(), fetch: () => jevOk('R5') })
  await start($)
  await submit($, UNCLEAR)
  expect(seen.fetches).toHaveLength(1)
  expect(seen.fetches[0]).toMatchObject({ url: 'https://api.typesafe.ai/v1/systemone', auth: 'Bearer test-key' })
  expect(JSON.parse(seen.fetches[0]!.body!).state.request).toBe(UNCLEAR)
  expect(await badgeOn($)).toContain('R5 routine-edit')
  // Shadow mode still: the request goes out unchanged.
  await step($, 0)
  expect(seen.steps.at(-1)).toEqual({ model: 'claude-opus-5-5', effort: 'high' })
})

test('jev failing (network refused): falls back to unsure → Opus, routing never breaks', async ($, on) => {
  const seen = engine(on, JEV.replace('backend: jev', 'backend: jev'), { env: { TYPESAFE_API_KEY: 'test-key' }, approvals: await repoApproval() })
  await start($)
  await submit($, UNCLEAR)
  expect(seen.fetches).toHaveLength(1)
  expect(await badgeOn($)).toContain('unsure → Opus')
})

test('an unknown classifier field turns the selector off (fail-closed)', async ($, on) => {
  const seen = engine(on, SHADOW.replace('  mode: shadow\n', '  mode: shadow\n  classifier: { backend: jev, apiKey: oops }\n'))
  await start($)
  expect(seen.toasts.join(' ')).toContain('unknown field classifier.apiKey')
})

// ---- r4: P0 baseline and measurement logging (SPEC §25) ---------------------------------------------
const P0 = SHADOW.replace('  mode: shadow\n', '  mode: p0\n')
const spawn = ($: any, subagentType: string, model?: string) =>
  $.agent.spawn({ tool_use_id: 'tu1', prompt: 'look around', description: 'd', subagentType, provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-5', background: false, fork: false, ...(model ? { model } : {}) })
const toolCall = ($: any, input: Record<string, unknown>) => $.tool.call(input)

test('P0: main-loop requests run on Sonnet, the badge and context say so, and the advisor is registered', async ($, on) => {
  const seen = engine(on, P0)
  await start($)
  expect(seen.agents).toContain('sp-advisor')
  await submit($, 'remove the banner from the settings page')
  expect(seen.submits[0]?.context?.some(c => c.includes('P0 baseline') && c.includes('runs on Sonnet'))).toBe(true)
  await step($, 0)
  await step($, 1)
  expect(seen.steps.map(x => x.model)).toEqual(['sonnet', 'sonnet'])
  expect(await badgeOn($)).toBe('')
  const ui = await $.ui.mount({ plugin: 'model-selector', surface: 'terminal', component: 'AbovePrompt', props: {} as any })
  expect((await ui.find({ type: 'Text', text: /P0/ }))?.text).toContain('→ P0 · Sonnet · classifier would: R5 → Sonnet')
  await ui.unmount()
})

test('P0: #opus and a risky path raise the task to Opus', async ($, on) => {
  const seen = engine(on, P0)
  await start($)
  await submit($, '#opus plan the cache rewrite')
  await step($, 0)
  await submit($, 'add a column in db/migrations/0042_add_col.sql')
  await step($, 0)
  // The session already runs on Opus, so no rewrite is needed: both requests stay on Opus.
  expect(seen.steps.map(x => /opus/.test(x.model))).toEqual([true, true])
})

test('P0: on a Sonnet-default session, #opus rewrites that task to Opus', async ($, on) => {
  const seen = engine(on, P0, { sessionModel: 'claude-sonnet-5-5' })
  await start($)
  await submit($, '#opus plan the cache rewrite')
  await step($, 0, 'claude-sonnet-5-5')
  expect(seen.steps[0]?.model).toBe('opus')
  await submit($, 'remove the banner from the settings page')
  await step($, 0, 'claude-sonnet-5-5')
  expect(seen.steps[1]?.model).toBe('claude-sonnet-5-5') // already on Sonnet: no rewrite needed
})

test('P0: read-only subagents on Haiku, others on Sonnet, caller-set models left alone; shadow changes none', async ($, on) => {
  const seen = engine(on, P0)
  await start($)
  await submit($, 'find the root cause of the failing checkout')
  await spawn($, 'Explore')
  await spawn($, 'general-purpose')
  await spawn($, 'general-purpose', 'opus')
  expect(seen.spawns.map(x => x.model)).toEqual(['haiku', 'sonnet', 'opus'])
})

test('shadow: subagent and main models are never changed', async ($, on) => {
  const seen = engine(on, SHADOW)
  await start($)
  await submit($, 'find the root cause of the failing checkout')
  await spawn($, 'Explore')
  await step($, 0)
  expect(seen.spawns[0]?.model).toBeUndefined()
  expect(seen.steps[0]?.model).toBe('claude-opus-5-5')
  expect(seen.agents).toEqual([])
})

test('P0: two failed runs of the same test escalate once, as a clean-restart note naming the advisor', async ($, on) => {
  const seen = engine(on, P0)
  on('tool.call', () => ({ result: {}, isError: true, text: 'FAIL src/a.test.ts: expected 3 got 4' }))
  await start($)
  await submit($, 'fix the off-by-one in paginate')
  await toolCall($, { tool: 'Bash', command: 'npx vitest run src/a.test.ts' })
  await toolCall($, { tool: 'Bash', command: 'npx vitest run src/a.test.ts' })
  await toolCall($, { tool: 'Bash', command: 'npx vitest run src/a.test.ts' })
  expect(seen.appends).toHaveLength(1)
  expect(seen.appends[0]).toContain('sp-advisor')
  expect(seen.appends[0]).toContain('two failed runs of the same test')
  await step($, 0)
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done' } as any)
  const row = JSON.parse(seen.writes.at(-1)!.text)
  expect(row.outcome).toMatchObject({ escalated: true, testsPassed: false })
  expect(row.events.map((x: any) => x.kind)).toContain('escalation')
})

test('shadow: an escalation trigger is only logged (escalation-would), no note is added', async ($, on) => {
  const seen = engine(on, SHADOW)
  on('tool.call', () => ({ result: {}, isError: true, text: 'boom' }))
  await start($)
  await submit($, 'fix the off-by-one in paginate')
  for (let i = 0; i < 3; i++) await toolCall($, { tool: 'Bash', command: 'npx vitest run' })
  expect(seen.appends).toHaveLength(0)
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done' } as any)
  expect(JSON.parse(seen.writes.at(-1)!.text).events.map((x: any) => x.kind)).toContain('escalation-would')
})

test('M1: the row logs classifier route and confidence, edited files and HEAD; a quick re-ask marks the previous task', async ($, on) => {
  const seen = engine(on, SHADOW)
  on('tool.call', () => ({ result: {} }))
  await start($)
  await submit($, 'fix the export button alignment on the reports page')
  await toolCall($, { tool: 'Edit', file_path: '/repo/src/reports.tsx', old_string: 'a', new_string: 'b' })
  await step($, 0)
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done' } as any)
  const first = JSON.parse(seen.writes.at(-1)!.text)
  expect(first.confidence).toBeGreaterThan(0)
  expect(first.features).toMatchObject({ classifierRoute: 'R5', editedFiles: 1, headAtEnd: 'abc123', arm: 'shadow' })
  await submit($, 'the export button alignment on the reports page is still wrong, fix it properly')
  const reasked = seen.writes.map(w => JSON.parse(w.text)).filter(r => r.id === first.id).at(-1)
  expect(reasked.events.map((x: any) => x.kind)).toContain('reask')
})
