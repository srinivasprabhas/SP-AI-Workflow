import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { loadPolicy } from '@sp-ai-workflow/model-selector'
import { evaluateTask, score, type LabelledTask } from '../src/counterfactual.ts'

const policy = loadPolicy(readFileSync(new URL('../../../policy/model-selector.policy.yaml', import.meta.url), 'utf8'))
const step = (agentId?: string, tools: string[] = ['edit'], cacheRead = 100_000) => ({
  ts: '', agentId, model: 'claude-opus-5-5', planMode: false, usageReported: true, tools,
  usage: { input: 0, output: 1000, cacheRead, cacheWrite5m: 0, cacheWrite1h: 0, thinking: 0 },
})
const task = (over: Record<string, unknown> = {}): LabelledTask => ({
  id: 't', split: 'tuning', features: { convAtStart: 0 },
  gold: { label: 'feature-small', scope: 'S', risk: 'low', clarity: 'clear', route: 'R5', success: true, by: 'claude-proposed' },
  steps: [step(), step(), step()], ...over,
}) as unknown as LabelledTask
const rho1 = { sonnet: 1, haiku: 1, scout: 1 }

describe('counterfactual pricing', () => {
  test('always-opus reprices to what ran', () => {
    // 3 × (100k × $0.2 + 1k × $20) / 1e6 = 3 × 0.04
    expect(evaluateTask(task(), 'always-opus', policy, rho1)!.cost).toBeCloseTo(0.12, 6)
  })
  test('a fresh routine edit runs on Sonnet with no switch cost', () => {
    const r = evaluateTask(task(), 'selector', policy, rho1)!
    expect(r).toMatchObject({ main: 'sonnet', switched: false })
    expect(r.cost).toBeLessThan(0.07)
  })
  test('in a long Opus context the selector keeps Opus (break-even)', () => {
    expect(evaluateTask(task({ features: { convAtStart: 300_000 } }), 'selector', policy, rho1)!.main).toBe('opus')
  })
  test('a failure costs an Opus redo under every policy (the work still gets done)', () => {
    const rho = { sonnet: 0.8, haiku: 0.8, scout: 0.8 }
    const withAdvisor = evaluateTask(task(), 'selector', policy, rho)!
    expect(withAdvisor.success).toBe(1)
    expect(withAdvisor.cost).toBeGreaterThan(evaluateTask(task(), 'selector', policy, rho1)!.cost)
    const sonnet = evaluateTask(task(), 'always-sonnet', policy, rho)!
    expect(sonnet.success).toBe(1)
    expect(sonnet.cost).toBeCloseTo(evaluateTask(task(), 'always-sonnet', policy, rho1)!.cost + 0.2 * 0.12, 6)
  })
  test('delegate-only keeps the main loop on Opus and downgrades read-only subagents where the route has scouts', () => {
    const t = task({ steps: [step(), step('a1', ['read']), step('a1', ['read'])] })
    expect(evaluateTask(t, 'delegate-only', policy, rho1)).toMatchObject({ main: 'opus', downgradedSubagents: false }) // R5: no scouts
    const r4 = evaluateTask({ ...t, gold: { ...t.gold, route: 'R4', scope: 'M' } }, 'delegate-only', policy, rho1)!
    expect(r4.downgradedSubagents).toBe(true)
  })
  test('unknown success is excluded', () => {
    const unknown = task({ gold: { ...task().gold, success: null } })
    expect(evaluateTask(unknown, 'selector', policy, rho1)).toBeNull()
    expect(score([task(), unknown], 'always-opus', policy, rho1).tasks).toBe(1)
  })
})
