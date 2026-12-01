// spw-eval CLI (step 1). Usage:
//   node packages/eval/src/cli.ts mine [--root ~/.claude/projects] [--out .local-data/dataset]
// Reads transcripts read-only; writes only under --out (gitignored).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { card, reviewSheet, sample, splitOf, validateLabel, type ProposedLabel } from './label.ts'
import { mine, type MinedTask } from './mine.ts'
import { renderReport, summarize } from './report.ts'
import { loadPolicy } from '@sp-ai-workflow/model-selector'
import type { LabelledTask } from './counterfactual.ts'
import { renderEval } from './eval-report.ts'
import { renderClassifierEval } from './classifier-eval.ts'
import { execFileSync } from 'node:child_process'
import { loadSpool, p0Guard, renderSpoolReport, runKeptCheck, summarizeSpool, type Git, type Reference } from './spool.ts'
import { claudeCliExecutor, estimate as estimatePaired, loadTasks as loadPairedTasks, renderPaired, runPaired } from './paired.ts'

const loadTasks = (dir: string): MinedTask[] =>
  readFileSync(join(dir, 'tasks.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as MinedTask)

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback
}

// Never mine this tool's own throwaway spike runs.
const EXCLUDE = (dir: string): boolean => dir.startsWith('-private-tmp-') || dir.includes('scratchpad')

const cmd = process.argv[2]
if (cmd === 'mine') {
  const root = resolve(arg('root', join(homedir(), '.claude', 'projects')))
  const out = resolve(arg('out', '.local-data/dataset'))
  mkdirSync(out, { recursive: true })
  const tasks = mine({ root, exclude: EXCLUDE })
  writeFileSync(join(out, 'tasks.jsonl'), tasks.map(t => JSON.stringify(t)).join('\n') + '\n')
  const summary = summarize(tasks)
  writeFileSync(join(out, 'usage-report.md'), renderReport(summary, new Date().toISOString()))
  writeFileSync(join(out, 'usage-summary.json'), JSON.stringify(summary, null, 2))
  console.log(`mined ${summary.tasks} tasks from ${summary.sessions} sessions → ${out}`)
} else if (cmd === 'sample') {
  // Writes label cards for a stratified sample, in batches Claude reads to propose labels.
  const dir = resolve(arg('out', '.local-data/dataset'))
  const n = Number(arg('n', '120'))
  const tasks = loadTasks(dir)
  const picked = sample(tasks, n)
  writeFileSync(join(dir, 'sample-ids.txt'), picked.map(t => t.id).join('\n') + '\n')
  const batch = Number(arg('batch', '30'))
  for (let i = 0; i * batch < picked.length; i++) {
    const chunk = picked.slice(i * batch, (i + 1) * batch)
    writeFileSync(join(dir, `cards-${String(i + 1).padStart(2, '0')}.md`), chunk.map(card).join('\n\n'))
  }
  console.log(`sampled ${picked.length} of ${tasks.length} tasks → ${dir}/cards-*.md`)
} else if (cmd === 'apply-labels') {
  // Merges labels.proposed.jsonl into labelled.jsonl with the fixed split, and writes the review sheet.
  const dir = resolve(arg('out', '.local-data/dataset'))
  const tasks = loadTasks(dir)
  const proposed = readFileSync(join(dir, 'labels.proposed.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as ProposedLabel)
  const byId = new Map(proposed.map(p => [p.id, p]))
  const errors = proposed.flatMap(p => validateLabel(p).map(e => `${p.id}: ${e}`))
  const unknown = proposed.filter(p => !tasks.some(t => t.id === p.id)).map(p => p.id)
  if (errors.length || unknown.length) {
    console.error([...errors, ...unknown.map(id => `${id}: not a mined task`)].join('\n'))
    process.exit(1)
  }
  const labelled = tasks
    .filter(t => byId.has(t.id))
    .map(t => {
      const p = byId.get(t.id)!
      return {
        ...t,
        split: splitOf(t.id),
        gold: { label: p.label, scope: p.scope, risk: p.risk, clarity: p.clarity, route: p.route, success: p.success, by: 'claude-proposed' as const, confidence: p.confidence, review: p.review ?? 'not-shown', note: p.note },
      }
    })
  writeFileSync(join(dir, 'labelled.jsonl'), labelled.map(t => JSON.stringify(t)).join('\n') + '\n')
  writeFileSync(join(dir, 'review.md'), reviewSheet(tasks, byId, Number(arg('review', '30'))))
  const count = (k: (t: (typeof labelled)[number]) => string) =>
    labelled.reduce<Record<string, number>>((a, t) => ((a[k(t)] = (a[k(t)] ?? 0) + 1), a), {})
  console.log(JSON.stringify({ labelled: labelled.length, split: count(t => t.split), route: count(t => t.gold.route), confidence: count(t => t.gold.confidence ?? '-') }))
} else if (cmd === 'eval') {
  // Counterfactual cost per success on one split. Default: tuning. Held-out is for the go/no-go only.
  const dir = resolve(arg('out', '.local-data/dataset'))
  const split = arg('split', 'tuning')
  const policy = loadPolicy(readFileSync(resolve(arg('policy', 'policy/model-selector.policy.yaml')), 'utf8'))
  const all = readFileSync(join(dir, 'labelled.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as LabelledTask)
  const out = renderEval(all.filter(t => split === 'all' || t.split === split), policy, split)
  writeFileSync(join(dir, `eval-${split}.md`), out)
  console.log(out)
} else if (cmd === 'eval-classifier') {
  // Rules classifier (+ probe) against the accepted labels. Run --split heldout once, for the go/no-go.
  const dir = resolve(arg('out', '.local-data/dataset'))
  const split = arg('split', 'tuning')
  const policy = loadPolicy(readFileSync(resolve(arg('policy', 'policy/model-selector.policy.yaml')), 'utf8'))
  const all = readFileSync(join(dir, 'labelled.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as LabelledTask)
  const out = renderClassifierEval(all.filter(t => t.split === split), policy, split)
  writeFileSync(join(dir, `eval-classifier-${split}.md`), out)
  console.log(out)
} else if (cmd === 'kept-check' || cmd === 'spool-report') {
  // r4 M1. kept-check: mark spool rows kept/reverted/discarded (read-only git: log and status).
  // spool-report: per-route success per arm, with Wilson intervals (SPEC §25.2, §25.5).
  const spool = resolve(arg('spool', '.local-data/spool'))
  const repo = resolve(arg('repo', '.'))
  const git: Git = args => {
    try {
      return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      return null
    }
  }
  if (cmd === 'kept-check') {
    console.log(`updated ${runKeptCheck(spool, git)} spool rows in ${spool}`)
  } else {
    const dir = resolve(arg('out', '.local-data/dataset'))
    const cells = summarizeSpool(loadSpool(spool))
    // Opus reference per route: shadow-arm rows (sessions on Opus) where there are 30+, else the
    // historical labelled set (all Opus; its success labels are Claude-proposed and optimistic).
    const reference: Reference = {}
    for (const c of cells) if (c.arm === 'shadow' && c.decided >= 30) reference[c.route] = { k: c.successes, n: c.decided, source: 'shadow arm' }
    try {
      const labelled = readFileSync(join(dir, 'labelled.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as LabelledTask)
      for (const t of labelled) {
        if (t.gold.success === null || reference[t.gold.route]?.source === 'shadow arm') continue
        const r = (reference[t.gold.route] ??= { k: 0, n: 0, source: 'historical labels, optimistic' })
        r.n++
        if (t.gold.success) r.k++
      }
    } catch {
      // no labelled set: the guard has no reference for those routes
    }
    const note = `Threshold: a route is flagged when P0's success is more than 10 points below its Opus reference, with at least 30 decided P0 tasks. It only reports; nothing is switched back automatically (open question Q23). References: ${Object.entries(reference).map(([r, v]) => `${r} ${v.k}/${v.n} (${v.source})`).join(', ') || 'none'}.`
    const out = renderSpoolReport(cells, new Date().toISOString(), p0Guard(cells, reference), note)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'spool-report.md'), out)
    console.log(out)
  }
} else if (cmd === 'paired-eval') {
  // r4 M4. Default: a dry run that prints the plan and the estimated cost. A live run needs both
  // --run and --budget-usd <n> (the user's approved cap); it stops before a pair that would start over it.
  const { base, tasks } = loadPairedTasks(resolve(arg('tasks', 'fixtures/paired/tasks.json')))
  const est = estimatePaired(tasks.length)
  const live = process.argv.includes('--run')
  const budget = Number(arg('budget-usd', 'NaN'))
  if (!live) {
    console.log(`Dry run: ${tasks.length} paired tasks (${tasks.map(t => `${t.id} [${t.route}]`).join(', ')}).`)
    console.log(`Each runs once on Opus and once on Sonnet. Estimated cost $${est.lowUsd}–$${est.highUsd} (list-price equivalent).`)
    console.log('To run: add --run --budget-usd <approved cap>. Nothing was run.')
  } else if (!(budget > 0)) {
    console.error('Refusing to run without --budget-usd <approved cap>.')
    process.exit(2)
  } else {
    const run = await runPaired(base, tasks, claudeCliExecutor, budget)
    const out = renderPaired(run, budget)
    const dir = resolve(arg('out', '.local-data/dataset'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'paired-eval.md'), out)
    console.log(out)
  }
} else if (cmd === 'carry-labels') {
  // After a re-mine, move labels from old task ids to new ones by the opening prompt (startedAt + excerpt).
  const dir = resolve(arg('out', '.local-data/dataset'))
  const prev = readFileSync(join(dir, arg('prev', 'tasks.prev.jsonl')), 'utf8').trim().split('\n').map(l => JSON.parse(l) as MinedTask)
  const now = loadTasks(dir)
  const keyOf = (t: MinedTask) => `${t.startedAt}|${t.material.prompts[0]?.text.slice(0, 200) ?? ''}`
  const oldKey = new Map(prev.map(t => [t.id, keyOf(t)]))
  const newId = new Map(now.map(t => [keyOf(t), t.id]))
  const labels = readFileSync(join(dir, 'labels.proposed.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as ProposedLabel)
  const carried: ProposedLabel[] = []
  const dropped: string[] = []
  for (const l of labels) {
    const id = newId.get(oldKey.get(l.id) ?? '')
    if (id) carried.push({ ...l, id })
    else dropped.push(l.id)
  }
  writeFileSync(join(dir, 'labels.proposed.jsonl'), carried.map(l => JSON.stringify(l)).join('\n') + '\n')
  writeFileSync(join(dir, 'labels.dropped.txt'), dropped.join('\n') + '\n')
  console.log(`carried ${carried.length} labels; ${dropped.length} tasks merged into a previous task by the segmentation fix`)
} else {
  console.error('usage: cli.ts mine|sample|apply-labels|carry-labels [--out DIR]')
  process.exit(2)
}
