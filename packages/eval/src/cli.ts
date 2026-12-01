// spw-eval CLI (step 1). Usage:
//   node packages/eval/src/cli.ts mine [--root ~/.claude/projects] [--out .local-data/dataset]
// Reads transcripts read-only; writes only under --out (gitignored).
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { mine } from './mine.ts'
import { renderReport, summarize } from './report.ts'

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
} else {
  console.error('usage: cli.ts mine [--root DIR] [--out DIR]')
  process.exit(2)
}
