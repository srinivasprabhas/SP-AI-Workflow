// Labelled set (SPEC r2 §16.3): stratified sample, label cards for Claude to propose labels,
// a fixed hash split into tuning and held-out, and a review sheet for the user.
import { createHash } from 'node:crypto'
import type { Clarity, Label, Risk, Route, Scope } from '@sp-ai-workflow/core'
import { LABELS, ROUTE_NAMES, ROUTES } from '@sp-ai-workflow/core'
import type { MinedTask } from './mine.ts'

const h = (s: string): string => createHash('sha256').update(s).digest('hex')

/** Fixed split by id hash: about 30% held out; never changes for a given id. */
export const splitOf = (id: string): 'tuning' | 'heldout' =>
  parseInt(h(`split:${id}`).slice(0, 8), 16) % 10 < 3 ? 'heldout' : 'tuning'

const costTier = (c: number): string => (c <= 0.5 ? 'c1' : c <= 2 ? 'c2' : c <= 10 ? 'c3' : 'c4')

/** Stratified by project × cost tier, proportional, at least 2 per non-empty stratum; deterministic. */
export const sample = (tasks: MinedTask[], n: number): MinedTask[] => {
  const eligible = tasks.filter(t => t.steps.length > 0)
  const strata = new Map<string, MinedTask[]>()
  for (const t of eligible) {
    const key = `${t.project}|${costTier(t.costUsdList)}`
    strata.set(key, [...(strata.get(key) ?? []), t])
  }
  const out: MinedTask[] = []
  for (const [, group] of strata) {
    const want = Math.min(group.length, Math.max(2, Math.round((n * group.length) / eligible.length)))
    out.push(...[...group].sort((a, b) => h(a.id).localeCompare(h(b.id))).slice(0, want))
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

// Masks likely secrets before any text is shown to a model or written to a review sheet.
const SECRET_RES: RegExp[] = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
  // A credential mentioned in prose: "<token> this is the password", "the password is <token>".
  /\S*\d\S*(?=\s+(this|that|it)\s+is\s+(the|my|our)\s+(password|passcode|pin|token|secret)\b)/gi,
  /\b(password|passcode|pin|token|secret)\s+(is|=|:)\s+\S+/gi,
  /\b[A-Za-z]+-[A-Za-z0-9]*\d[A-Za-z0-9]*\b(?=[^.\n]{0,40}\bpassword\b)/gi,
  /\b[A-Za-z0-9+/_-]{40,}\b/g, // long high-entropy-looking strings
]
export const redact = (s: string): string => SECRET_RES.reduce((acc, re) => acc.replace(re, '[REDACTED]'), s)

const clip = (s: string, n: number): string => {
  const one = redact(s).replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n)}…` : one
}

export const card = (t: MinedTask): string => {
  const f = t.features
  const m = t.material
  const human = m.prompts.filter(p => p.origin === 'human').slice(1, 3)
  const tools = Object.entries(m.toolCounts).map(([k, v]) => `${k}:${v}`).join(' ')
  return [
    `### ${t.id} · ${t.project} · ${t.startedAt.slice(0, 10)} · $${t.costUsdList.toFixed(2)}`,
    `turns ${f.turns} (human ${f.humanTurns}) · calls main ${f.mainCalls} / sub ${f.subagentCalls} (${f.subagents} agents) · conv at start ${Math.round(Number(f.convAtStart) / 1000)}k`,
    `tools ${tools || '—'} · tests ${m.testRuns} (fail ${m.testFailures}) · tool errors ${m.toolErrors} · files edited ${m.filesEdited.length}${m.filesEdited.length ? `: ${m.filesEdited.slice(0, 6).join(', ')}` : ''}`,
    `PROMPT: ${clip(m.prompts[0]?.text ?? '', 420)}`,
    ...human.map(p => `FOLLOW-UP: ${clip(p.text, 140)}`),
    `LAST REPLY: ${clip(m.lastText, 220)}`,
  ].join('\n')
}

export type ProposedLabel = {
  id: string
  label: Label
  scope: Scope
  risk: Risk
  clarity: Clarity
  route: Route
  success: boolean | null
  confidence: 'high' | 'low'
  note?: string
  review?: 'user-reviewed' | 'user-accepted-unreviewed' | 'not-shown'
}

export const validateLabel = (x: ProposedLabel): string[] => {
  const errs: string[] = []
  if (!LABELS.includes(x.label)) errs.push(`bad label ${x.label}`)
  if (!['XS', 'S', 'M', 'L', '?'].includes(x.scope)) errs.push(`bad scope ${x.scope}`)
  if (!['low', 'med', 'high'].includes(x.risk)) errs.push(`bad risk ${x.risk}`)
  if (!['clear', 'partial', 'vague'].includes(x.clarity)) errs.push(`bad clarity ${x.clarity}`)
  if (!ROUTES.includes(x.route)) errs.push(`bad route ${x.route}`)
  return errs
}

/** Review sheet: every low-confidence case plus a fixed random sample, up to `n` rows. */
export const reviewSheet = (tasks: MinedTask[], labels: Map<string, ProposedLabel>, n: number): string => {
  const rows = tasks.filter(t => labels.has(t.id))
  const low = rows.filter(t => labels.get(t.id)!.confidence === 'low')
  const rest = rows
    .filter(t => labels.get(t.id)!.confidence !== 'low')
    .sort((a, b) => h(`review:${a.id}`).localeCompare(h(`review:${b.id}`)))
  const picked = [...low, ...rest].slice(0, Math.max(n, low.length))
  const head = `# Label review (${picked.length} tasks: ${low.length} low-confidence + a fixed random sample)

For each task, check the proposed **route** first (it decides the model), then the label.
- To accept a row, leave it.
- To correct a row, edit its \`ROUTE:\` / \`LABEL:\` values (or add \`SUCCESS: yes|no\`), and add a note after \`NOTE:\` if useful.
- Routes: ${ROUTES.map(r => `${r} ${ROUTE_NAMES[r]}`).join(' · ')}.
- Labels: ${LABELS.join(', ')}.

Everything here stays in \`.local-data/\` (gitignored). Prompts were masked for likely secrets.
`
  return [
    head,
    ...picked.map(t => {
      const l = labels.get(t.id)!
      return `${card(t)}\nROUTE: ${l.route}   LABEL: ${l.label}   SCOPE: ${l.scope}   RISK: ${l.risk}   CLARITY: ${l.clarity}   SUCCESS: ${l.success === null ? '?' : l.success ? 'yes' : 'no'}   CONF: ${l.confidence}\nWHY: ${l.note ?? ''}\nNOTE: \n`
    }),
  ].join('\n---\n')
}
