import { describe, expect, test } from 'vitest'
import { classifyBash } from '../src/tools.ts'
import { parseLines } from '../src/transcript.ts'
import { segment } from '../src/segment.ts'
import { buildTask } from '../src/mine.ts'
import { stepKind } from '../src/report.ts'

// Synthetic transcript rows in Claude Code's shape. No user data.
const user = (ts: string, text: string, extra: object = {}) =>
  JSON.stringify({ type: 'user', timestamp: ts, origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra })
const toolResult = (ts: string, id: string, isError = false) =>
  JSON.stringify({ type: 'user', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'x' }] } })
const usage = { input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 20000, cache_creation_input_tokens: 5000, cache_creation: { ephemeral_1h_input_tokens: 5000, ephemeral_5m_input_tokens: 0 }, output_tokens_details: { thinking_tokens: 40 } }
const assistant = (ts: string, id: string, blocks: object[], stop = 'end_turn', model = 'claude-opus-5-5') =>
  blocks.map(b => JSON.stringify({ type: 'assistant', timestamp: ts, effort: 'high', message: { id, model, stop_reason: stop, usage, content: [b] } }))

const lines = [
  user('2026-11-01T10:00:00Z', 'Fix the off-by-one in paginate() in src/page.ts'),
  ...assistant('2026-11-01T10:00:01Z', 'm1', [{ type: 'thinking', thinking: '' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/r/src/page.ts' } }], 'tool_use'),
  toolResult('2026-11-01T10:00:02Z', 't1'),
  ...assistant('2026-11-01T10:00:03Z', 'm2', [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/r/src/page.ts' } }], 'tool_use'),
  toolResult('2026-11-01T10:00:04Z', 't2'),
  ...assistant('2026-11-01T10:00:05Z', 'm3', [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'npx vitest run' } }], 'tool_use'),
  toolResult('2026-11-01T10:00:06Z', 't3', true),
  ...assistant('2026-11-01T10:00:07Z', 'm4', [{ type: 'text', text: 'Fixed. Want me to commit?' }]),
  user('2026-11-01T10:01:00Z', 'yes'),
  ...assistant('2026-11-01T10:01:01Z', 'm5', [{ type: 'text', text: 'Committed.' }]),
  user('2026-11-01T10:05:00Z', 'Now write documentation for the whole CLI in docs/cli.md with every flag explained'),
  ...assistant('2026-11-01T10:05:01Z', 'm6', [{ type: 'text', text: 'Done.' }]),
  JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-11-01T10:06:00Z' }),
  user('2026-11-01T10:06:01Z', 'continue'),
  user('2026-11-01T10:07:00Z', 'meta row', { isMeta: true }),
]

describe('transcript parsing', () => {
  const events = parseLines(lines)
  test('merges content-block rows into one call per message id', () => {
    expect(events.filter(e => e.kind === 'call')).toHaveLength(6)
  })
  test('skips meta rows and keeps typed prompts', () => {
    expect(events.filter(e => e.kind === 'prompt').map(e => (e as any).text)).toEqual([
      'Fix the off-by-one in paginate() in src/page.ts', 'yes',
      'Now write documentation for the whole CLI in docs/cli.md with every flag explained', 'continue',
    ])
  })
  test('records tool errors from tool_result rows', () => {
    const m3 = events.find(e => e.kind === 'call' && e.id === 'm3') as any
    expect(m3.tools[0]).toMatchObject({ category: 'test', isError: true })
  })
})

describe('segmentation (§6)', () => {
  const segs = segment(parseLines(lines))
  test('an answer to the model question continues; a new long imperative starts a task; compaction starts a task', () => {
    expect(segs.map(s => [s.startReason, s.turns.length])).toEqual([
      ['session-start', 2], ['new-subject', 1], ['compact', 1],
    ])
  })
  test('builds a task case with tests, edits and cost', () => {
    const t = buildTask('proj', 's1', segs[0]!)
    expect(t.features).toMatchObject({ turns: 2, filesEdited: 1, testRuns: 1, testFailures: 1, mainCalls: 5 })
    expect(t.outcome.testsPassed).toBe(false)
    // 5 calls × (2×4 + 5000×8 + 20000×0.2 + 100×20) / 1e6
    expect(t.costUsdList).toBeCloseTo(5 * (8 + 40000 + 4000 + 2000) / 1e6, 6)
  })
})

describe('tool classification', () => {
  test.each([
    ['grep -rn foo src', 'read'], ['git status', 'read'], ['git commit -m x', 'git'],
    ['npm test', 'test'], ['pytest -q', 'test'], ['sed -i s/a/b/ f', 'edit'], ['echo hi > f.txt', 'edit'],
    ['python3 script.py', 'run'],
    ['S=/tmp/x; cd /r && git show HEAD:a.ts | sed -n 1,40p', 'read'],
    ['git -C /r grep -n foo', 'read'],
    ['grep -rn x src 2>/dev/null | head', 'read'],
    ['NODE_OPTIONS=--x npx vitest run a.test.ts 2>&1 | tail', 'test'],
    ["cat > /r/f.ts <<'EOF'\nconst a = 1 > 0\nEOF", 'edit'],
    ['curl -s https://example.com/api', 'read'],
    ['A=1', 'read'],
  ])('%s → %s', (cmd, cat) => expect(classifyBash(cmd)).toBe(cat))
  test('step kinds', () => {
    const base = { ts: '', model: 'm', planMode: false, usageReported: true, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0 } }
    expect(stepKind({ ...base, tools: ['read', 'web'] })).toBe('read-only')
    expect(stepKind({ ...base, tools: ['read', 'edit'] })).toBe('edit')
    expect(stepKind({ ...base, tools: [] })).toBe('answer')
  })
})

import { redact } from '../src/label.ts'
describe('redaction', () => {
  test.each([
    'abcd-x1y2z3 this is the password use it',
    'the password is hunter2x',
    'api_key=abc123',
    'token: ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  ])('masks %s', s => expect(redact(s)).toContain('[REDACTED]'))
  test('leaves ordinary text alone', () => expect(redact('merge PR 247 after deploy')).toBe('merge PR 247 after deploy'))
})

import { mineSession } from '../src/mine.ts'
import { mkdtempSync, writeFileSync as wf, mkdirSync as md } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as pj } from 'node:path'
describe('dedup across forked sessions', () => {
  test('a fork that copies history adds only its new task', () => {
    const dir = mkdtempSync(pj(tmpdir(), 'spw-'))
    md(dir, { recursive: true })
    const a = pj(dir, 'a.jsonl'); const b = pj(dir, 'b.jsonl')
    wf(a, lines.slice(0, 13).join('\n'))
    wf(b, [...lines.slice(0, 13), user('2026-11-02T09:00:00Z', 'Add a brand new export command to the CLI with tests please'), ...assistant('2026-11-02T09:00:01Z', 'm9', [{ type: 'text', text: 'Added.' }])].join('\n'))
    const seen = { calls: new Set<string>(), prompts: new Set<string>() }
    const first = mineSession({ project: 'p', sessionId: 'a', main: a, subagents: [] }, seen)
    const second = mineSession({ project: 'p', sessionId: 'b', main: b, subagents: [] }, seen)
    expect(first).toHaveLength(2)
    expect(second.map(t => t.promptExcerpt)).toEqual(['Add a brand new export command to the CLI with tests please'])
  })
})

import { isFollowUp } from '../src/segment.ts'
describe('segmentation fixes (step 2)', () => {
  const prev = { prompt: { kind: 'prompt' as const, ts: '', text: 'x', origin: 'human' as const, planMode: false }, calls: [] }
  const p = (text: string, origin: 'human' | 'peer' = 'human') => ({ kind: 'prompt' as const, ts: '', text, origin, planMode: false })
  test.each([['skip the CI', true], ['Just reply yes or no.', true], ['Skip smoke once', true], ['Merge #247', false],
    ['Plan the RC-1 fix next', false], ['explain this', true], ['Ship to staging', false]])('%s → follow-up %s', (t, f) =>
    expect(isFollowUp(p(t as string), prev)).toBe(f))
  test('app-injected events are not typed prompts', () => {
    const ev = parseLines([user('2026-11-01T10:00:00Z', '<side-sessions-event>None of the sessions…</side-sessions-event>')])
    expect((ev[0] as any).origin).toBe('peer')
  })
})

import { addToTotals, emptyTotals, normalizeAnthropicUsage } from '@sp-ai-workflow/core'
describe('usage normalisation (adapted from Harnest)', () => {
  test('missing counters are null, not 0', () => {
    const r = normalizeAnthropicUsage({ input_tokens: 5, output_tokens: 7 })!
    expect(r).toMatchObject({ input: 5, output: 7, cacheRead: null, cacheWrite1h: null, inputSemantics: 'exclusive' })
  })
  test('no usage at all is unreported and makes totals partial', () => {
    expect(normalizeAnthropicUsage(undefined)).toBeNull()
    const t = addToTotals(addToTotals(emptyTotals(), normalizeAnthropicUsage(usage)), null)
    expect(t).toMatchObject({ reportedAttempts: 1, unreportedAttempts: 1, partial: true, cacheRead: 20000 })
  })
  test('a complete report keeps totals whole', () => {
    expect(addToTotals(emptyTotals(), normalizeAnthropicUsage(usage)).partial).toBe(false)
  })
})
