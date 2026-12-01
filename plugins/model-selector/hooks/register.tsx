// SP-AI-Workflow model selector, Claude Code adapter (SPEC r2 §4, §14; r4 §25).
// mode: shadow (default): classify, badge, one context line, an outcome row; NEVER changes a model.
// mode: p0 (r4 baseline; only when the repo config says so): main on Sonnet, Opus only via #opus,
//   a risky-path floor or the advisor after an execution failure; read-only subagents on Haiku.
//   The classifier keeps running alongside and logs its would-be route (the A/B).
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { TaskState } from '../types'
import {
  JEV_ENDPOINT, POLICY_TEXT, badgeText, classifyPrompt, classifyTool, classifyWithBackend, contextLine, decide, editedFile,
  errorSignature, escalationNote, fnv1a, freshContextSaving, isInjected, isReadOnlyAgent, liveRow, loadPolicy, overlap,
  p0Badge, p0ContextLine, p0MainFor, parseTags, parseYaml, probe, readsAsFollowUp, significantWords, tierOf,
  type Backend, type BackendResult, type Decision, type ModelTier, type Route, type Step, type Transport,
} from './vendor/selector.js'

const badge = atom({ plugin: 'model-selector', key: 'badge' } as const, null as string | null)
const task = atom({ plugin: 'model-selector', key: 'task' } as const, null as TaskState | null)
const prefixTokens = atom({ plugin: 'model-selector', key: 'prefixTokens' } as const, 0)
const lastPromptTokens = atom({ plugin: 'model-selector', key: 'lastPromptTokens' } as const, 0)

type Config = {
  mode: 'off' | 'shadow' | 'p0' | 'auto'
  riskyPaths: { re: RegExp; minModel: ModelTier }[]
  logPrompts: boolean
  spoolDir: string | null
  backend: Backend
  timeoutMs: number
  sensitive: boolean
  error: string | null
}

const ALLOWED = ['mode', 'floors', 'riskyPaths', 'sensitive', 'external', 'classifier', 'logPrompts', 'spoolDir']
const TIERS: ModelTier[] = ['haiku', 'sonnet', 'opus', 'fable']

const globToRe = (g: string): RegExp =>
  new RegExp(
    '(^|/)' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$',
  )

/** `.sp-ai-workflow.yaml`, validated fail-closed: an unknown key turns the selector off with a reason. */
export const parseConfig = (text: string | null): Config => {
  const off: Config = { mode: 'off', riskyPaths: [], logPrompts: false, spoolDir: null, backend: 'rules', timeoutMs: 1500, sensitive: false, error: null }
  if (text === null) return off
  try {
    const doc = parseYaml(text) as Record<string, any> | null
    const ms = doc?.modelSelector
    if (!ms) return off
    const unknown = Object.keys(ms).filter(k => !ALLOWED.includes(k))
    if (unknown.length) return { ...off, error: `unknown field ${unknown.join(', ')} in .sp-ai-workflow.yaml` }
    if (!['off', 'shadow', 'p0', 'auto'].includes(ms.mode)) return { ...off, error: `mode must be off, shadow, p0 or auto` }
    const riskyPaths = (ms.riskyPaths ?? []).map((r: any) => {
      if (typeof r?.glob !== 'string' || !TIERS.includes(r?.minModel)) throw new Error('riskyPaths entries need glob and minModel')
      return { re: globToRe(r.glob), minModel: r.minModel as ModelTier }
    })
    const c = ms.classifier ?? {}
    const unknownC = Object.keys(c).filter(k => !['backend', 'confidence', 'timeoutMs'].includes(k))
    if (unknownC.length) return { ...off, error: `unknown field classifier.${unknownC.join(', classifier.')} in .sp-ai-workflow.yaml` }
    const backend = (c.backend ?? 'rules') as Backend
    if (!['rules', 'haiku', 'jev'].includes(backend)) return { ...off, error: 'classifier.backend must be rules, haiku or jev' }
    const timeoutMs = c.timeoutMs ?? 1500
    if (typeof timeoutMs !== 'number' || timeoutMs <= 0 || timeoutMs > 10_000) return { ...off, error: 'classifier.timeoutMs must be 1–10000' }
    return {
      mode: ms.mode, riskyPaths, logPrompts: ms.logPrompts === true, spoolDir: typeof ms.spoolDir === 'string' ? ms.spoolDir : null,
      backend, timeoutMs, sensitive: ms.sensitive === true, error: null,
    }
  } catch (err) {
    return { ...off, error: `.sp-ai-workflow.yaml: ${String((err as Error)?.message ?? err)}` }
  }
}

const floorFor = (paths: string[], cfg: Config): ModelTier | null => {
  let best: ModelTier | null = null
  for (const p of paths)
    for (const r of cfg.riskyPaths)
      if (r.re.test(p) && (best === null || TIERS.indexOf(r.minModel) > TIERS.indexOf(best))) best = r.minModel
  return best
}

/** The Jev network call through the engine's fetch. Built only when the gates have passed. */
function jevTransport($: EngineInterface): Transport {
  return async req => {
    const res = await $.http.fetch(req.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${req.apiKey}`, 'content-type': 'application/json' },
      body: req.body,
    })
    return { status: res.status, text: res.text }
  }
}

/** Per-user approval record (`~/.sp-ai-workflow/approvals.yaml`: `jev: [<repoId>, …]`). Missing = not approved. */
async function jevApproved($: EngineInterface, home: string, repoId: string): Promise<boolean> {
  if (!home) return false
  try {
    const doc = parseYaml(await $.fs.read(`${home}/.sp-ai-workflow/approvals.yaml`)) as { jev?: unknown } | null
    return Array.isArray(doc?.jev) && doc!.jev.includes(repoId)
  } catch {
    return false
  }
}

/** The configured backend for an unclear prompt; rules-only when the backend is `rules`. */
async function runBackend($: EngineInterface, text: string, cfg: Config, home: string, repoId: string, failures: number): Promise<BackendResult> {
  const rules = classifyPrompt(text)
  const jev = cfg.backend === 'jev'
    ? {
        transport: jevTransport($),
        apiKey: await $.env.get('TYPESAFE_API_KEY'),
        approved: await jevApproved($, home, repoId),
        sensitiveRepo: cfg.sensitive,
        timeoutMs: cfg.timeoutMs,
      }
    : undefined
  const haiku = cfg.backend === 'rules' ? undefined : (t: string, routes: Route[]) => $.model.classify(t, routes, { model: 'haiku' })
  return classifyWithBackend(text, rules, { backend: cfg.backend, sessionFailures: failures, jev, haiku })
}

type RowContext = { spoolDir: string | null; sessionId: string; root: string; policyId: string }

/** Write the task's outcome row to the spool (one file per task: $.fs has no append). */
async function writeRow($: EngineInterface, t: TaskState, ctx: RowContext): Promise<void> {
  if (!ctx.spoolDir) return
  const row = liveRow({
    id: t.id, sessionId: ctx.sessionId, repoId: fnv1a(ctx.root), startedAt: t.startedAt, endedAt: new Date().toISOString(),
    promptExcerpt: t.promptExcerpt, actual: t.actual, decision: t.decision as Decision,
    probedDecision: t.probedDecision as Decision | null, probed: t.probed, steps: t.steps as Step[],
    testRuns: t.testRuns, testFailures: t.testFailures, toolErrors: t.toolErrors, overrideTag: t.overrideTag,
    backend: t.backend, arm: t.arm, p0Main: t.p0Main, classifier: t.classifier, events: t.events as never,
    editedFiles: t.editedFiles, lastTestPassed: t.lastTestPassed, headAtEnd: t.headAtEnd,
  }, ctx.policyId)
  try {
    await $.fs.write(`${ctx.spoolDir}/${t.id}.json`, JSON.stringify(row))
  } catch (err) {
    $.ui.log(`model-selector: could not write the outcome log: ${String(err)}`, { to: 'debug' })
  }
}

/** §10.6 clean restart: a note to the main loop naming the advisor subagent and a short failure summary. */
async function appendEscalation($: EngineInterface, reason: string, summary: string): Promise<void> {
  try {
    await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: escalationNote(reason, summary) }] } } as never)
  } catch (err) {
    $.ui.log(`model-selector: could not add the escalation note: ${String(err)}`, { to: 'debug' })
  }
}

/** HEAD at task end, for the later kept/revert check (only when the task edited files). */
async function headCommit($: EngineInterface): Promise<string | null> {
  try {
    const r = await $.process.run(['git', 'rev-parse', 'HEAD'])
    return r.exitCode === 0 ? r.stdout.trim() : null
  } catch {
    return null
  }
}

const ADVISOR_PROMPT =
  'You are the SP-AI-Workflow advisor, called as a clean restart after a cheaper model failed at a task. ' +
  'You get the original task and a short failure summary, not the earlier conversation. Read the code you need, ' +
  'find the cause, and reply with a concrete fix plan (files, changes, and how to verify). Do not edit files.'

const now = (): string => new Date().toISOString()
const minutesBetween = (a: string, b: string): number => Math.abs(Date.parse(b) - Date.parse(a)) / 60_000

export const register: Register = on => {
  const policy = loadPolicy(POLICY_TEXT)
  let cfg: Config = parseConfig(null)
  let root = ''
  let sessionId = ''
  let spoolDir: string | null = null
  let home = ''
  let backendFailures = 0
  const rowCtx = (): RowContext => ({ spoolDir, sessionId, root, policyId: policy.id })

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    root = await $.session.root()
    sessionId = await $.session.id()
    let text: string | null = null
    try {
      text = await $.fs.read(`${root}/.sp-ai-workflow.yaml`)
    } catch {
      text = null
    }
    cfg = parseConfig(text)
    if (cfg.error) $.ui.toast(`Model selector is off: ${cfg.error}`)
    if (cfg.mode !== 'off') {
      home = (await $.env.get('HOME')) ?? ''
      spoolDir = cfg.spoolDir ?? (home ? `${home}/.sp-ai-workflow/spool` : null)
    }
    if (cfg.mode === 'p0') {
      await $.agent.register({
        name: 'sp-advisor',
        description: 'Opus advisor for a clean restart after an execution failure (SP-AI-Workflow P0). Give it the task and a failure summary.',
        prompt: ADVISOR_PROMPT,
        tools: ['Read', 'Grep', 'Glob'],
        model: 'opus',
      })
    }
    await $.command.register({ name: 'selector-why', description: 'Show why the model selector chose what it did for the current task' })
    return r
  })

  on('command.run', { command: 'selector-why' }, async $ => {
    const t = await read($, task)
    const repo = `Repo id: ${fnv1a(root)} · mode: ${cfg.mode} · classifier backend: ${cfg.backend}`
    if (!t) return { text: [cfg.error ? `Model selector is off: ${cfg.error}` : 'No task classified yet in this session.', repo].join('\n') }
    const d = (t.probedDecision ?? t.decision) as Decision
    const rejected = d.considered.rejected.map(r => `${r.model} (${r.reasons.join(', ')})`).join('; ')
    const b = t.backend
    const backendLine = b.by === 'rules' ? '' : `Classifier: ${b.by}${b.fallback ? ` (fallback: ${b.fallback})` : ''}${b.jevLatencyMs !== null ? ` · Jev ${b.jevLatencyMs} ms` : ''}`
    const armLine = t.arm === 'p0' ? `P0 baseline: this task runs on ${t.p0Main}; the lines below are the classifier's would-be choice` : 'Shadow mode: nothing is rerouted'
    const events = t.events.length ? `Events: ${t.events.map(x => x.kind).join(', ')}` : ''
    return { text: [`Policy ${d.policy}`, armLine, repo, backendLine, ...d.trace, rejected ? `Rejected: ${rejected}` : '', t.probed ? `Re-checked after the first steps: ${t.probed}` : '', events].filter(Boolean).join('\n') }
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command) return next(e)
    const { text, tags } = parseTags(e.text)
    const active = cfg.mode !== 'off' || tags.auto === true
    const changed = text !== e.text.trim()
    if (!active) return changed ? next({ ...e, text }) : next(e)

    const prev = await read($, task)
    const injected = isInjected(e.text) || e.isMeta === true
    const isNew = tags.newTask === true || prev === null || (!injected && !readsAsFollowUp(text, { askedUser: prev.lastAskedUser, open: prev.lastOpen }))
    if (!isNew) {
      // A #manual on a follow-up is the person overriding the task (a friction signal, §25.2).
      if (prev && tags.manual) await update($, task, cur => (cur ? { ...cur, events: [...cur.events, { kind: 'override' as const, detail: 'manual', ts: now() }] } : cur))
      return changed ? next({ ...e, text }) : next(e)
    }

    const words = significantWords(text)
    if (prev) {
      // Re-asking much the same thing within 30 minutes marks the previous task as a likely failure.
      const reask = minutesBetween(prev.startedAt, now()) <= 30 && overlap(prev.words, words) >= 0.6
      const finished: TaskState = reask ? { ...prev, events: [...prev.events, { kind: 'reask', detail: 'similar prompt within 30 min', ts: now() }] } : prev
      await writeRow($, finished, rowCtx())
    }
    const actual = tierOf(await $.session.model())
    const conv = Math.max(0, (await read($, lastPromptTokens)) - (await read($, prefixTokens)))
    // Rules first; the configured backend (haiku | jev) only for unclear prompts, with gates and fallback.
    const br = await runBackend($, text, cfg, home, fnv1a(root), backendFailures)
    if (br.failed) backendFailures++
    const pred = br.prediction
    const named = [...text.matchAll(/[\w./-]+\.\w{1,5}\b/g)].map(m => m[0])
    const riskyFloor = floorFor(named, cfg)
    const decision = decide(
      { classification: pred.classification, context: { convTokens: conv, currentModel: actual }, tags: { model: tags.model, manual: tags.manual }, riskyPathFloor: riskyFloor },
      policy,
    )
    const arm: 'shadow' | 'p0' = cfg.mode === 'p0' && !tags.manual ? 'p0' : 'shadow'
    const p0Main = arm === 'p0' ? p0MainFor(tags.model, riskyFloor) : null
    const fresh = conv > 50_000 && decision.route.id !== 'R1' ? freshContextSaving(conv, policy.breakEven.expectedSteps[decision.route.id]) : null
    const startedAt = now()
    const events: TaskState['events'] = tags.model || tags.manual ? [{ kind: 'override', detail: tags.manual ? 'manual' : tags.model!, ts: startedAt }] : []
    const next_: TaskState = {
      id: fnv1a(`${sessionId}/${startedAt}/${text.slice(0, 200)}`), startedAt,
      promptExcerpt: cfg.logPrompts ? text.slice(0, 200) : '', actual, decision, probedDecision: null, probed: null,
      overrideTag: tags.manual ? 'manual' : tags.model ?? null, steps: [], mainSteps: 0, firstTools: [], readCount: 0,
      testRuns: 0, testFailures: 0, toolErrors: 0, lastAskedUser: false, lastOpen: false,
      backend: { by: br.by, asked: br.asked, fallback: br.fallback, jevLatencyMs: br.jev?.latencyMs ?? null, jevConfidence: br.jev?.confidence ?? null },
      arm, p0Main, classifier: { route: decision.route.id, confidence: pred.confidence, by: br.by }, words, events,
      editedFiles: [], lastTestPassed: null, headAtEnd: null, lastErrorSig: null, consecutiveErrors: 0, testFails: {}, escalated: false,
    }
    await update($, task, () => next_)
    const label = arm === 'p0'
      ? p0Badge(p0Main!, decision.route.id, decision.main, false)
      : badgeText({ decision, actual, mode: tags.manual ? 'manual' : 'shadow', freshHint: fresh })
    await update($, badge, () => label)
    $.ui.status(label)
    if (tags.manual) return next({ ...e, text })
    const line = arm === 'p0' ? p0ContextLine(p0Main!) : contextLine(decision, actual)
    return next({ ...e, text, context: [...(e.context ?? []), line] })
  })

  // Shadow: the request goes out exactly as the engine built it. P0: main-loop requests go out on
  // the task's P0 model (re-applied every request: a rewrite lasts one request).
  on('turn.step', async function* ($, e, next) {
    const before = await read($, task)
    const rewrite = before?.arm === 'p0' && before.p0Main && e.agentId === undefined && tierOf(e.model) !== before.p0Main
    const r = yield* next(rewrite ? { ...e, model: before!.p0Main! } : e)
    if (cfg.mode === 'off' && !before) return r
    const u = r.usage
    const step: Step = {
      ts: now(), agentId: e.agentId, model: u?.model ?? e.model, effort: typeof e.effort === 'string' ? e.effort : undefined,
      planMode: false, usageReported: u !== null,
      usage: {
        input: u?.input_tokens ?? 0, output: u?.output_tokens ?? 0, cacheRead: u?.cache_read_input_tokens ?? 0,
        cacheWrite5m: u?.ephemeral_5m_input_tokens ?? Math.max(0, (u?.cache_creation_input_tokens ?? 0) - (u?.ephemeral_1h_input_tokens ?? 0)),
        cacheWrite1h: u?.ephemeral_1h_input_tokens ?? 0, thinking: 0,
      },
      stopReason: r.stopReason ?? undefined,
      tools: [...new Set(r.toolUses.map(t => classifyTool(t.name, t.input)))],
    }
    if (e.agentId === undefined && u) {
      const promptSide = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
      if ((await read($, prefixTokens)) === 0) await update($, prefixTokens, () => promptSide)
      await update($, lastPromptTokens, () => promptSide)
    }
    const t = await read($, task)
    if (!t) return r
    const isMain = e.agentId === undefined
    const updated: TaskState = {
      ...t,
      steps: [...t.steps, step].slice(-2000),
      mainSteps: t.mainSteps + (isMain ? 1 : 0),
      firstTools: isMain && t.mainSteps < 2 ? [...new Set([...t.firstTools, ...step.tools])] : t.firstTools,
      readCount: isMain && t.mainSteps < 2 && step.tools.includes('read') ? t.readCount + 1 : t.readCount,
      lastAskedUser: isMain ? r.toolUses.some(x => x.name === 'AskUserQuestion') || /\?\s*$/.test(r.answer) : t.lastAskedUser,
      lastOpen: isMain ? r.stopReason === 'tool_use' : t.lastOpen,
    }
    // One re-check after the first two main-loop requests (§8.4). It changes the logged classifier route, never P0's model.
    if (isMain && updated.mainSteps === 2 && !t.probed) {
      const d0 = t.decision as Decision
      const start = classifyPrompt('')
      const base = { ...start, route: d0.route.id, confidence: d0.route.by === 'unsure' ? 0 : 0.9, scores: { R1: d0.route.id === 'R1' ? 1 : 0, R2: 0, R3: 0, R4: 0, R5: 0 } }
      const re = probe(base, { tools: updated.firstTools, toolErrors: updated.toolErrors, readCount: updated.readCount })
      if (re.probed) {
        const d1 = decide({ classification: re.classification, context: { convTokens: 0, currentModel: t.actual } }, policy)
        updated.probedDecision = d1
        updated.probed = re.probed
        updated.classifier = { ...t.classifier, route: d1.route.id }
        const label = t.arm === 'p0'
          ? p0Badge(t.p0Main!, d1.route.id, d1.main, t.escalated)
          : badgeText({ decision: d1, actual: t.actual, mode: t.overrideTag === 'manual' ? 'manual' : 'shadow', probed: re.probed })
        await update($, badge, () => label)
        $.ui.status(label)
      }
    }
    await update($, task, () => updated)
    return r
  })

  // P0: read-only subagents on Haiku; others on the task's P0 model (they'd otherwise inherit the
  // session's own model). A model the caller set, forks and the advisor's own definition are left alone.
  on('agent.spawn', async ($, e, next) => {
    const t = await read($, task)
    if (!t || t.arm !== 'p0' || e.fork || e.model !== undefined || /sp-advisor/.test(e.subagentType)) return next(e)
    return next({ ...e, model: isReadOnlyAgent(e.subagentType) ? 'haiku' : t.p0Main ?? 'sonnet' })
  })

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    const t = await read($, task)
    if (!t) return r
    const isError = 'isError' in r && r.isError === true
    const category = classifyTool(e.tool, e)
    const file = editedFile(e.tool, e)
    const floor = file ? floorFor([file], cfg) : null
    const ts = now()
    const events = [...t.events]
    let { lastErrorSig, consecutiveErrors, testFails, lastTestPassed } = t
    let trigger: string | null = null
    if (isError) {
      const sig = errorSignature(e.tool, ('text' in r && typeof r.text === 'string' ? r.text : '') ?? '')
      if (sig === lastErrorSig) {
        events.push({ kind: 'retry', detail: 'same error twice', ts })
        trigger = trigger ?? 'the same error twice'
      }
      lastErrorSig = sig
      consecutiveErrors += 1
      if (consecutiveErrors >= 3) trigger = trigger ?? 'three tool errors in a row'
    } else consecutiveErrors = 0
    if (category === 'test') {
      const key = String((e as { command?: unknown }).command ?? e.tool).slice(0, 200)
      lastTestPassed = !isError
      if (isError) {
        testFails = { ...testFails, [key]: (testFails[key] ?? 0) + 1 }
        // The most specific reason wins: a repeatedly failing test over a repeated error.
        if (testFails[key]! >= 2) trigger = 'two failed runs of the same test'
      }
    }
    if (floor) events.push({ kind: 'risky-path', detail: `${file} needs ${floor} (advisor)`, ts })
    let escalated = t.escalated
    if (trigger && !t.escalated) {
      escalated = true
      if (t.arm === 'p0') {
        events.push({ kind: 'escalation', detail: trigger, ts })
        const failing = Object.entries(testFails).filter(([, n]) => n > 0).map(([k]) => k).slice(0, 3).join('; ')
        const summary = `${trigger}. Failing checks: ${failing || 'none recorded'}. Last error: ${lastErrorSig ?? 'none'}. Files edited so far: ${t.editedFiles.length}.`
        await appendEscalation($, trigger, summary)
        const label = p0Badge(t.p0Main!, t.classifier.route, (t.decision as Decision).main, true)
        await update($, badge, () => label)
        $.ui.status(label)
      } else events.push({ kind: 'escalation-would', detail: trigger, ts })
    }
    await update($, task, cur =>
      cur
        ? {
            ...cur,
            events,
            lastErrorSig,
            consecutiveErrors,
            testFails,
            lastTestPassed,
            escalated,
            editedFiles: file && !cur.editedFiles.includes(file) ? [...cur.editedFiles, file].slice(-200) : cur.editedFiles,
            toolErrors: cur.toolErrors + (isError ? 1 : 0),
            testRuns: cur.testRuns + (category === 'test' ? 1 : 0),
            testFailures: cur.testFailures + (category === 'test' && isError ? 1 : 0),
          }
        : cur,
    )
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    const t = await read($, task)
    if (!t) return r
    const headAtEnd = t.editedFiles.length ? await headCommit($) : null
    const done = { ...t, headAtEnd }
    await update($, task, () => done)
    await writeRow($, done, rowCtx())
    return r
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const text = await read($, badge)
    if (!text) return next(e)
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>{text}</Text>
  })
}
