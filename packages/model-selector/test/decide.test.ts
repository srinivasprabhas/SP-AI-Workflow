import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { breakEven, decide, deriveRoute, loadPolicy, type Classification } from '../src/index.ts'

const policyText = readFileSync(new URL('../../../policy/model-selector.policy.yaml', import.meta.url), 'utf8')
const policy = loadPolicy(policyText)
const enabled = loadPolicy(policyText.replace(/state: shadow/g, 'state: enabled'))

const c = (over: Partial<Classification> = {}): Classification => ({
  label: 'feature-small', scope: 'S', risk: 'low', clarity: 'clear', editsExpected: true, bulkMechanical: false, confidence: 0.9, ...over,
})
const fresh = { convTokens: 2_000, currentModel: 'opus' as const }

describe('policy loading (fail-closed)', () => {
  test('the shipped policy validates and gets a version+hash id', () => {
    expect(policy.id).toMatch(/^0\.1\.0\+[0-9a-f]{6}$/)
  })
  test('an unknown field rejects the whole file', () => {
    expect(() => loadPolicy(policyText.replace('confidence: 0.7', 'confidence: 0.7\nturbo: true'))).toThrow(/unknown field "turbo"/)
  })
  test('a bad model name is refused', () => {
    expect(() => loadPolicy(policyText.replace('main: sonnet', 'main: gpt'))).toThrow(/routes\.R2\.main/)
  })
})

describe('routes by precedence', () => {
  test.each([
    [{ risk: 'high' as const }, 'R1'],
    [{ label: 'architecture' as const }, 'R1'],
    [{ confidence: 0.5 }, 'R1'],
    [{ label: 'explore' as const, editsExpected: false }, 'R2'],
    [{ label: 'bug-unknown' as const, editsExpected: false }, 'R4'], // diagnosis without edits (accepted labels)
    [{ scope: 'L' as const, bulkMechanical: true }, 'R3'],
    [{ scope: 'M' as const }, 'R4'],
    [{ clarity: 'vague' as const }, 'R4'],
    [{}, 'R5'],
  ])('%j → %s', (over, route) => expect(deriveRoute(c(over), policy).id).toBe(route))
})

describe('decide() explains itself', () => {
  test('routine edit in a fresh context → Sonnet, with Haiku rejected by route and floor', () => {
    const d = decide({ classification: c(), context: fresh }, enabled)
    expect(d).toMatchObject({ main: 'sonnet', apply: true, route: { id: 'R5' }, effort: null, effortSource: 'fixed' })
    expect(d.considered.rejected).toContainEqual({ model: 'haiku', reasons: ['below-route-model', 'below-main-floor'] })
  })
  test('a small task in a long Opus context stays on Opus (break-even)', () => {
    const d = decide({ classification: c(), context: { convTokens: 250_000, currentModel: 'opus' } }, enabled)
    expect(d.main).toBe('opus')
    expect(d.breakEven).toMatchObject({ from: 'opus', to: 'sonnet', ok: false })
    expect(d.considered.rejected).toContainEqual({ model: 'sonnet', reasons: ['break-even-fails'] })
  })
  test('shadow routes decide but do not apply', () => {
    const d = decide({ classification: c(), context: fresh }, policy)
    expect(d).toMatchObject({ main: 'sonnet', apply: false, routeState: 'shadow' })
  })
  test('a risky-path floor raises the main model and the advisor', () => {
    const d = decide({ classification: c(), context: fresh, riskyPathFloor: 'opus' }, enabled)
    expect(d).toMatchObject({ main: 'opus', advisor: 'opus' })
    expect(d.considered.rejected.find(r => r.model === 'sonnet')?.reasons).toContain('below-risky-path-floor')
  })
  test('#haiku keeps the main loop at the Sonnet floor and puts subagents on Haiku (§5.3), unless allowHaikuMain', () => {
    const d = decide({ classification: c(), context: fresh, tags: { model: 'haiku' } }, enabled)
    expect(d.main).toBe('sonnet')
    expect(d.subagents).toMatchObject({ scouts: 'haiku', worker: 'haiku' })
    expect(decide({ classification: c(), context: fresh, tags: { model: 'haiku' }, allowHaikuMain: true }, enabled).main).toBe('haiku')
  })
  test('#opus skips break-even', () => {
    expect(decide({ classification: c(), context: { convTokens: 900_000, currentModel: 'sonnet' }, tags: { model: 'opus' } }, enabled).main).toBe('opus')
  })
  test('auto effort = max(route tier, difficulty), capped at high; a tag wins', () => {
    expect(decide({ classification: c({ scope: 'XS' }), context: fresh, effortMode: 'auto' }, enabled).effort).toBe('medium')
    expect(decide({ classification: c({ scope: 'L' }), context: fresh, effortMode: 'auto' }, enabled).effort).toBe('high')
    expect(decide({ classification: c(), context: fresh, effortMode: 'auto', tags: { effort: 'max' } }, enabled).effort).toBe('max')
  })
})

test('break-even worked example from SPEC §11.3 (50k context, Opus → Sonnet)', () => {
  const b = breakEven('opus', 'sonnet', 50_000, 30, 500, 1.5)
  expect(b.switchCost).toBeCloseTo(0.2, 6)
  expect(b.saving).toBeCloseTo(0.01, 6)
  expect(b.ok).toBe(false) // 30 × $0.01 = $0.30 = 1.5 × $0.20, not greater
})
