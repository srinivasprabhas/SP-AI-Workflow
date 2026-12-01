import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import {
  buildJevRequest, classifyPrompt, classifyWithBackend, decide, gateJev, JEV_ENDPOINT, JEV_MODEL, loadPolicy, parseJevResponse,
  type BackendContext, type Transport,
} from '../src/index.ts'

const policy = loadPolicy(readFileSync(new URL('../../../policy/model-selector.policy.yaml', import.meta.url), 'utf8'))

// Recorded-shape fixtures (TypeSafe API reference: answers keyed by question name). No network.
const answer = (choice: string, confidence = 0.86, sensitive = 0.05) => ({
  model: JEV_MODEL,
  answers: {
    route: { type: 'choice', choice, confidence, probabilities: { [choice]: 0.9 } },
    sensitive: { type: 'noul', noul: sensitive },
  },
  usage: { input_tokens: 412, output_tokens: 3 },
})
const transport = (status: number, body: unknown, delayMs = 0): Transport & { calls: { url: string; body: string }[] } => {
  const calls: { url: string; body: string }[] = []
  const t = (async req => {
    calls.push({ url: req.url, body: req.body })
    await new Promise(r => setTimeout(r, delayMs))
    return { status, text: typeof body === 'string' ? body : JSON.stringify(body) }
  }) as Transport & { calls: typeof calls }
  t.calls = calls
  return t
}
const ctx = (t: Transport, over: Partial<NonNullable<BackendContext['jev']>> = {}, extra: Partial<BackendContext> = {}): BackendContext => ({
  backend: 'jev', sessionFailures: 0,
  jev: { transport: t, apiKey: 'test-key', approved: true, sensitiveRepo: false, timeoutMs: 200, ...over },
  ...extra,
})
// "the account is ready" has no rule signal: unsure, so the backend is asked.
const UNCLEAR = 'the account is ready'
const unclear = () => classifyPrompt(UNCLEAR)

describe('request and response', () => {
  test('the payload carries only the prompt excerpt and the route options, with a pinned model', () => {
    const req = buildJevRequest('x'.repeat(2000), ['R2', 'R5'])
    expect(req.model).toBe('jev-1.14.0')
    expect(req.state.request).toHaveLength(600)
    expect(Object.keys(req.questions.route.criteria)).toEqual(['R2', 'R5'])
    expect(Object.keys(req)).toEqual(['model', 'state', 'questions'])
  })
  test('an answer outside the offered routes is a failure', () => {
    expect(parseJevResponse(answer('R3'), ['R2', 'R5'])).toEqual({ ok: false, reason: 'answer-outside-options' })
    expect(parseJevResponse({ nope: 1 }, ['R2'])).toEqual({ ok: false, reason: 'malformed-response' })
  })
})

describe('gates (checked per request)', () => {
  const ok = { sensitiveRepo: false, approved: true, apiKey: 'k', payloadText: 'fix the button', sessionFailures: 0 }
  test.each([
    [{ sensitiveRepo: true }, 'repo-marked-sensitive'],
    [{ approved: false }, 'repo-not-approved'],
    [{ apiKey: undefined }, 'no-api-key'],
    [{ sessionFailures: 3 }, 'skipped-after-3-failures'],
    [{ payloadText: 'deploy with token: abc123' }, 'secret-in-payload:assignment'],
  ])('%j → %s', (over, reason) => expect(gateJev({ ...ok, ...over })).toEqual({ ok: false, reason }))
  test('all clear', () => expect(gateJev(ok)).toEqual({ ok: true }))
})

describe('classifyWithBackend', () => {
  test('confident rules never call the backend', async () => {
    const t = transport(200, answer('R5'))
    const r = await classifyWithBackend('remove the banner from the settings page', classifyPrompt('remove the banner from the settings page'), ctx(t))
    expect(r.by).toBe('rules')
    expect(t.calls).toHaveLength(0)
  })
  test('an unclear prompt asks Jev at the TypeSafe endpoint and uses its route', async () => {
    const t = transport(200, answer('R5'))
    const r = await classifyWithBackend(UNCLEAR, unclear(), ctx(t))
    expect(t.calls[0]?.url).toBe(JEV_ENDPOINT)
    expect(r).toMatchObject({ by: 'jev', prediction: { route: 'R5' }, fallback: null })
  })
  test('the sensitive-change answer can only raise to R1', async () => {
    const r = await classifyWithBackend(UNCLEAR, unclear(), ctx(transport(200, answer('R5', 0.9, 0.92))))
    expect(r.prediction.route).toBe('R1')
  })
  test.each([
    ['http error', transport(500, 'oops'), 'jev-failed:http-500'],
    ['timeout', transport(200, answer('R5'), 1000), 'jev-failed:timeout'],
    ['answer outside the options', transport(200, answer('R3')), 'jev-failed:answer-outside-options'],
    ['malformed body', transport(200, 'not json'), 'jev-failed:'],
  ])('%s falls back to unsure (Opus) and counts as a failure', async (_n, t, reason) => {
    const r = await classifyWithBackend(UNCLEAR, unclear(), ctx(t))
    expect(r.by).toBe('unsure')
    expect(r.failed).toBe(true)
    expect(r.fallback).toContain(reason)
  })
  test('a failed gate never calls out, and falls back to Haiku when allowed', async () => {
    const t = transport(200, answer('R5'))
    const r = await classifyWithBackend(UNCLEAR, unclear(), ctx(t, { sensitiveRepo: true }, { haiku: async () => 'R2' }))
    expect(t.calls).toHaveLength(0)
    expect(r).toMatchObject({ by: 'haiku', prediction: { route: 'R2' }, fallback: 'repo-marked-sensitive', failed: false })
  })
  test('a secret in the prompt means no call', async () => {
    const t = transport(200, answer('R5'))
    const r = await classifyWithBackend('here is ghp_abcdefghijklmnopqrstuvwxyz123456 use it', classifyPrompt('here is ghp_abcdefghijklmnopqrstuvwxyz123456 use it'), ctx(t))
    expect(t.calls).toHaveLength(0)
    expect(r.fallback).toContain('secret-in-payload')
  })
  test('backend rules never asks anyone', async () => {
    const t = transport(200, answer('R5'))
    const r = await classifyWithBackend(UNCLEAR, unclear(), { ...ctx(t), backend: 'rules' })
    expect(r.by).toBe('unsure')
    expect(t.calls).toHaveLength(0)
  })
  test('floors are applied after Jev answers: a risky path still lifts the main model to Opus', async () => {
    const r = await classifyWithBackend(UNCLEAR, unclear(), ctx(transport(200, answer('R5'))))
    const d = decide({ classification: r.prediction.classification, context: { convTokens: 0, currentModel: 'opus' }, riskyPathFloor: 'opus' }, policy)
    expect(d.main).toBe('opus')
    const plain = decide({ classification: r.prediction.classification, context: { convTokens: 0, currentModel: 'opus' } }, policy)
    expect(plain.main).toBe('sonnet')
  })
})
