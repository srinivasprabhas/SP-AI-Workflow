import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { badgeText, classifyPrompt, contextLine, decide, isInjected, loadPolicy, parseTags, readsAsFollowUp, tierOf } from '../src/index.ts'

const policy = loadPolicy(readFileSync(new URL('../../../policy/model-selector.policy.yaml', import.meta.url), 'utf8'))

describe('tags', () => {
  test('strips whole-token tags and reports them', () => {
    expect(parseTags('#sonnet fix the typo in README')).toEqual({ text: 'fix the typo in README', tags: { model: 'sonnet', newTask: true } })
    expect(parseTags('use the #manual mode please #new').tags).toEqual({ manual: true, newTask: true })
  })
  test('leaves non-tags alone (markdown headings, issue refs, words containing a tag)', () => {
    expect(parseTags('see #123 and #autoscale').text).toBe('see #123 and #autoscale')
    expect(parseTags('see #123 and #autoscale').tags).toEqual({})
  })
})

describe('boundaries', () => {
  const prev = { askedUser: false, open: false }
  test.each([
    ['yes, go ahead', true], ['skip the CI', true], ['merge #12', false], ['add a dark mode toggle to settings', false],
  ])('%s → follow-up %s', (t, f) => expect(readsAsFollowUp(t, prev)).toBe(f))
  test('the first prompt of a session is never a follow-up', () => expect(readsAsFollowUp('yes', null)).toBe(false))
  test('an answer to the model\'s question continues', () => expect(readsAsFollowUp('use postgres for that store', { askedUser: true, open: false })).toBe(true))
  test('app events are injected', () => expect(isInjected('<side-sessions-event>…</side-sessions-event>')).toBe(true))
})

describe('badge and context', () => {
  const d = decide({ classification: classifyPrompt('remove the banner from the settings page').classification, context: { convTokens: 0, currentModel: 'opus' } }, policy)
  test('shadow badge says what would happen, not what happened', () => {
    expect(badgeText({ decision: d, actual: 'opus', mode: 'shadow' })).toBe('→ shadow · would route → Sonnet · R5 routine-edit · advisor Opus')
  })
  test('fresh-context hint appears only when it is worth saying', () => {
    expect(badgeText({ decision: d, actual: 'opus', mode: 'shadow', freshHint: 0.1 })).not.toContain('fresh')
    expect(badgeText({ decision: d, actual: 'opus', mode: 'shadow', freshHint: 1.2 })).toContain('↻ a fresh session would save ~$1.20')
  })
  test('context line is honest that nothing is rerouted', () => {
    expect(contextLine(d, 'opus')).toContain('nothing is rerouted — you are running on Opus')
  })
  test('model ids map to tiers; unknown is treated as Opus', () => {
    expect([tierOf('claude-sonnet-5-5'), tierOf('claude-haiku-5-5'), tierOf('claude-opus-5-5'), tierOf('something-new')]).toEqual(['sonnet', 'haiku', 'opus', 'opus'])
  })
})

import { errorSignature, isReadOnlyAgent, overlap, p0MainFor, significantWords } from '../src/index.ts'
describe('r4 helpers', () => {
  test('error signatures ignore numbers and paths, so the same failure matches', () => {
    expect(errorSignature('Bash', 'FAIL /repo/src/a.test.ts line 12')).toBe(errorSignature('Bash', 'FAIL /other/b.test.ts line 99'))
    expect(errorSignature('Bash', 'FAIL x')).not.toBe(errorSignature('Edit', 'FAIL x'))
  })
  test('re-ask overlap', () => {
    const a = significantWords('fix the export button alignment on the reports page')
    const b = significantWords('the export button alignment on the reports page is still wrong')
    expect(overlap(a, b)).toBeGreaterThanOrEqual(0.6)
    expect(overlap(a, significantWords('add dark mode to settings'))).toBeLessThan(0.6)
  })
  test('P0 main model: Sonnet unless #opus or an Opus risky-path floor', () => {
    expect([p0MainFor(undefined, null), p0MainFor('opus', null), p0MainFor(undefined, 'opus'), p0MainFor('haiku', null), p0MainFor(undefined, 'sonnet')])
      .toEqual(['sonnet', 'opus', 'opus', 'sonnet', 'sonnet'])
  })
  test('read-only subagent types', () => {
    expect(['Explore', 'code-scout', 'docs-reader', 'general-purpose', 'Plan'].map(isReadOnlyAgent)).toEqual([true, true, true, false, false])
  })
})
