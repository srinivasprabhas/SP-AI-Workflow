# SP-AI-Workflow · Block 1: Model Selector — Spec (r2, approved)

**Status:** APPROVED r2 (user, 2026-12-01). Build follows §22; step 0 live checks and step 1 labelling spend quota and wait for a stated budget (Q7). **r3 APPROVED (user, 2026-12-01): adds §8.6, an optional `jev` classifier backend, plus build steps J1–J2 and Q14–16. Not built yet; no Jev API calls until a key and a budget are approved.** J1 has since been built (fixtures only). **r4 APPROVED (user, 2026-12-01): §25, baseline-first measurement (P0) with per-route success, build steps M1–M6 and Q17–Q23. Enabling P0 (M3), live runs (M4 run) and per-route enabling (M6) still need the user's explicit OK.**
**Date:** 2026-12-01 · **Author:** Claude (Opus 5.5) for Prabhas
**Builds on:** [`ROUTING-SPIKE.md`](ROUTING-SPIKE.md). Every capability this spec relies on is marked there as VERIFIED, or listed under §24 Open questions.
**r2 changes** (from a research review the user approved):
- data before rules;
- labels separate from routes;
- cost per *successful* task, measured against three baselines, with a go/no-go;
- a probe after the first steps;
- escalation discipline;
- effort before model, conditionally;
- a staged rollout with guard limits and rollback.

---

## 0. The short version

- **v1 is "delegate first; pick the main model while the context is small".** The evidence (§2) says most savings come from:
  1. **Haiku subagents for reading**;
  2. **fresh, small contexts for new tasks**;
  3. **effort**, if the step-0 test shows it doesn't break the cache.

  Switching the main model mid-session is a small part. Claude Code caches almost all input, and a switch rewrites that cache.
- **Data first.** Before any rule is written, past Claude Code transcripts are mined (read-only, local):
  - segmented into tasks;
  - labelled (Claude proposes labels; the user reviews a sample);
  - split into a tuning set and a held-out set.

  Rules are derived and tuned on that data.
- **Labels describe; routes decide.** 23+ task types are kept as descriptive labels for logs and analysis. Routing uses **5 non-overlapping routes**, each with one policy.
- **The metric is cost per successful task**, counting the whole trajectory, retries and escalation included.
  - Every policy is compared with **always-Opus** (today), **`opusplan`**, and **always-Sonnet**.
  - **Go/no-go:** if the selector doesn't beat all three on the held-out set *and* in shadow data, routing stays off.
- **Rollout is staged.** Off → shadow → one route at a time, with per-route guard limits and automatic rollback to always-Opus. The policy file is versioned, and every log row carries the policy version.
- **Mechanics** (verified in the spike):
  - `prompt.submit` classifies and adds context.
  - `turn.step` sets model and effort per request, re-applied every step because a rewrite lasts one request.
  - `agent.spawn` sets subagent models.
  - A badge shows the result, because Claude Code's own model indicator doesn't change.

---

## 1. Goal and non-goals

**Goal:** a lower **cost per successful coding task** than today's always-Opus, without a lower success rate, inside the harness the user already uses (Claude Code: desktop Code tab, VS Code, JetBrains, terminal).

**Non-goals (other blocks):**
- Running work on non-Claude models: the future **sub-agent spawning** block. The selector only *recommends* (§19).
- Multi-step orchestration beyond injecting pattern guidance: the **orchestration** block.
- Non-coding work.
- Tying to any one project.

---

## 2. Evidence

These findings come from the research review (8 articles, Anthropic's choosing-a-model page, about 25 routers, benchmarks and papers). They are **as summarised by that review session**; this session has not re-read the sources. The paper IDs are as given there.

| Finding | Source | What it changes here |
|---|---|---|
| A rule-based router cost **3× unrouted Opus** by over-escalating. A trained classifier on embeddings plus metadata matched Opus quality at **53% less** spend. Opus used as the router caught only **7 of 147** hard steps. | TwinRouterBench (arXiv 2605.18859) | Rules must be tuned on data and guarded by cost per success (§13). Evaluate a trained classifier once labels exist (§8.5). **Never use Opus or Fable as the router.** |
| Prompt-only routers plateau near each model's average and collapse out of distribution. Early-trajectory signals beat prompt-only by about **15 pp Route-AUC**. | Routing Plateau; SWE-Router (arXiv 2607.00053) | Add a probe: one re-evaluation after the first 1–2 steps (§8.4). |
| **98.6%** of input tokens were cached. Delegating turns to a cheaper model **raised** cost in half the settings tested. | TurnCost (arXiv 2610.15093) | Keep the break-even rule (§11.3); v1 is delegate-first; cost is measured per task, not per token. |
| OpenRouter Auto changes **effort before model**, and switches model only on a task change or repeated failure. | OpenRouter Auto | Effort before model, conditionally (§11.4); switches only at boundaries or on escalation. |
| Cascades pay off only if the judge's error rate is ≤ about **0.1**. | RouterBench | Escalation triggers are **execution outcomes only** (tests, errors), never a model's self-assessment (§10.6). |
| Many routers don't beat the best single model. | LLMRouterBench; RouterEval | Three fixed baselines and a go/no-go (§13). |
| Few, **non-overlapping** routes; overlapping routes cause arbitrary routing. | Arch-Router | 5 routes with precedence; labels kept separate (§9). |
| Staged rollout, independent guard limits, per-segment breakdowns, rollback through config, one schema for logs and eval cases. | LaunchDarkly (AI configs and experimentation) | §17 rollout; §15 one schema. |
| Capability-first for advanced coding; evaluate on your own tasks; effort is a lever. | Anthropic, *Choosing a model* | Unsure → Opus; own-data evaluation; effort lever. |
| Also reviewed: RouteLLM, FrugalGPT, AutoMix, Not Diamond, Martian, claude-code-router, ACRouter (2606.22902); articles by Eden AI, Cannyfore (×2), Collin Wilkins, Profound Logic CoderFlow, GainHQ, TestingTitbits. | — | General background for the pattern choices. |

---

## 3. What the spike settled

| Capability | Status | Design consequence |
|---|---|---|
| Read the prompt and add context at `prompt.submit` | VERIFIED | The classifier lives here; the label, route and reason go to the model as context. |
| Reroute a request at `turn.step` | VERIFIED; lasts **one request**; invisible to `/model` and `$.session.model()` | Re-apply on every step. The badge is the source of truth. Context tells the model which model it is (Sonnet called itself Opus). |
| Reroute subagent requests at `turn.step` (`e.agentId`) | VERIFIED | Can override any subagent, including built-ins. |
| Set a subagent's model at `agent.spawn` | VERIFIED | The primary way to delegate. |
| Haiku via `$.model.complete` / `$.model.classify` | VERIFIED; counts in session cost; counting against Max presumed | Fallback classifier only, about 100 tokens a call. |
| Set effort per request at `turn.step` | VERIFIED (low: 0 thinking tokens, max: 179) | The cache effect of a change is **unmeasured** → step 0 (§11.4). |
| Badge and status line | VERIFIED in the test kit, 4 surfaces; live pending | Live check in step 0. |
| Cost of a switch | VERIFIED: about the whole conversation rewritten to the new model's cache | Break-even rule (§11.3). |
| Thinking dropped Opus→Sonnet | Documented by the API, not observed | Delegate rather than switch. |
| Server-side advisor tool in this build | Observed in the debug log | Conflicts with clean-restart escalation (§10.6; Q5). |
| Per-request model, usage and cache fields in transcripts | VERIFIED in stream-json; transcripts carry the same | Makes the transcript mining (§16) possible. |

---

## 4. Architecture

```
            ┌───────────────────── harness-neutral core (TypeScript, pure) ─────────────────────┐
 prompt ──► │ tags → boundary detector → signals → label + route classifier → (Haiku fallback)  │
 + repo     │   → policy(route) + floors + break-even + effort rule → Recommendation (§12)      │
 signals    │   probe (after 1–2 steps): files read, errors, tests, diff size → re-evaluate once │
            │   escalation controller: execution triggers → ≤1 clean-restart escalation         │
            └──────────────────────────────────────┬─────────────────────────────────────────────┘
                                                   │ ports (read file, git stat, small-model classify, log)
            ┌──────────────────────────────────────▼─────────────────────────────────────────────┐
            │ Claude Code adapter (plugin mod)                                                    │
            │  prompt.submit → classify, store task in $.state, add context                       │
            │  turn.step     → model + effort, main and subagents, every step; feeds the probe     │
            │  agent.spawn   → subagent model by route and pattern                                │
            │  tool.call     → test results, error signatures, tool errors (probe and escalation) │
            │  turn.complete → outcome events · ui.render AbovePrompt + $.ui.status → badge       │
            └────────────────────────────────────────────────────────────────────────────────────┘
 Offline (CLI, Node): transcript miner · labeller · counterfactual evaluator · outcome ingest · guards
```

The core has **no I/O of its own**. The same code runs in the adapter, the offline evaluator, unit tests, and later in other harnesses.

---

## 5. Triggers, tags, config and policy

### 5.1 Config file: `.sp-ai-workflow.yaml` at the repo root
- **Why this name and format:**
  - One file for every block (`modelSelector:`, later `spawning:` …).
  - Harness-neutral: not under `.claude/`.
  - YAML, because it needs comments; it matches the catalog. A JSON Schema gives editors validation.
  - A dotfile at the root, found by walking up like `.editorconfig`, and committed so a team shares it.
- **Personal overrides:** `.sp-ai-workflow.local.yaml`, gitignored.
- **User level:** `~/.sp-ai-workflow/config.yaml` holds sensitive repos, external-model approvals and the data location. API keys are named by environment variable only.
- **Risk:** the mod has no Node, so the YAML parser is bundled and pure JS (checked in step 0). Fallback: the same schema as JSON.

```yaml
# .sp-ai-workflow.yaml
modelSelector:
  mode: shadow          # off | shadow | auto. auto enables only routes the policy marks `enabled`
  floors: { main: sonnet, unsure: opus }
  riskyPaths:
    - { glob: "db/migrations/**", minModel: opus, risk: high }
    - { glob: "src/auth/**",      minModel: opus, risk: high }
    - { glob: "infra/**",         minModel: sonnet, risk: high, advisor: required }
  sensitive: false
  external: { allowed: false }
  classifier: { backend: rules, confidence: 0.7 }   # rules | haiku | jev (§8.6)
```

### 5.2 Policy file (versioned, separate from repo config)
- The routing policy lives in **`policy/model-selector.policy.yaml`**, in this repo and shipped with the plugin. It holds:
  - route definitions and precedence;
  - the type→route map;
  - each route's models, pattern and effort rule;
  - guard limits;
  - each route's state (`off | shadow | enabled | rolled-back`).
- It has a **semver version plus a content hash**, e.g. `policy: 0.3.1+a1b2c3`.
- **Every log row records it.**
- Rollback is a config change: a route's state flips to `rolled-back` (→ always-Opus for that route), written by the guard job (§17) or by hand.
- A user-level `~/.sp-ai-workflow/route-state.yaml` overrides route states, so an automatic rollback never edits the repo.

### 5.3 Per-prompt tags
Tags match as whole tokens, case-insensitive; they are stripped before the model sees the prompt (verified).

| Tag | Effect |
|---|---|
| `#auto` | Selector on for this task, even with no config (still obeys route states) |
| `#manual` | Selector off for this task; badge `manual` |
| `#opus` / `#sonnet` / `#haiku` | Force the main-loop model; counts as a task boundary; **logged as a labelled correction** (§15.3) |
| `#new` | Force a task boundary |

- `#haiku` keeps the main loop on Sonnet and puts subagents on Haiku, unless `allowHaikuMain: true` (Q3).
- With no config and no tag, the selector is **off**.

---

## 6. Task-level labels and boundaries

- **A label and route belong to a task, not a prompt.** Follow-ups inherit them: "yes, go ahead", "fix that too", answers to the model's questions.
- The main model and effort change **only** at:
  - a task boundary;
  - the single probe re-evaluation while the context is small (§8.4);
  - never otherwise.
- Escalation goes to a clean-restarted advisor or subagent (§10.6), never to a main-loop switch.

A new task starts when any of these holds (checked in order):
1. `#new` or a `#model` tag.
2. A session start, `/clear`, or a compaction boundary.
3. The previous turn ended with an answer and no open plan or question, **and** the new prompt doesn't read as a follow-up:
   - *Follow-up:* short affirmations; under ~12 words with a pronoun or "also/too/again"; a reply to the model's question; files already in the task.
   - *New task:* an imperative with a new subject or paths; a different route from rules with confidence ≥ 0.8.
4. Still ambiguous: `$.model.classify(…, ["continue","new task"], { model: "haiku" })`; if undecided, **continue**.

These boundary rules are themselves **tuned on the labelled transcript set** (§16), where segment boundaries are part of the labels.

---

## 7. Descriptive task labels (for logs and analysis only)

Labels never decide a route on their own. They feed the type→route map (§9.2), analysis, per-segment guard breakdowns and the benchmark priors. `id` is used in logs.

| id | Label | id | Label |
|---|---|---|---|
| `typo-rename` | Typo or rename | `review-code` | Code review |
| `bug-known` | Bug fix, cause known | `review-security` | Security review |
| `bug-unknown` | Bug fix, cause unknown | `incident` | Production incident, error tracking |
| `test-unit` · `test-integration` · `test-e2e` | Writing tests | `performance` | Performance |
| `feature-small` | Small feature | `docs` | Documentation |
| `feature-large` | Large feature | `explore` | Codebase questions, exploration |
| `refactor` | Refactor | `ci-cd` | CI/CD |
| `migration-schema` | Migration: schema | `build-deploy` | Build and deployment |
| `migration-data` | Migration: data | `deps` | Dependency management |
| `migration-framework` | Migration: framework | `data-db` | Data and database operations |
| `migration-language` | Migration: language | `scaffold` | Environment and scaffolding |
| `migration-dependency` | Migration: dependency upgrade | `observability` | Observability and logging |
| `migration-api` | Migration: API version | `release-git` | Release and git operations |
| `architecture` | Architecture or design | `prompt-agent` | Prompt and AI-agent engineering |

**Axes** (also descriptive, and route inputs):

| Axis | Values |
|---|---|
| Scope | `XS` 1 file, <20 lines · `S` 1–3 files · `M` 4–15 files · `L` >15 files or cross-package · `?` |
| Risk | `low` · `med` · `high` |
| Clarity | `clear` · `partial` · `vague` |

Signals: paths named in the prompt, `git diff --stat`, languages and manifests, whether tests exist (no tests → risk +1), CI present, risky-path matches, stack traces, destructive verbs.

---

## 8. Classification

### 8.1 What is classified
`{ label, scope, risk, clarity } → route`. Then a **route-level confidence** decides whether to fall back.

### 8.2 Rules first, derived from data
- Rules are data (`rules/*.yaml`): keyword and signal features with weights.
- They are **derived and tuned on the tuning split** of the labelled transcripts (§16), not written from guesses.
- The held-out split is never used for tuning.

### 8.3 Haiku fallback
- If route confidence is below the threshold, or the top two routes are within 0.1: `$.model.classify` with **only the shortlisted route names** (2–3) and the prompt, plus at most 8 s and ~100 tokens.
- If it is still unsure: **`unsure` → Opus main**.

### 8.4 Probe: one re-evaluation after the first steps
- After the task's **first 1–2 model steps** (counted at `turn.step`), the classifier runs once more with execution signals:
  - files read (count, spread across packages);
  - errors hit (tool errors, stack traces in output);
  - test results (ran, passed, failed);
  - diff size so far.
- **What it may change:**
  - **The main model**, only if the conversation beyond the shared system prefix is still under the break-even threshold (§11.3: switchCost is cents). In practice, early in a fresh task.
  - **Otherwise only subagent and advisor choices**: add scouts, attach an advisor, raise the risk floor for the advisor.
- **One re-evaluation per task.** Its result is logged as `reclassified` with before and after.

### 8.5 Trained classifier (later; never Opus or Fable as the router)
- Once the labelled set exists, evaluate a **simple trained classifier** against the rules, on the same held-out split and by the same metric (cost per success, §13):
  - logistic regression on cheap features (keywords, signals, probe features);
  - optionally a small embedding model (Q9).
- Whichever wins becomes the default. The rules stay as the explainable fallback.
- **Opus and Fable are never used as the router** (TwinRouterBench: 7 of 147).

### 8.6 Classifier backend, per project: `rules | haiku | jev` (r3; approved addition, not built)
The backend decides only the **unclear** cases. Set in `.sp-ai-workflow.yaml`:
```yaml
modelSelector:
  classifier:
    backend: rules      # rules | haiku | jev   (default: rules)
    confidence: 0.7     # below this, the backend is asked
    timeoutMs: 1500     # jev only; on timeout, fall back (below)
```

**What every backend shares:**
- **Rules always run first** and decide every case they are confident about.
- **Floors are enforced after any backend answers**, never by the backend:
  - the main loop never goes below Sonnet;
  - `riskyPaths` minimum models;
  - unsure → Opus;
  - route states.
- **A backend picks a route, not a model.** It is asked to choose among the shortlisted route ids (R1–R5). The policy table then maps the route to models (§9.1). One mapping stays responsible for models, floors and break-even.
- **Logging:** every backend answer goes to the outcome row (`route_by: haiku|jev`, latency, cost), so backends can be compared on real tasks (point 5 below).

| backend | when it runs | what leaves the machine | status |
|---|---|---|---|
| `rules` | always first | nothing | built (step 3) |
| `haiku` | rules unsure | the prompt, to Anthropic (same as the session itself) | §8.3; offline evaluation needs a small live budget |
| `jev` | rules unsure, **non-sensitive repos only** | a short description of the prompt, to TypeSafe AI, a third party | **designed here, not built; no API calls made** |

**Jev, as verified on 2026-12-01** from the OpenRouter router docs and Pulumi's 2026-09-28 post. Neither page states prompt retention or a routing-quality benchmark.
- **What it is.** Jev is TypeSafe AI's "decision model". It answers over options the caller supplies (a choice, yes/no questions, a score) and never outside them, which is what a route classifier needs.
- **OpenRouter's `typesafe/jev-router` model id is a different thing.** It picks a model *and runs it*, so the chosen model writes the response. It can't be the classifier here: Claude Code runs only Claude models, and a router call would generate a whole answer. **We'd use Jev's decision call, not the router model id.** The exact endpoint, request shape and key source (TypeSafe or OpenRouter) are **to verify** before building.
- **Cost and latency** (third-party figures, Pulumi citing TypeSafe): about $0.042 per million input tokens, output free; a routing call is a few hundred tokens (about $0.00003); 70–500 ms. These are not independently measured.
- **Effort.** The OpenRouter router also returns an effort pick; a route choice over our options returns none.
  - Step 0 showed Claude Code *can* change effort per request without losing the cache (§11.4 Branch A).
  - Even so, any effort Jev suggests is **logged only**, and is applied only under `effort: auto` once the outcome log shows it helps.

**Rules for using Jev:**
1. **Only for unclear cases.** Rules first. Jev is asked only below `confidence`, and only with the 2–3 shortlisted routes.
2. **Gated like external models (§19.2), checked per request, never stored:**
   - approved once per repo;
   - the exact payload is scanned for secrets before sending, and any hit means no call;
   - never on repos marked `sensitive`.

   The payload is the prompt cut to 600 characters with the §16.3 secret masking applied, plus the route options. It carries no file contents, no transcript and no tool output.
3. **Never breaks routing.** Any of the following falls back to rules + Haiku (if `haiku` is allowed), else to unsure → Opus:
   - timeout (`timeoutMs`, default 1500);
   - network error or non-200 response;
   - an answer outside the options;
   - missing key;
   - failed gates.

   A failure is logged with its reason. After 3 failures in a session, Jev is skipped for the rest of that session.
4. **Compare before defaulting.** Neither `haiku` nor `jev` becomes the default until the outcome log shows, on your tasks:
   - route agreement with the later probe and with overrides;
   - under-routing rate (the costly error);
   - latency;
   - cost per success.

   This uses the same go/no-go machinery (§13), on shadow data first.
5. **Key handling.** It needs an OpenRouter or TypeSafe API key, which you don't have yet.
   - The key is read only from an environment variable (`SPW_JEV_API_KEY`, or `OPENROUTER_API_KEY` if Jev is reached through OpenRouter). Never from `.sp-ai-workflow.yaml`, never written to the spool or logs.
   - In this repo `.env*` stays gitignored.
   - **Setup, once a key exists:**
     1. Export the variable in your shell profile, or set it in `~/.claude/settings.json` `env`.
     2. Set `classifier.backend: jev` for the repo.
     3. Approve the repo once when asked.
   - **Until then, no Jev code makes network calls.** Build step J1 (below) uses recorded fixtures only.

**Comparison with Pulumi's jev-router** (github.com/dirien/jev-router, Apache-2.0 as stated in the post; code not read here and nothing copied):

| | Pulumi jev-router | this selector |
|---|---|---|
| Hook into Claude Code | a local proxy on localhost that Claude Code's requests go through, kept running by launchd/systemd; it rewrites only the request's `model` | a mod (`turn.step` / `agent.spawn` / `prompt.submit`); no proxy, no background service |
| When it decides | each new typed message; tool steps and subagents keep the tier | each **task** (follow-ups inherit), plus one probe after the first steps |
| Switching | per message; tier only goes **up** within a session; fresh decision after 10 min idle, compaction or `/clear` | only at task boundaries, gated by the break-even rule; step-down allowed at a boundary |
| Prompt cache | the post states each switch throws the cache away | measured (STEP0, ROUTING-SPIKE), and priced into break-even |
| Overrides | `/model` pins a family; `#fast` `#balanced` `#frontier` `#max` tags | `#opus` `#sonnet` `#haiku` `#manual` `#auto` `#new`; risky-path floors |
| Evaluation | ships a 58-prompt labelled set | your 105 labelled tasks, tuning/held-out split, outcome log |

**Ideas worth testing from it** (as techniques, not code):
- "tier only goes up within a session";
- a fresh decision after an idle gap longer than the cache TTL.

If any code is ever adapted, Apache-2.0 requires keeping its licence and NOTICE, as with Harnest (Appendix A).

---

## 9. Routes (what actually decides)

### 9.1 Five non-overlapping routes, by precedence
A task gets the **first** route whose condition holds, so routes cannot overlap.

| # | Route | Condition (from labels, axes and signals) | Main loop | Pattern | Subagents | Advisor |
|---|---|---|---|---|---|---|
| R1 | **design-or-high-risk** | risk `high` (risky path, prod incident, security, destructive data, schema or data migration), **or** label `architecture` / agent design, **or** `unsure` | **Opus** | Solo + read-only fan-out | Haiku scouts (Sonnet for security reads) | Opus final diff review when edits were made |
| R2 | **read-only** | No edits expected: `explore`, Q&A, `review-code` that returns comments only | Sonnet if context small, else keep the current model (break-even) | Fan-out + reduce | Haiku scouts | — |
| R3 | **mechanical-bulk** | Clarity `clear` **and** the same transformation over many files (≥ M): multi-file renames, codemods, language-migration batches, version bumps across call sites | Sonnet | Fan-out workers | Haiku or Sonnet workers per batch | Opus final review of a sample plus the diff summary |
| R4 | **multi-file-or-unclear** | Scope ≥ M, **or** clarity `partial`/`vague`, **or** label `bug-unknown`/`performance`/`ci-cd`/`build-deploy` failures | Sonnet | Worker + advisor; Hybrid (planner first) when scope `L` | Haiku scouts; Opus planner (writes failing tests first) for `L` | Opus on escalation triggers (§10.6) |
| R5 | **routine-edit** | Everything else: scope ≤ S, clarity `clear`, risk ≤ `med` | Sonnet | Solo | — | Opus on escalation triggers |

- **Risk floors** (`riskyPaths`) apply on top of any route: main and advisor ≥ `minModel`. A risky path found by the probe or by a later edit raises the **advisor** requirement, never the main model mid-task.
- **Main floor:** never below Sonnet unless `allowHaikuMain`.

### 9.2 Label → route map (default; overridden by the conditions above)

| Default route | Labels |
|---|---|
| R1 | `architecture`, `review-security`, `incident`, `migration-schema`, `migration-data`, `data-db` (destructive writes), `prompt-agent` (new agent design) |
| R2 | `explore`, `review-code` (comments only), `docs` (questions about docs) |
| R3 | `typo-rename` (multi-file), `migration-language`, `migration-dependency` (mechanical), `migration-api` (many call sites, clear mapping) |
| R4 | `bug-unknown`, `feature-large`, `refactor` (M/L), `migration-framework`, `performance`, `ci-cd`, `build-deploy`, `test-e2e`, `test-integration` |
| R5 | `typo-rename` (single file), `bug-known`, `feature-small`, `refactor` (≤S), `test-unit`, `docs` (writing), `deps`, `scaffold`, `observability`, `release-git`, `data-db` (read), `prompt-agent` (edits) |

The map is a starting point: the tuning split may move labels between routes, and the change is recorded in the policy version.

### 9.3 Benchmark priors per route (direct vs proxy)
Public benchmarks only **seed** route-model priors before local data exists (§15.4). Scores live in the catalog with source and date.

| Route | Primary preset | Evidence | Secondary |
|---|---|---|---|
| R1 design/high-risk | Artificial Analysis (intelligence and agentic) | Proxy | SWE-bench Pro |
| R2 read-only | Artificial Analysis (code Q&A and agentic) | Proxy | — |
| R3 mechanical-bulk | **Aider Polyglot** | Direct (edit adherence, multiple languages) | SWE-bench Verified |
| R4 multi-file/unclear | **SWE-bench Pro** | Direct | Terminal-Bench, for `ci-cd` and `build-deploy` labels |
| R5 routine-edit | **SWE-bench Verified** | Direct (Python-skewed) | LiveCodeBench for new functions and algorithms |

Label-level presets for analysis: Terminal-Bench for ops labels (`ci-cd`, `build-deploy`, `scaffold`, `deps`); LiveCodeBench for `performance` and algorithmic work.

---

## 10. Patterns and escalation

- **10.1 Solo.** One model in the main loop.
- **10.2 Strong planner + cheap executor.** An Opus planner **subagent** writes the plan **and the failing tests first**; the Sonnet main loop implements. Wired through context guidance plus `agent.spawn` → Opus.
- **10.3 Cheap worker + strong advisor.** Sonnet works; the Opus advisor is engaged only by escalation (§10.6).
- **10.4 Read-only fan-out.** Haiku scouts (Read, Grep, Glob only) per slice; the main loop reduces. `agent.spawn` maps read-only agent types → Haiku.
- **10.5 Hybrid.** Scouts → Opus planner subagent → Sonnet main → Opus advisor as circuit breaker and final diff review.

### 10.6 Escalation discipline
- **At most one escalation per task.** After it, the task finishes on the escalated path or hands back to the user. No ladders.
- **Triggers are execution outcomes only** (never a model's self-confidence; RouterBench: judges must be ≤ ~0.1 error):
  - two failed test runs (same test command, non-zero exit or failing tests parsed);
  - the same **normalised error signature** twice (stack-trace top frames plus message, numbers stripped);
  - three consecutive tool errors;
  - an irreversible action about to run on a high-risk path. This is a *gate* (an advisor must approve), not an escalation; it doesn't use up the one escalation.
- **Clean restart.** The stronger model starts fresh, as an advisor or worker subagent. It receives:
  - the **original task** text;
  - a **short failure summary** built deterministically from the log: failing tests, error signatures, files touched, diff stat, what was tried in one line each.

  It does **not** receive the weaker model's transcript. This avoids inheriting a wrong frame, and keeps the strong model's context small and cheap.
- *Consequence:* Claude Code's native server-side advisor reads the conversation, so it is **not** a clean restart. Use it only if the measured cost per success says so (Q5).
- **Escalation rate is a guard metric** per route (§17).

---

## 11. Policy rules

### 11.1 Route table
§9.1 is the route table. It is the whole policy surface; there are no per-label rows.

### 11.2 Modifiers (in order; floors only raise)
1. **Tags.**
2. **Route state** (`off`/`shadow`/`rolled-back` → no routing for that route: the session's model stays, the badge says `would route` or `rolled back`).
3. **Unsure** → R1 (Opus).
4. **Risk floors** (`riskyPaths`).
5. **Break-even** (§11.3) for any main-model change.
6. **Local outcomes** (§15.4): may raise a route's model automatically; lowering it only produces a suggestion.
7. **Main floor** (Sonnet).

### 11.3 Break-even rule for main-model changes
A change rewrites the conversation into the new model's cache once (spike: about 22k of a 45k context).

```
switchCost   ≈ convTokens × cacheWritePrice(new)           # conversation beyond the shared system prefix
stepSaving   ≈ convTokens × (cacheReadPrice(old) − cacheReadPrice(new))
             + avgOutTokens × (outPrice(old) − outPrice(new))
expectedSteps(route, scope): taken from the transcript data (§16), not guessed
change only if  stepSaving × expectedSteps > 1.5 × switchCost
```

- **Worked example:** 50k-token conversation, Opus→Sonnet, 1h-TTL write.
  - switchCost ≈ 50k × $4/M = $0.20.
  - stepSaving ≈ $0.01.
  - So it needs at least 30 steps. **A small task in a long conversation stays on the current model**; the selector delegates reading to Haiku and suggests starting fresh.
- **Fresh or short contexts** (under ~10k tokens beyond the prefix) change freely.
- Prices are a proxy for Max plan usage (Q2).

### 11.4 Effort before model, conditionally (decided by step 0)
- The API reference says a top-level effort change mid-conversation invalidates the messages cache, unless a per-message effort is used. It is unknown whether Claude Code's `turn.step` effort uses the per-message form on the user's models.
- **Step 0 measures it:** same session, same model, alternate `#effort` across turns, compare `cache_read_input_tokens`.
  - **Branch A (the cache survives):** effort is the **first lever**. For short tasks in long contexts, lower effort per route instead of switching model; the effort column joins the route table.
  - **Branch B (the cache breaks):** effort is **fixed per task**, decided only at task start and only when the break-even rule allows it, treated exactly like a model change. Otherwise the session's effort (`high`) stays.
- **Result (step 0, 2026-12-01): Branch A.** On Opus 5.5, effort changed low→max across resumed turns with full cache reads each time (40,366 → 41,392 read; writes only the new tail). See [STEP0-RESULTS.md](STEP0-RESULTS.md).
  - Effort is the first lever, still applied at task boundaries for predictability.
  - Re-check on Sonnet before relying on it there.

---

## 12. Recommendation format

```yaml
policy: 0.3.1+a1b2c3
task:  { id: t_8f2c, label: bug-unknown, scope: M, risk: med, clarity: partial }
route: { id: R4, confidence: 0.82, by: rules, state: enabled }   # by: rules | haiku | probe | tag | default
pattern: worker-advisor
executor: { harness: claude-code, model: sonnet, effort: null }   # null = session effort (Branch B default)
subagents: { scouts: haiku, planner: null }
advisor:   { model: opus, trigger: "2 failed test runs | repeated error | 3 tool errors", escalationsLeft: 1 }
free:      { option: null, blocked: "external.allowed is false" }
stepUp:    "one clean-restart escalation to Opus advisor with failure summary"
switch:    { from: opus, to: sonnet, breakEven: "ok: 8k-token context" }
basis:     { prior: swe-bench-pro (direct), local: "R4 sonnet: 14/17 succeeded, $0.41/success vs opus $0.63" }
why:       "stack trace + no file named + 6 files in diff → bug-unknown/M → R4"
```

- **Badge:** `→ Sonnet · R4 multi-file/unclear · bug (cause unknown) · advisor Opus on failure · ↓ from Opus (fresh context)`
- Shadow mode shows `would route`. Other prefixes: `manual`, `rolled back`, `unsure → Opus`.

---

## 13. Success metric, baselines and go/no-go

### 13.1 Cost per successful task
- `costPerSuccess(policy, route) = Σ cost of every task in the route / number of successful tasks`
- **Cost counts the whole trajectory:**
  - all main and subagent steps;
  - advisor and escalation;
  - the Haiku classifier calls;
  - the cache writes caused by switches;
  - **redo turns** (the user rejects or asks again within the task).
- A cheap attempt that fails is pure loss.
- **Success:**
  - the task's tests pass, where tests exist;
  - **and** the change is kept (§15.4: not reverted or discarded within 24 h);
  - **and** no user redo override.
- Tasks with no tests and no edits (R2) succeed when the user doesn't re-ask the same question.

### 13.2 Three fixed baselines
1. **always-Opus**: today.
2. **`opusplan`**: Claude Code's built-in Opus-for-planning, Sonnet-for-execution alias.
3. **always-Sonnet**.

Every policy version is evaluated against all three, per route and overall, with per-segment breakdowns (route × label × repo).

### 13.3 Go/no-go
- **Offline:** on the **held-out** split, the counterfactual cost per success (§16.4) of the selector must beat all three baselines, with the success rate not below always-Opus beyond the confidence interval.
- **Shadow:** over the shadow period, the selector's *would-route* decisions, re-costed against what actually ran, must agree.
- **If either fails, routing stays off.** The plugin may still ship:
  - shadow mode;
  - the badge;
  - the fresh-context suggestion;
  - Haiku scouts for R2, only if R2 alone passes its own go/no-go.

---

## 14. Rollout (LaunchDarkly-style)
Stages:
1. **Off.**
2. **Shadow, all routes:** at least 2 weeks, or until each route has n ≥ 30 tasks.
3. **Enable one route at a time**, starting with the lowest-risk saving: **R2 read-only (Haiku scouts)**, then R3, R5, R4. **R1 stays on Opus.**
4. Each route runs on its own guard limits (below) for n ≥ 30 tasks before the next route is enabled.

Guards and rollback are specified in §17; the policy version is on every log row.

---

## 15. Outcome log (one schema for logs and eval cases)

### 15.1 Storage
- **SQLite** at `~/.sp-ai-workflow/outcomes.db`, per user, never in the repo.
- The mod appends JSONL to `~/.sp-ai-workflow/spool/` via `$.fs`. The CLI (`spw ingest`, using `node:sqlite`) loads it, on demand and at `session.start` through `$.process` if permitted (checked in step 0).

### 15.2 One schema: a log row *is* an eval case
The transcript miner (§16), the live adapter and the eval harness all write the same `task_case` shape, so a live failure becomes a test case with one command (`spw eval export --failures`).

```sql
task_case(id PK, source,               -- live | transcript | fixture
  policy_version, session_id, repo_id, started_at, ended_at,
  prompt_hash, prompt_excerpt,          -- excerpt only with logPrompts opt-in
  features_json,                        -- rule features, repo signals, probe signals
  label, scope, risk, clarity, route, route_by, confidence,
  decision_json,                        -- the Recommendation
  gold_label, gold_route, gold_by,      -- human or correction labels (§15.3)
  outcome_success, tests_passed, kept, redo_count, escalated, escalation_reason,
  cost_usd_list, tokens_json)           -- whole trajectory
step(case_id, turn_id, agent_id, idx, model, effort, input_tokens, output_tokens,
     cache_read, cache_write_5m, cache_write_1h, stop_reason, ts)
event(case_id, kind, detail, ts)        -- test_run | test_fail | tool_error | error_sig |
                                        -- reclassified | escalation | switch | override | rollback
```

### 15.3 Overrides are labels
- A `#opus`, `#sonnet` or `#haiku` tag, or a `#manual` on a routed task, writes `gold_route` with `gold_by: user-override`.
- These corrections join the tuning set at the next policy revision.
- The override rate is a guard metric.

### 15.4 Kept detection and local priors
- **Kept detection:** the diff fingerprint and HEAD are recorded at task end and checked at the next session or by `spw check`:
  - `kept`: committed and still present after 24 h;
  - `reverted`;
  - `discarded`;
  - `unknown`.
- **Local priors:** each route × model cell has `score = prior(benchmark) × k/(n+k) + localSuccess × n/(n+k)`, with `k = 20`.
  - A local result may **raise** a route's model automatically.
  - **Lowering** it requires a new policy version that passes the go/no-go.

---

## 16. Data before rules: transcript mining and the labelled set (build step 1)
- **Scope:** `~/.claude/projects/**/*.jsonl` on this Mac only, **read-only** (user-approved).
- **Location:** everything derived stays in `~/.sp-ai-workflow/dataset/`. It is never committed and never sent anywhere.
- **Model calls:** none in 16.1–16.3 beyond what labelling needs (16.3).

### 16.1 Usage report: where today's Opus usage goes
Per project and overall:
- **reading vs editing:** steps whose tool calls are Read/Grep/Glob/LS-style vs Edit/Write/Bash-that-modifies, share of tokens;
- **cache hit rate:** `cache_read / (input + cache_read + cache_write)`;
- **turns and steps per task;**
- **context size at task start**, as a distribution. This tells how often the break-even rule would even allow a switch;
- **subagent share**, model mix, and effort if recorded;
- **retries and redo patterns.**

This report decides how much each v1 lever (scouts, fresh contexts, effort, switching) can possibly save, before any rule exists.

### 16.2 Task segmentation
- Apply the §6 boundary rules to each session.
- Store segments as `task_case` rows with `source: transcript`.
- Boundary errors found in review become labelled boundary cases.

### 16.3 Labelled set of 100–150 tasks
- **Sampling:** stratified by project, month and rough size, so no single repo dominates.
- **Claude proposes** `label`, `scope`, `risk`, `clarity`, `route`, a **success** judgment and the boundary. It is given the task's prompts and tool and outcome summary, run in this Claude Code session or a subagent, within a stated quota budget (Q7).
- **The user reviews a sample:** at least 30 tasks, plus every case where Claude marked low confidence. Agreement is reported. If agreement on route is under 85%, the guide is revised and that sample re-labelled.
- **Split:** about 70% tuning and 30% **held-out**, fixed by hash, so the held-out set never changes and is never tuned on.

### 16.4 Counterfactual evaluator
For each policy (the three baselines and each candidate):
- re-cost each task's recorded token trajectory at the chosen models' prices, plus switch rewrite costs and scout repricing;
- **estimate success** for model choices that differ from what ran, using per-route success priors:
  - from local live data once it exists;
  - before that, from benchmark priors with wide intervals;
- report cost per success with intervals.

**Caveat, stated in every report:** the offline counterfactual can't observe whether a cheaper model would have succeeded on a given task. That is why the go/no-go also needs shadow data, and optionally a small live head-to-head (§21, quota-gated).

---

## 17. Guards and rollback
- **Per enabled route, independent limits**, each judged against that route's **shadow-period baseline** with a minimum sample (n ≥ 30; judged on a rolling window):

  | Guard | Breach when |
  |---|---|
  | Cost per success | > baseline + 5% |
  | Success (pass) rate | < baseline − 3 pp (outside the CI) |
  | Escalation rate | > 25% of the route's tasks |
  | User-override rate | > 10% of the route's tasks |

  Thresholds are defaults (Q8).
- **Automatic rollback:** a breach on any guard flips that route's state to `rolled-back` in `~/.sp-ai-workflow/route-state.yaml`.
  - The route goes to always-Opus at the next task boundary, never mid-task.
  - A `rollback` event is logged with the guard values.
  - The badge shows `rolled back` once.
- **Re-enabling** needs a new policy version that passes the go/no-go.
- The guard job runs in `spw ingest` (at session start and on demand).
- **Per-segment breakdowns** (route × label × repo) are part of every guard report, so a failure in one repo or label is visible even if the route as a whole passes.

---

## 18. Model catalog
- **`catalog/models.yaml`**, curated. Per model:
  - id, provider, harnesses, tier;
  - prices (in, out, cache read, cache write), context, effort levels;
  - `free` flag, data-policy note;
  - benchmark scores `{ value, date, source_url }`;
  - `last_reviewed`.
- **Seed entries:** Claude Opus 5.5 ($4/$20), Sonnet 5.5 ($2/$10), Haiku 5.5 ($0.10/$0.50), and Fable 5.2 ($8/$40, catalogued but not routed in v1: Q4). Prices come from the claude-api reference, cached 2026-11-03.
- **`scripts/propose-catalog-updates.ts`** reads the OpenRouter models API and writes `catalog/proposals/<date>.yaml` for review; it never edits the catalog itself.

---

## 19. Executor guide: models outside Claude (recommend only)
Unchanged from r1, except that external options are evaluated per **route**, not per label.

### 19.1 Executors (planned; none in use; command flags verified when the spawning block is built)

| Executor | What it is | How the spawning block would call it | Notes |
|---|---|---|---|
| **OpenRouter** | One API across many providers and models; some free (`:free`), rate-limited | Its OpenAI-compatible chat endpoint; models from `/api/v1/models` | Provider data policies differ; prefer routing that excludes providers which train on or retain prompts. |
| **OpenCode** | Open-source terminal coding agent, multi-provider | Its non-interactive run mode in a worktree | A natural first external harness. |
| **Kilo Code** | Open-source coding agent (VS Code extension, plus CLI) | Its CLI or task API | Overlaps with OpenCode. |
| **Codex** | OpenAI's coding agent CLI | Its non-interactive exec mode | Needs an OpenAI account; not free. |

- **Candidate routes:** R3 mechanical-bulk and R5 routine-edit on non-risky paths; R2 on public repos.
- **Never:** R1, and anything on a risky path.

### 19.2 Gates (all must pass)
1. **Repo not sensitive**, by repo config or the user-level list. Never overridden.
2. **Approved once per repo** (`~/.sp-ai-workflow/approvals.yaml`), asked through `$.ui.ask`, never silently.
3. **Secret scan of the exact payload** (built-in rules plus `gitleaks` if installed). **Any hit blocks the send**, listing file and line with values masked. There is no "send anyway".

---

## 20. Repo layout (TypeScript monorepo, pnpm workspaces)

```
SP-AI-Workflow/
├─ .claude-plugin/marketplace.json      # one marketplace; one entry per block plugin
├─ policy/model-selector.policy.yaml    # versioned routing policy (§5.2)
├─ packages/
│  ├─ core/            @sp-ai-workflow/core            config + schema, repo signals, secret scan,
│  │                                                   task_case schema, spool writer, ports
│  ├─ model-selector/  @sp-ai-workflow/model-selector  labels, routes, classifier, probe, escalation
│  │                                                   controller, break-even, recommendation (pure)
│  ├─ eval/            @sp-ai-workflow/eval            transcript miner, segmenter, labelling tool,
│  │                                                   counterfactual evaluator, guards, reports
│  └─ cli/             @sp-ai-workflow/cli  (bin: spw) mine · label · eval · ingest · check · explain
├─ plugins/model-selector/               # Claude Code adapter (the mod), bundled core in hooks/vendor/
├─ catalog/models.yaml  catalog/proposals/
├─ rules/*.yaml                          # derived from the tuning split
├─ fixtures/                             # synthetic tasks and transcripts for tests (no user data)
├─ schema/sp-ai-workflow.schema.json
├─ docs/model-selector/{SPEC,ROUTING-SPIKE}.md
├─ spikes/routing/                       # throwaway; removed once step 0 is closed
└─ LICENSE (MIT, pending) · README.md
```

- The labelled dataset and outcome DB **never live in the repo** (`~/.sp-ai-workflow/`).
- Future blocks add `packages/<block>` and `plugins/<block>`; the marketplace lists each separately.

---

## 21. Test plan

| Layer | What | How |
|---|---|---|
| Mining and segmentation | Parses the transcript format versions present; boundary agreement with the reviewed sample ≥ 85% | Synthetic fixture transcripts in repo; reviewed real sample locally |
| Labelling | Claude-vs-user agreement on route ≥ 85% on the reviewed sample | `spw label review` report |
| Classifier | **Held-out** route accuracy, and *cost per success* vs the three baselines; rules vs trained classifier | `spw eval` on the fixed split |
| Probe | The re-evaluation improves held-out route accuracy and doesn't raise cost per success | Same split, probe features on and off |
| Escalation | ≤ 1 per task; triggers only from execution events; the restart payload holds no transcript | Unit tests on synthetic event streams |
| Break-even, effort branch | Known inputs → known decisions, both branches | Unit tests |
| Guards and rollback | A breach flips route state; the flip takes effect at the boundary only | Unit tests, plus a simulated guard run on fixtures |
| Gates | Sensitive repo, approval, secret block (fake fixture keys only) | Unit tests |
| Adapter | Tags; context; model and effort set every step; no mid-task change except the probe while small; route states honoured; badge on 4 surfaces; shadow routes nothing | `claude plugin test` |
| Live head-to-head (optional) | Sonnet vs Opus on fixture tasks per route | **Only with a stated quota budget and the user's approval** (Q7) |

---

## 22. Build order
0. **Close the spike gaps** (≈ 4–6 short live turns, budget stated before running):
   - the effort cache test, which decides between §11.4 Branch A and B;
   - the live badge in desktop and IDE;
   - bundled imports, YAML parsing, `$.fs` writes and `$.process` in the mod runtime;
   - the `opusplan` alias available as a baseline.
1. **Data before rules:**
   - monorepo skeleton and the `task_case` schema;
   - transcript miner, then the **usage report** (§16.1);
   - segmenter;
   - labelling tool, then the labelled set (Claude proposes, the user reviews) and the fixed tuning/held-out split.
2. **Evaluator and baselines:** the counterfactual evaluator; always-Opus, `opusplan` and always-Sonnet costed on the tuning set; the routes and the label→route map tuned on data; break-even `expectedSteps` from data.
3. **Classifier:** rules derived on tuning, Haiku fallback, probe features; then the **offline go/no-go on held-out**. Compare a trained classifier if time allows.
4. **Adapter in shadow mode:**
   - classify, probe, badge, context;
   - spool and `spw ingest`;
   - kept detection;
   - policy versioning and route states.
5. **Shadow period:** ≥ 2 weeks or n ≥ 30 per route, then the **shadow go/no-go**.
6. **Enable R2 (Haiku scouts) only**, with guards and automatic rollback. Then R3 → R5 → R4, one at a time, each after n ≥ 30 within its guards.
7. **Patterns:** planner subagent and clean-restart escalation controller, for R4.
8. **Catalog** and the update-proposal script.
9. **External recommendations and gates** (recommend only).
10. **Packaging:** marketplace, README, MIT license (confirmed by the user 2026-12-01; `LICENSE` added), private repo release (once approved).

**Jev backend (§8.6), r3 addition, independent of steps 5–10:**

**J1 done (2026-12-01).** Endpoint and shapes were verified from TypeSafe's API reference (docs.typesafe.ai/api, /primitives/choice, /models):
- `POST https://api.typesafe.ai/v1/systemone`, with `Authorization: Bearer $TYPESAFE_API_KEY`;
- `questions` is a map of names to question objects;
- a Choice answer carries `choice`, `confidence` and `probabilities`;
- pinned model `jev-1.14.0`.

What was built:
- the `rules | haiku | jev` backend (`packages/model-selector/src/backend.ts`) and a shared secret scanner (`packages/core/src/secrets.ts`);
- the mod wiring: config fields, an approvals file, the key read from the environment, and the call via `$.http.fetch`;
- 19 new unit tests and 6 new plugin tests, all on fixtures.

No network call was made. Not built yet: an in-session approval prompt (`$.ui.ask`); approval is a per-user file for now.

The J1 plan was:
- **J1.** Verify Jev's decision endpoint, request shape, key source and data-retention terms from TypeSafe's docs (reading only).
  - Then build the `jev` backend behind the gates and fallback, with recorded fixtures and no network calls.
  - Plugin tests cover: timeout → fallback, error → fallback, sensitive repo → never called, secret in payload → never called, floors applied after the answer.
- **J2.** After you have a key and approve a quota and spend budget: run Jev in **shadow** next to rules and Haiku on new tasks, and compare them in the outcome log (§8.6 point 4).
  - Neither becomes the default without that comparison.

If step 3's offline go/no-go fails, stop after step 4. Shadow, badge and the fresh-context hint ship; routing stays off.

---

## 23. Risks
- **Hidden model.** `/model` says Opus while Sonnet runs, and the model believes it is Opus. Mitigations: badge, context, shadow first.
- **Early-access mod API.** Pin the tested CLI version range; a `claude plugin test` smoke test in CI.
- **Counterfactual blind spot.** Offline replay can't see the success of an alternative model. Mitigations: shadow go/no-go, guards, rollback, optional quota-budgeted head-to-head.
- **Label noise.** Claude-proposed labels can be wrong. Mitigations: user-reviewed sample, agreement threshold, overrides as corrections.
- **Quota.** The account was at **91% of its weekly limit** during the spike. Validation is offline-first; every live run states its budget and waits for approval.

---

## 24. Open questions (r2)

**Settled by r2 (dropped):**
- effort default (now decided by the step-0 measurement, §11.4);
- shadow mode as default (always shadow first, §14);
- vague prompts (→ R4, or R1 if high-risk).

**Still open:**
1. **Licence:** MIT, as assumed?
2. **Max plan weighting:** is plan usage weighted like API prices (Opus = 2× Sonnet)? It affects break-even and cost per success. Any `/usage` observations help.
3. **`#haiku` in the main loop:** allow it on an explicit tag (`allowHaikuMain`, default off), or never?
4. **Fable 5.2:** catalogued only in v1, never as router. Ever as an R1 executor?
5. **Native advisor tool:** it reads the conversation, so it isn't a clean restart. Exclude it, or A/B it against the clean-restart subagent on cost per success?
6. **GitHub repo:** create private `srinivasprabhas/SP-AI-Workflow` through `github-projectacct` now, or at step 10?

**New:**

7. **Quota budget for live work:** how much weekly quota may steps 0 and 1 use (step-0 checks; Claude proposing labels for 100–150 tasks), and the optional live head-to-head? Run them only after the weekly reset?
8. **Guard thresholds:** are +5% cost per success, −3 pp success, 25% escalation, 10% override, and n ≥ 30 acceptable starting points?
9. **Trained classifier features:** cheap features only, or embeddings? If embeddings, a local model (no data leaves the Mac) or an API?
10. **Who labels:** the user reviews ≥ 30 tasks plus low-confidence ones. Is that the right amount? Any projects to exclude from mining (client work, sensitive repos)?
11. **Definition of success:** is "tests pass (if any) + kept 24 h + no redo" right? Should a commit be required?
12. **`/clear` hint:** is a `↻ fresh` hint in the badge for new tasks in long conversations welcome?
13. **First external harness:** OpenCode or Kilo Code?

**Added in r3 (Jev, §8.6):**

14. **Jev data terms.** Neither page states whether TypeSafe retains prompts or trains on them. Is a masked 600-character prompt excerpt acceptable for non-sensitive repos once their terms are confirmed?
15. **Jev key route.** TypeSafe directly, or through OpenRouter? This decides the env var and the endpoint.
16. **Spend for J2:** about $0.00003 per call (third-party figure). What budget is OK for a shadow comparison, for example 200 calls?

**Added in r4 (§25):**

17. **How P0 sets the main model.**
    - (a) You set `"model": "sonnet"` in this repo's `.claude/settings.json`, so `/model` shows the truth. Recommended.
    - (b) The mod rewrites each request at `turn.step` while `/model` still says Opus.
18. **Read-only success window:** is N = 3 turns right, or should it be more or fewer?
19. **Paired-eval budget:** is the proposed cap of 24 pairs, at most about $50 list-price equivalent, acceptable? When should it run (after the weekly reset)?
20. **Hand labels for the read-only judge:** who labels the ~50 calibration answers? Claude proposes and you confirm, as before, or you label them yourself?
21. **Sessions already running on Opus when P0 starts:** leave them (P0 only for new sessions), or apply at their next task boundary (paying one cache rewrite)?
22. **Enable margin:** a route is enabled only if its cost per success beats P0 by at least **10%** with the CI excluding 0. Is that right?
23. **P0's own success floor:** if P0's per-route success falls more than 10 pp below the Opus reference, does P0 go back to Opus for that route automatically, or wait for your decision?

---

## 25. r4: Baseline first: P0 (no classifier) and per-route success (approved 2026-12-01)

**Why r4.** Step 3 was a no-go: the rules classifier generalised badly (0.53 held-out) and under-routed high-risk work. Replay also can't measure how often Sonnet succeeds where Opus did (ρ). Your direction:
1. establish a **no-classifier baseline**;
2. **measure per-route success on real work**;
3. introduce routing **only where the numbers hold**.

r4 replaces the open A/B/C choice from STEP2-RESULTS with this plan. Everything that changes a model needs your explicit OK, as before.

### 25.1 Arm P0: the no-classifier baseline
| | P0 behaviour |
|---|---|
| Main model | **Sonnet** by default, for every task |
| Opus | Only via `#opus` on a task, a `riskyPaths` floor, or the advisor's clean restart after an execution failure (two failed runs of the same test, the same error twice, three tool errors in a row; §10.6) |
| Read-only subagents | **Haiku** (Explore-type and any subagent whose tools are read-only) |
| Other subagents | Inherit the main model (Sonnet) |
| Effort | Unchanged (session setting) |
| Classifier | **Runs in shadow next to P0.** The rules (plus the backend, if configured) log their would-be route and confidence on every task, but decide nothing |

**What enabling P0 would actually change** (it needs your OK, like any real routing):
1. **The default main model becomes Sonnet.** This is done either with your own setting (`"model": "sonnet"` in `.claude/settings.json`, so `/model` shows the truth; recommended) or by the mod rewriting each main request at `turn.step` (Q17).
2. **Subagents.** `agent.spawn` sets read-only subagents to Haiku; others inherit Sonnet.
3. **Opus routes.** `turn.step` raises a task to Opus for `#opus` or a risky-path floor. The advisor runs as an Opus subagent with a clean restart.

Nothing else changes: the badge still shows, and the outcome row is still written. P0 is a new config mode, `mode: p0`. `shadow` stays the default.

**A/B on the same tasks.** P0 is what runs. The classifier policy's choice is logged next to it, so every task carries both "what P0 did" and "what the selector would have done".

### 25.2 Per-route success: binary, stated per route
A task's route for analysis is its **gold or override route when known, else the classifier's logged route**. Success is binary:

| Route | Success means (all must hold) |
|---|---|
| R1 design or high-risk | Measured only for reference (it stays on Opus): change kept 24 h, if any; no friction signal |
| R2 read-only | No re-prompt on the same subject, no `#opus`/`#manual` override and no escalation within **N = 3** turns (Q18) |
| R3 mechanical bulk | The batch verify (tests or typecheck the task ran last) passes, **and** the change is kept 24 h |
| R4 multi-file or unclear | The task's last verify or test run passes, **and** the change is kept 24 h, **and** at most one escalation |
| R5 routine edit | The last verify or test run passes (or, with no tests, no friction signal), **and** the change is kept 24 h |

**Friction signals**, logged as events, each one counting as a failure indicator:
- a **retry** (the same tool error twice);
- an **`#opus` or `#manual` override** on the task, or its follow-ups;
- a **revert** (a revert commit, or the edited files restored, at kept-check time);
- an **escalation**;
- a **re-ask**: a new task within 30 minutes whose prompt shares at least 60% of its significant words with the previous task's.

A task with any friction signal is a failure, except for R1.

### 25.3 Router errors vs model errors
Every outcome row carries, next to the outcome:
- the classifier's **route, confidence and `route_by`**;
- the **probe** result;
- the **backend** used and its fallback reason.

Today `confidence` is logged as null; M1 fixes that. Analysis splits failures into:
- **router error:** the logged route disagrees with the gold or override route;
- **model error:** the route was right, but Sonnet (or Haiku) failed;
- **unknown:** no gold.

Only model errors on correctly routed tasks inform ρ. Router errors inform the classifier.

### 25.4 Sonnet vs Opus head-to-head: a small paired eval, not double-run live traffic
Double-running 5–10% of live tasks would double quota on those tasks, on your Max plan. Instead:
- **Tasks.** A capped, **paired eval** on replayable tasks with an objective check: fixture repos, or past tasks whose repo state can be checked out with a known test or verify command.
  - Proposed: **8 tasks per route for R2, R4 and R5 = 24 pairs**. R1 is excluded (it stays Opus). R3 is excluded (no data).
- **Runner.** Each task runs once on Opus and once on Sonnet. It uses the handoff block's `claude-cli` target once merged, else the eval harness's `claude -p`, in a throwaway worktree, read-only to your real repos.
- **Judge.** **Tests and verify commands, not an LLM.** An LLM judge is used only for R2 answers (no tests), and only after calibration on ~50 hand-labelled answers (Q20), with agreement reported.
- **Stats.** It reports paired success (both pass, only Opus, only Sonnet, neither) with a McNemar test and per-route ρ with a Wilson 95% interval.
  - 8 pairs per route gives **wide intervals** (about ±0.3). It is a sanity check on direction, not a decision on its own. Decisions come from 25.5.

### 25.5 Retrospective segmentation, then enabling routes where the numbers hold
1. **P0 runs** for about **1–2 weeks** (or until each of R2, R4 and R5 has n ≥ 30 tasks with a decided outcome), with the classifier in shadow.
2. **Offline**, the classifier's logged routes segment the P0 tasks. Per route the report gives:
   - Sonnet success under P0, with a Wilson interval and n;
   - the Opus reference: the paired eval, plus the historical labelled set, flagged as optimistic;
   - cost per successful task, P0 against the would-be selector policy.
   - Routes where Sonnet's success is **significantly lower** (the intervals don't overlap, or a two-proportion test at p < 0.05, n stated) are the candidates for Opus.
3. **Routing is enabled per route only where the maths holds:**
   - the selector policy's cost per success beats P0 by the **enable margin (10%, Q22)**, with the interval excluding 0;
   - then the existing staged rollout, guards and automatic rollback (§14, §17) apply, with **P0 as the comparison baseline** in place of always-Opus.
4. **Expected power, stated plainly.** With about 30 tasks per route, a drop from 0.9 to 0.75 is detectable; one from 0.9 to 0.85 is not. Small differences need months of data or stay undecided. In that case P0 stays: it is the simpler policy.

### 25.6 Expected quota cost of each live piece
List-price equivalents, from this repo's own measurements:
- step 0's 5 short turns were $0.37;
- the median historical task is $1.74 on Opus;
- tasks in a fresh fixture repo are smaller, without the 68k–137k desktop prefix.

On Max these draw on the weekly limit and are not billed.

| Piece | Extra model usage | Estimate |
|---|---|---|
| Classifier in shadow, `rules` backend | none | $0 |
| Classifier in shadow, `haiku` backend | about 100 tokens per *unclear* prompt | under $0.01 per day of normal use |
| **P0 itself** | none extra; it *replaces* Opus with Sonnet or Haiku | **saves** roughly 30–50% on the tasks it covers, by STEP2's ρ-adjusted estimates; to be measured |
| Advisor escalations under P0 | one Opus clean restart per failing task | part of P0's measured cost per success |
| **Paired eval** (24 pairs, R2/R4/R5) | each task once on Opus and once on Sonnet | about **$1–2 per pair**, so **$25–50**, capped at **$50**, with a hard stop at the cap (Q19) |
| R2 judge calibration (~50 answers) plus judging the eval's R2 answers | Sonnet judge, about 3k tokens each | under $1 |
| Retrospective segmentation | offline, on logs | $0 |
| Jev J2 (r3), if run | about $0.00003 per call (third-party figure) | separate budget (Q16) |

### 25.7 Build steps (r4): **M1–M6**
- **M1, logging for measurement (no quota):**
  - record classifier confidence, route and backend next to the outcome (fixing today's null `confidence`);
  - friction-signal events (retry, override, re-ask);
  - the per-route success evaluator over the spool, with Wilson intervals;
  - kept and revert detection (§15.4) via `git` at the next session start.
- **M2, P0 mode in the mod (no quota; off by default):**
  - `mode: p0`: `agent.spawn` read-only subagents → Haiku; main → Sonnet (Q17 decides the mechanism); `#opus` and risky-path floors raise to Opus; the advisor's clean restart (§10.6).
  - Plugin tests prove nothing changes in `shadow`.
- **M3, enable P0 here (needs your OK).** `mode: p0` in this repo's `.sp-ai-workflow.yaml` (plus your `/model` setting if Q17a). The guard on P0's own success applies (Q23).
- **M4, paired-eval harness (no quota to build):**
  - fixture tasks with verify commands, and the McNemar and Wilson report.
  - **Running it needs your approval of the budget** (Q19), and ideally the handoff block merged into `main`.
- **M5, retrospective segmentation report (no quota),** after 1–2 weeks of P0 logs (25.5).
- **M6, per-route enable decision (needs your OK per route).** Only routes passing 25.5 step 3, through §14 and §17 with P0 as the baseline.

M1, M2 and M4 can be built now. M3 and M6 wait for you. M5 waits for data.

**Build status (2026-12-01):**
- **M1 built:**
  - rows log classifier route, confidence and backend, friction and escalation events, edited files, last test result and HEAD;
  - `spool-report` and `kept-check` in `packages/eval`.
- **M2 built:** `mode: p0` in the mod, off unless the repo config says so; `shadow` is unchanged.
- **M4 built:**
  - the `paired-eval` harness, with 3 sample fixtures (R5, R4, R2) that fail as given and pass with their reference fix;
  - a dry run by default; a live run needs `--run --budget-usd`.
  - The full run needs 8 tasks per route authored first.
- **None of this has run live.** M3 (enabling P0) and the M4 run wait for your OK.

---

## Appendix A. Borrowed from Harnest (implementation techniques)

- **Source:** Harnest, `/Users/prabhas/Desktop/Prabhas/Harnest/harnest`, local HEAD `c08dc5e`. MIT licence, © 2026 Harsha Nanda. Read only; never edited from here.
- **Attribution:** any file that copies or adapts Harnest code keeps its copyright notice in a header comment, and the README credits Harnest.
- **No decision changes:** none of these change an approved decision; they are techniques applied at the build step shown.

| # | Technique | Harnest source | Where it applies here | Build step |
|---|---|---|---|---|
| 1 | Hard filters with reason codes, then scoring, plus a full **explanation object**: selected, score breakdown, rejected[] with reasons, ranked routes. Tests assert on the explanation. **Not** its additive magic bonuses: use lexicographic order or normalised scores. | `src/routing-policy.mjs` 428–486, 545–578, 736–761; `test/routing-pressure.test.mjs` 24–51, `test/routing-tiers.test.mjs` | Route → model decision; feeds the badge, the log `decision_json` and `spw explain` | 2–3 (decision core), 4 (badge and log) |
| 2 | Vocabulary that keeps classification apart from model choice (tiers and difficulties never name a model). **Derived effort** = the higher of tier and difficulty, capped at `high`; `xhigh`/`max` only when asked. **Source order:** explicit > policy > derived. | `src/routing-policy.mjs` 11–34, 42–56, 610–639 | Route table effort column (§11.4 Branch A); tags > policy > derived | 2–3, 7 |
| 3 | Curated catalog shape: regex family rows, first match wins, a dated evidence comment per row, a neutral default for unknown models. Structure only, not the numbers. | `src/routing-presets.mjs` 29–91 | `catalog/models.yaml` (§18) | 8 |
| 4 | **Latest-in-family resolver** (pure, about 70 lines): never downgrades, keeps free-only, requires the effort capability, refuses when ambiguous. Adapted with attribution. | `src/model-selection.mjs` 12–74; `test/model-selection.test.mjs` | Catalog aliases follow new releases without a hand-kept "latest" table | 8 |
| 5 | **Usage normalisation:** `null` = not reported (never 0); inclusive vs exclusive cache semantics recorded per provider; totals carry a `partial` flag and counts of reported and unreported attempts. Nearly verbatim is fine, with attribution. | `src/usage.mjs` 56–242 | `Usage` in `task_case.steps` and outcome rows (§15.2). Today's `Usage` uses 0; revise before the evaluator. | 2 (schema revision), 4 (live log) |
| 6 | External and free-model gates evaluated **per request, never stored**. Handle both `-free` and OpenRouter's `:free` suffix (Harnest's `/-free$/` misses the latter). | `src/routing-policy.mjs` 35–41, 457–479 | §19.2 gates | 9 |
| 7 | **Safe settings writes:** sha256 revision check, lock dir, atomic temp+rename, validate before publishing, keep the last valid policy on a bad edit, and a no-inference `preview` dry-run. | `src/routing-settings.mjs` 30–33, 126–199, 203–282; `scripts/policy-store.mjs` 11–45; `src/routing.mjs` 137–167 | `.sp-ai-workflow.yaml`, the policy file and version, `route-state.yaml` (automatic rollback), `approvals.yaml` | 4, 6, 9 |
| 8 | **Fail-closed config validation:** unknown fields are rejected. | `src/routing-policy.mjs` 290–293; `src/routing-preferences.mjs` 176–177 | Config and policy loaders | 2 (policy file), 4 (repo config) |
| 9 | **Precedence stated simply:** user file → project file → request, later wins, merge semantics documented. **Not** its 6 scopes or the in-process resolver. | `skills/handoff/references/routing-precedence.md` | §5 config layering (user → repo → `.local` → tags) | 4 |

**Deliberately not borrowed:**
- the keyword-substring classifier;
- the JSON-length ÷ 4 token estimate;
- static ratings with no outcome learning;
- sideways failover (ours is a single escalation, §10.6);
- dollar budgets on subscriptions;
- its rating numbers;
- the legacy `model-families.mjs` and `model-freshness.mjs`;
- plan-quota detection (no signal for it).

The work-handoff pieces (catalog probes, harness flag mappings, the Codex quota probe, the write-guard hook, receipts) belong to the handoff and orchestration blocks, planned in a separate session. They are not built here.
