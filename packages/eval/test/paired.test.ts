import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { estimate, loadTasks, renderPaired, runPaired, verifyIn, type Executor } from '../src/paired.ts'

const tasksFile = resolve(__dirname, '../../../fixtures/paired/tasks.json')
const { base, tasks } = loadTasks(tasksFile)

describe('fixtures are honest (no model involved)', () => {
  test.each(tasks.filter(t => !t.readOnly).map(t => [t.id, t] as const))('%s fails as given and passes with the reference fix', (_id, t) => {
    const dir = mkdtempSync(join(tmpdir(), 'fixture-'))
    cpSync(join(base, t.dir), dir, { recursive: true })
    expect(verifyIn(dir, t.verify)).toBe(false)
    cpSync(join(dir, '.solution'), dir, { recursive: true })
    expect(verifyIn(dir, t.verify)).toBe(true)
  })
  test('the read-only task passes only with a correct answer', () => {
    const t = tasks.find(x => x.readOnly)!
    const dir = mkdtempSync(join(tmpdir(), 'fixture-'))
    cpSync(join(base, t.dir), dir, { recursive: true })
    mkdirSync(join(dir, '.paired'))
    writeFileSync(join(dir, '.paired/answer.txt'), 'orderSummary returns 3')
    expect(verifyIn(dir, t.verify)).toBe(false)
    writeFileSync(join(dir, '.paired/answer.txt'), t.referenceAnswer!)
    expect(verifyIn(dir, t.verify)).toBe(true)
  })
})

describe('runner (fake executor, no model calls)', () => {
  // Opus applies the reference fix; Sonnet fails the R4 task. Each run "costs" $0.50.
  const fake: Executor = async (task, model, dir) => {
    if (task.readOnly) {
      mkdirSync(join(dir, '.paired'), { recursive: true })
      writeFileSync(join(dir, '.paired/answer.txt'), task.referenceAnswer!)
    } else if (!(model === 'sonnet' && task.route === 'R4')) {
      cpSync(join(base, task.dir, '.solution'), dir, { recursive: true })
    }
    return { passed: verifyIn(dir, task.verify), costUsd: 0.5 }
  }
  test('the solution folder is not copied into the run', async () => {
    const seen: boolean[] = []
    const peek: Executor = async (_t, _m, dir) => {
      seen.push(require('node:fs').existsSync(join(dir, '.solution')))
      return { passed: false, costUsd: 0 }
    }
    await runPaired(base, tasks.slice(0, 1), peek, 10)
    expect(seen).toEqual([false, false])
  })
  test('pairs, report and McNemar', async () => {
    const run = await runPaired(base, tasks, fake, 10)
    expect(run.spentUsd).toBe(3)
    const md = renderPaired(run, 10)
    expect(md).toContain('| R4 | 1 | 0 | 1 | 0 | 0 |')
    expect(md).toContain('| R5 | 1 | 1 | 0 | 0 | 0 |')
  })
  test('stops before starting a pair once the budget is reached', async () => {
    const run = await runPaired(base, tasks, fake, 1)
    expect(run).toMatchObject({ stoppedAtBudget: true, spentUsd: 1 })
    expect(run.skipped).toHaveLength(2)
  })
  test('estimate is $1–2 per pair', () => expect(estimate(24)).toEqual({ lowUsd: 24, highUsd: 48 }))
})
