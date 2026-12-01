// SP-AI-Workflow model selector, Claude Code adapter, SHADOW MODE ONLY (SPEC r2 §4, §14).
// It classifies each task, shows which model it would use, adds one context line at task start
// and writes an outcome row. It never changes a request's model or effort: turn.step and
// agent.spawn pass everything through unchanged. Routing arrives later, route by route, behind guards.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { TaskState } from '../types'
import {
  JEV_ENDPOINT, POLICY_TEXT, badgeText, classifyPrompt, classifyTool, classifyWithBackend, contextLine, decide, editedFile,
  fnv1a, freshContextSaving, isInjected, liveRow, loadPolicy, parseTags, parseYaml, probe, readsAsFollowUp, tierOf,
  type Backend, type BackendResult, type Decision, type ModelTier, type Route, type Step, type Transport,
} from './vendor/selector.js'

const badge = atom({ plugin: 'model-selector', key: 'badge' } as const, null as string | null)
const task = atom({ plugin: 'model-selector', key: 'task' } as const, null as TaskState | null)
const prefixTokens = atom({ plugin: 'model-selector', key: 'prefixTokens' } as const, 0)
const lastPromptTokens = atom({ plugin: 'model-selector', key: 'lastPromptTokens' } as const, 0)

type Config = {
  mode: 'off' | 'shadow' | 'auto'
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
    if (!['off', 'shadow', 'auto'].includes(ms.mode)) return { ...off, error: `mode must be off, shadow or auto` }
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
    backend: t.backend,
  }, ctx.policyId)
  try {
    await $.fs.write(`${ctx.spoolDir}/${t.id}.json`, JSON.stringify(row))
  } catch (err) {
    $.ui.log(`model-selector: could not write the outcome log: ${String(err)}`, { to: 'debug' })
  }
}

export const register: Register = on => {
  const policy = loadPolicy(POLICY_TEXT)
  let cfg: Config = parseConfig(null)
  let root = ''
  let sessionId = ''
  let spoolDir: string | null = null
  let home = ''
  let backendFailures = 0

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
    await $.command.register({ name: 'selector-why', description: 'Show why the model selector chose what it did for the current task' })
    return r
  })

  on('command.run', { command: 'selector-why' }, async $ => {
    const t = await read($, task)
    const repo = `Repo id: ${fnv1a(root)} · classifier backend: ${cfg.backend}`
    if (!t) return { text: [cfg.error ? `Model selector is off: ${cfg.error}` : 'No task classified yet in this session.', repo].join('\n') }
    const d = (t.probedDecision ?? t.decision) as Decision
    const rejected = d.considered.rejected.map(r => `${r.model} (${r.reasons.join(', ')})`).join('; ')
    const b = t.backend
    const backendLine = b.by === 'rules' ? '' : `Classifier: ${b.by}${b.fallback ? ` (fallback: ${b.fallback})` : ''}${b.jevLatencyMs !== null ? ` · Jev ${b.jevLatencyMs} ms` : ''}`
    return { text: [`Policy ${d.policy} · shadow mode (nothing is rerouted)`, repo, backendLine, ...d.trace, rejected ? `Rejected: ${rejected}` : '', t.probed ? `Re-checked after the first steps: ${t.probed}` : ''].filter(Boolean).join('\n') }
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
    if (!isNew) return changed ? next({ ...e, text }) : next(e)

    if (prev) await writeRow($, prev, { spoolDir, sessionId, root, policyId: policy.id })
    const actual = tierOf(await $.session.model())
    const conv = Math.max(0, (await read($, lastPromptTokens)) - (await read($, prefixTokens)))
    // Rules first; the configured backend (haiku | jev) only for unclear prompts, with gates and fallback.
    const br = await runBackend($, text, cfg, home, fnv1a(root), backendFailures)
    if (br.failed) backendFailures++
    const pred = br.prediction
    const named = [...text.matchAll(/[\w./-]+\.\w{1,5}\b/g)].map(m => m[0])
    const decision = decide(
      { classification: pred.classification, context: { convTokens: conv, currentModel: actual }, tags: { model: tags.model, manual: tags.manual }, riskyPathFloor: floorFor(named, cfg) },
      policy,
    )
    const fresh = conv > 50_000 && decision.route.id !== 'R1' ? freshContextSaving(conv, policy.breakEven.expectedSteps[decision.route.id]) : null
    const now = new Date().toISOString()
    const next_: TaskState = {
      id: fnv1a(`${sessionId}/${now}/${text.slice(0, 200)}`), startedAt: now,
      promptExcerpt: cfg.logPrompts ? text.slice(0, 200) : '', actual, decision, probedDecision: null, probed: null,
      overrideTag: tags.manual ? 'manual' : tags.model ?? null, steps: [], mainSteps: 0, firstTools: [], readCount: 0,
      testRuns: 0, testFailures: 0, toolErrors: 0, lastAskedUser: false, lastOpen: false,
      backend: { by: br.by, asked: br.asked, fallback: br.fallback, jevLatencyMs: br.jev?.latencyMs ?? null, jevConfidence: br.jev?.confidence ?? null },
    }
    await update($, task, () => next_)
    const label = badgeText({ decision, actual, mode: tags.manual ? 'manual' : 'shadow', freshHint: fresh })
    await update($, badge, () => label)
    $.ui.status(label)
    if (tags.manual) return next({ ...e, text })
    return next({ ...e, text, context: [...(e.context ?? []), contextLine(decision, actual)] })
  })

  // Pass-through: the request goes out exactly as the engine built it. Only what came back is recorded.
  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    if (cfg.mode === 'off' && !(await read($, task))) return r
    const u = r.usage
    const step: Step = {
      ts: new Date().toISOString(), agentId: e.agentId, model: u?.model ?? e.model, effort: typeof e.effort === 'string' ? e.effort : undefined,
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
    // One re-check after the first two main-loop requests (§8.4), shadow only: it changes the badge, not the model.
    if (isMain && updated.mainSteps === 2 && !t.probed) {
      // Rebuild the task-start prediction from its decision: unsure stays unsure; R1 keeps its signal.
      const d0 = t.decision as Decision
      const start = classifyPrompt('')
      const base = { ...start, route: d0.route.id, confidence: d0.route.by === 'unsure' ? 0 : 0.9, scores: { R1: d0.route.id === 'R1' ? 1 : 0, R2: 0, R3: 0, R4: 0, R5: 0 } }
      const re = probe(base, { tools: updated.firstTools, toolErrors: updated.toolErrors, readCount: updated.readCount })
      if (re.probed) {
        const d1 = decide({ classification: re.classification, context: { convTokens: 0, currentModel: t.actual } }, policy)
        updated.probedDecision = d1
        updated.probed = re.probed
        const label = badgeText({ decision: d1, actual: t.actual, mode: t.overrideTag === 'manual' ? 'manual' : 'shadow', probed: re.probed })
        await update($, badge, () => label)
        $.ui.status(label)
      }
    }
    await update($, task, () => updated)
    return r
  })

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    const t = await read($, task)
    if (!t) return r
    const isError = 'isError' in r && r.isError === true
    const category = classifyTool(e.tool, e)
    const file = editedFile(e.tool, e)
    const floor = file ? floorFor([file], cfg) : null
    await update($, task, cur =>
      cur
        ? {
            ...cur,
            toolErrors: cur.toolErrors + (isError ? 1 : 0),
            testRuns: cur.testRuns + (category === 'test' ? 1 : 0),
            testFailures: cur.testFailures + (category === 'test' && isError ? 1 : 0),
          }
        : cur,
    )
    if (floor) $.ui.log(`model-selector (shadow): ${file} is a risky path; the advisor would need ${floor}`, { to: 'debug' })
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    const t = await read($, task)
    if (t) await writeRow($, t, { spoolDir, sessionId, root, policyId: policy.id })
    return r
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const text = await read($, badge)
    if (!text) return next(e)
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>{text}</Text>
  })
}
