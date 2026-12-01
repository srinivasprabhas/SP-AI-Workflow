import { describe, expect, test } from 'vitest'
import { classifyPrompt, probe, UNSURE } from '../src/classify.ts'

// Synthetic prompts only; no user data.
describe('rules classifier', () => {
  test.each([
    ['merge #12 now', 'R1'],
    ['apply the migration on production', 'R1'],
    ['brainstorm options for the billing architecture', 'R1'],
    ['what does the retry helper do?', 'R2'],
    ['check and let me know which tests are slow', 'R2'],
    ['find the root cause of the failing checkout and fix it', 'R4'],
    ['plan the cache rewrite', 'R4'],
    ['remove the banner from the settings page', 'R5'],
    ['center the title on the card in mobile view', 'R5'],
  ])('%s → %s', (prompt, route) => {
    const p = classifyPrompt(prompt)
    expect(p.route).toBe(route)
    expect(p.reasons.length).toBeGreaterThan(0)
  })
  test('a negated production mention is not an action on production', () => {
    expect(classifyPrompt('do not touch production, only staging').scores.R1).toBe(0)
  })
  test('the noun "plan" (a subscription plan) is not "plan first"', () => {
    expect(classifyPrompt('how much of my Claude plan have I used?').scores.R4).toBe(0)
  })
  test('pasted text counts as the ask', () => {
    expect(classifyPrompt('<pasted_content id="x">why is the export not working</pasted_content id="x">').route).toBe('R4')
  })
  test('no signal is unsure (confidence 0)', () => {
    expect(classifyPrompt('the account is ready').confidence).toBe(0)
  })
})

describe('probe (one re-evaluation after the first steps)', () => {
  const unsure = classifyPrompt('the account is ready')
  test.each([
    [{ tools: ['edit'], toolErrors: 0, readCount: 0 }, 'R5'],
    [{ tools: ['test'], toolErrors: 0, readCount: 0 }, 'R4'],
    [{ tools: ['read'], toolErrors: 0, readCount: 2 }, 'R2'],
  ])('unsure prompt + %j → %s', (signals, route) => {
    const p = probe(unsure, signals)
    expect(p.route).toBe(route)
    expect(p.confidence).toBeGreaterThanOrEqual(UNSURE)
  })
  test('a read-only prediction that edits early moves to R5', () => {
    expect(probe(classifyPrompt('what does the retry helper do?'), { tools: ['edit'], toolErrors: 0, readCount: 0 }).route).toBe('R5')
  })
  test('never moves a task out of R1', () => {
    expect(probe(classifyPrompt('merge #12 now'), { tools: [], toolErrors: 0, readCount: 0 }).route).toBe('R1')
  })
})
