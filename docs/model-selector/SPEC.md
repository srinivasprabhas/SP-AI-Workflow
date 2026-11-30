# SP-AI-Workflow · Block 1: Model Selector — Spec (draft for review)

**Status:** DRAFT. Waiting for the user's approval; no production code until approved.
**Date:** 2026-11-30 · **Author:** Claude (Opus 5.5) for Prabhas
**Builds on:** [`ROUTING-SPIKE.md`](ROUTING-SPIKE.md). Every capability this spec relies on is marked there as VERIFIED, or listed under §20 Open questions.

---

## 0. The short version

- **What it does.** For each **task** (not each prompt), the selector classifies the work on four axes: type × scope × risk × clarity.
  - It uses rules first, and a Haiku call only when the rules can't decide.
  - It picks a **pattern**, a **main-loop model**, **subagent models**, an **advisor** and, optionally, an **effort**.
  - It applies them inside Claude Code through a mod, and shows a one-line badge.
- **Mechanics** (all verified in the spike):
  - `prompt.submit` classifies and adds context.
  - `turn.step` sets the model and effort on **every request** of the task. A rewrite lasts one request, so the selector re-applies it each step.
  - `agent.spawn` sets subagent models.
  - The badge shows the result, because Claude Code's own model indicator does **not** change.
- **Economics drive the design** (claude-api reference, cached 2026-11-03):
  - Opus 5.5 costs $4/$20 per million tokens, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50.
  - Opus is only **2×** Sonnet, and a mid-conversation switch rewrites the whole context into the new model's cache. So the cheapest wins are:
    1. Haiku subagents for reading.
    2. Fresh, small contexts for new tasks.
    3. Stepping down only when the task is long enough to repay the cache rewrite (§10.3 break-even rule).
  - Switching Opus→Sonnet also loses Opus's earlier thinking (Sonnet can't read it). That is one more reason to delegate rather than switch.
- **Rollout.** Ship in **shadow mode** first: classify, show "would route → Sonnet", and log, without changing anything. Turn routing on only once the outcome log and the baseline show it is safe.

---

## 1. Goal and non-goals

**Goal:** fewer tokens and less plan usage for the same results, by matching the model, pattern and effort to each coding task, inside the harness the user already uses (Claude Code: desktop Code tab, VS Code, JetBrains, terminal).

**Non-goals (other blocks):**
- Running work on non-Claude models. That is the future **sub-agent spawning** block; the selector only *recommends* external executors (§14).
- Multi-step orchestration beyond injecting pattern guidance. That is the **orchestration** block.
- Non-coding work.
- Tying to any one project.

---

## 2. What the spike settled

| Capability | Status | Design consequence |
|---|---|---|
| Read the prompt and add context at `prompt.submit` | VERIFIED | The classifier lives here; the label and reason go to the model as context. |
| Reroute a request at `turn.step` | VERIFIED; lasts **one request**; invisible to `/model` and `$.session.model()` | Re-apply on every step of the task. The badge is the source of truth. Context tells the model which model it is, since Sonnet called itself Opus. |
| Reroute subagent requests at `turn.step` (`e.agentId`) | VERIFIED | Can override any subagent, including built-ins whose type we don't control. |
| Set a subagent's model at `agent.spawn` | VERIFIED | The primary way to set subagent models. |
| Haiku via `$.model.complete` / `$.model.classify` | VERIFIED; counts in session cost; counting against the Max limit presumed, not proven | Fallback classifier only, about 100 tokens a call. |
| Set effort per request at `turn.step` | VERIFIED (low: 0 thinking tokens, max: 179) | Effort *can* be automated (§9.3). A mid-conversation change may cost cache, so only change it at boundaries. |
| Badge (`AbovePrompt`) and status line | VERIFIED in the test kit, all 4 surfaces; live render pending | Badge per task; live check is in build step 0. |
| Cost of a switch | VERIFIED: about the whole conversation rewritten to the new model's cache; switching back within the TTL is cheap | Break-even rule (§10.3). |
| Thinking dropped on a switch | Documented for Opus→Sonnet, not observed | Prefer delegation to subagents over main-loop switches. |
| Server-side advisor tool in this build (`[AdvisorTool] … claude-opus-5-5`) | Observed in the debug log | The worker + advisor pattern may use it natively (open question Q6). |

---

## 3. Architecture

```
            ┌──────────────── harness-neutral core (TypeScript, pure) ────────────────┐
 prompt ──► │ tags → boundary detector → signals → rules classifier → (Haiku fallback) │
 + repo     │        → decision table + floors + break-even + local outcomes           │
 signals    │        → Recommendation (§11)                                            │
            └──────────────────────────────────┬──────────────────────────────────────┘
                                               │ ports (read file, git stat, small-model classify, log)
            ┌──────────────────────────────────▼──────────────────────────────────────┐
            │ Claude Code adapter (plugin mod)                                         │
            │  prompt.submit  → run core, store task label in $.state, add context     │
            │  turn.step      → model + effort for main / subagent, every step         │
            │  agent.spawn    → subagent model by type and pattern                     │
            │  tool.call      → watch test runs and repeated errors (advisor trigger)  │
            │  turn.complete  → outcome events                                         │
            │  ui.render AbovePrompt + $.ui.status → badge                             │
            └──────────────────────────────────────────────────────────────────────────┘
            Later adapters: OpenCode, Kilo Code, Codex, through the same core.
```

The core has **no I/O of its own**; everything goes through ports, so the same rules run in Claude Code, in the baseline script, in unit tests, and later in other harnesses.

---

## 4. Triggers, tags and config

### 4.1 Config file: `.sp-ai-workflow.yaml` at the repo root

- **Why this name and format:**
  - **One file for every block** (`modelSelector:`, later `spawning:`, `planning:` …), so a repo opts into SP-AI-Workflow in one place.
  - **Harness-neutral:** not under `.claude/`, because OpenCode, Kilo and Codex adapters will read it too.
  - **YAML:** it needs comments (rules people tune and explain), and it matches the model catalog (§15). A published JSON Schema gives editors validation and completion: `# yaml-language-server: $schema=…`.
  - **Dotfile at the root**, like `.editorconfig` or `.prettierrc`: found by walking up from the cwd, committed so a team shares it.
- **Personal overrides:** `.sp-ai-workflow.local.yaml`, gitignored.
- **User level:** `~/.sp-ai-workflow/config.yaml` holds defaults, the list of sensitive repos, external-model approvals and the outcome DB location. Secrets are never stored here; API keys are named by environment variable only.
- **Risk:** the mod runtime has no Node, so the YAML parser must be a bundled pure-JS one. This is checked in build step 0. Fallback: the same schema as `.sp-ai-workflow.json`.

```yaml
# .sp-ai-workflow.yaml
modelSelector:
  mode: auto            # auto | shadow | off   (shadow = classify, badge, log; never route)
  effort: fixed         # fixed | auto          (fixed = leave the session's effort alone)
  floors:
    main: sonnet        # the main loop never goes below this
    unsure: opus        # used when off, unsure, or confidence is under the threshold
  riskyPaths:           # per-project minimum model for the main loop and the advisor
    - { glob: "db/migrations/**", minModel: opus, risk: high }
    - { glob: "src/auth/**",      minModel: opus, risk: high }
    - { glob: "infra/**",         minModel: sonnet, risk: high, advisor: required }
  sensitive: false      # true = never send anything to an external model
  external:             # recommendations only; running them is the spawning block's job
    allowed: false      # also needs a one-time per-repo approval (§14.2)
  classifier:
    confidence: 0.7     # below this → Haiku fallback; still below → floors.unsure
```

### 4.2 Per-prompt tags

Tags match as whole tokens, case-insensitive, anywhere in the prompt. They are stripped before the model sees the prompt (verified: the text rewrite works).

| Tag | Effect | Scope |
|---|---|---|
| `#auto` | Selector on for this prompt's task, even if the config says `off` or there is no config | Current task |
| `#manual` | Selector off: no routing, badge `manual` | Current task |
| `#opus` / `#sonnet` / `#haiku` | Force the **main-loop** model; counts as a task boundary (the user chose it) | Current task |
| `#new` (proposed) | Force a task boundary | Next task |

- `#haiku` and the floor: by default the main loop doesn't go below Sonnet. `#haiku` then puts the task's **subagents** on Haiku, keeps the main loop on Sonnet, and the badge says so. A config flag `allowHaikuMain: true` lets `#haiku` force the main loop too (Q3).
- With no config file and no tag, the selector is **off**. Installing the plugin alone changes nothing.

---

## 5. Task-level labels and boundaries

- **A label belongs to a task, not a prompt.** Follow-ups inherit it: "yes, go ahead", "do it", "fix that too", "now run the tests", answers to the model's questions.
- **The model and effort never change mid-task.** Escalation inside a task goes to the **advisor**, a subagent or the native advisor tool, never to a switch of the main loop.

A new task starts when any of these holds (checked in order):

1. A tag that forces a boundary: `#new`, or a `#model` tag.
2. A session start, `/clear`, or a compaction boundary.
3. The previous turn ended with an answer and no open plan or question, **and** the new prompt doesn't read as a follow-up:
   - *Follow-up* rules: short affirmations; prompts under ~12 words with a pronoun or "also/too/again"; replies to a question the model asked; references to files already in the task.
   - *New-task* rules: an imperative with a new subject or new file paths; a different task type from the rules classifier with confidence ≥ 0.8.
4. Still ambiguous: `$.model.classify(prompt + last answer summary, ["continue", "new task"], { model: "haiku" })`. If that is still undecided, treat it as **continue** (the safe choice: no switch).

- **Stepping down at a boundary is automatic** (Opus → Sonnet), subject to the break-even rule (§10.3).
- **Stepping up at a boundary is automatic** when the new task's rules call for it.
- Either way, the badge shows `↓`/`↑` with the reason.

---

## 6. Classification: four axes

### 6.1 Axes

| Axis | Values | Main signals |
|---|---|---|
| **Type** | §7 list (23 types + migration subtypes) | Prompt keywords and verbs; stack traces; file kinds named; slash command used |
| **Scope** | `XS` 1 file, <20 lines · `S` 1–3 files · `M` 4–15 files · `L` >15 files or cross-package · `?` | Paths named in the prompt; current `git diff --stat`; matched file count for symbols named; "all/every/across" wording |
| **Risk** | `low` · `med` · `high` | Risky paths (config + defaults: migrations, auth, payments, infra, CI, Dockerfiles, Terraform, `.env*`); prod/incident words; destructive ops (drop, delete, force-push, rotate); **no tests found → +1 level** |
| **Clarity** | `clear` · `partial` · `vague` | Concrete acceptance (expected output, failing test, repro steps), files named, short design-y asks ("how should we…") |

### 6.2 Repo signals (cheap, local, cached per session)

- `git status` / `git diff --stat`: changed files and lines.
- Languages from the extensions of named or changed files, plus manifest files (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml` …).
- Whether tests exist: test dirs and globs (`**/*.test.*`, `tests/`, `spec/`, `__tests__`), test config (`jest`, `vitest`, `pytest.ini`, `go test` packages), and a test script in a manifest.
- CI present (`.github/workflows`, `.gitlab-ci.yml` …); risky-path matches.

### 6.3 Rules first, Haiku second

1. **Rules** score every type from keyword and signal features, each rule a line of data in `rules/*.yaml`, and produce `{ type, scope, risk, clarity, confidence }`.
2. If confidence is below the threshold (default 0.7), or the top two types are within 0.1 of each other: **`$.model.classify`** with Haiku, given the shortlisted labels only (2–5) and the prompt. About 100 input tokens; time limit 8 s.
3. If Haiku can't decide, or times out: use **`floors.unsure` (Opus)**, label `unsure`, and log it so the rules can be improved.

Scope, risk and clarity come from rules only; Haiku decides only the type. That keeps the cheap call small and its answer checkable.

---

## 7. Task types

`id` is what config, logs and rules use.

| id | Task type | Example prompts |
|---|---|---|
| `typo-rename` | Typo or rename | "rename `getUser` to `fetchUser`", "fix the typo in README" |
| `bug-known` | Bug fix, cause known | "off-by-one in `paginate()` line 42" |
| `bug-unknown` | Bug fix, cause unknown | "login sometimes 500s", a pasted stack trace |
| `test-unit` / `test-integration` / `test-e2e` | Writing tests | "add unit tests for `parseDate`" |
| `feature-small` | Small feature (≤ S scope) | "add a `--json` flag" |
| `feature-large` | Large feature (≥ M scope) | "add OAuth login" |
| `refactor` | Refactor | "extract the payment logic into a service" |
| `migration-schema` | Migration: database schema | "add a non-null column with a backfill" |
| `migration-data` | Migration: data | "move user prefs from JSON blobs to a table" |
| `migration-framework` | Migration: framework | "Express → Fastify", "React class → hooks" |
| `migration-language` | Migration: language | "convert to TypeScript", "Py2 → 3" |
| `migration-dependency` | Migration: dependency upgrade | "bump Next 14 → 15" |
| `migration-api` | Migration: API version | "Stripe API 2023 → 2025", internal v1→v2 |
| `architecture` | Architecture or design | "how should we split this monolith?" |
| `review-code` | Code review | "review this PR" |
| `review-security` | Security review | "audit auth for vulnerabilities" |
| `incident` | Production incident, error tracking | "prod is down", Sentry issue links |
| `performance` | Performance | "this endpoint takes 4 s" |
| `docs` | Documentation | "document the CLI flags" |
| `explore` | Codebase questions, exploration | "where is X handled?", "explain this module" |
| `ci-cd` | CI/CD | "fix the failing workflow" |
| `build-deploy` | Build and deployment | "the Docker build fails", "deploy to staging" |
| `deps` | Dependency management | "remove unused deps", "audit vulnerabilities" |
| `data-db` | Data and database operations | "write a query for…", "clean duplicates" |
| `scaffold` | Environment and project scaffolding | "set up a new Vite app", "devcontainer" |
| `observability` | Observability and logging | "add structured logging", "add metrics" |
| `release-git` | Release and git operations | "write the changelog", "rebase onto main" |
| `prompt-agent` | Prompt and AI-agent engineering | "improve this system prompt", "design a subagent" |

---

## 8. Benchmark presets (chosen automatically per type)

**Direct** = the benchmark measures substantially this kind of task. **Proxy** = correlated capability only.
Scores live in the catalog (§15) with source and date; this spec holds no numbers on purpose. Public benchmarks only **seed** the choice: local outcomes outweigh them as data accumulates (§12.3).

| Task types | Primary preset | Evidence | Secondary | Notes |
|---|---|---|---|---|
| `bug-known`, `typo-rename` (single-file), small local patches | **SWE-bench Verified** | Direct | Aider Polyglot | Skews to Python repos; weaker evidence for other languages |
| `bug-unknown`, `feature-small`, `feature-large`, `refactor` (M/L), `migration-framework`, `migration-api` | **SWE-bench Pro** | Direct | Artificial Analysis (agentic) | Longer-horizon, multi-file, harder to contaminate |
| `ci-cd`, `build-deploy`, `scaffold`, `deps`, `migration-dependency`, `observability`, `release-git`, `incident` (ops side) | **Terminal-Bench** | Direct | Artificial Analysis | Shell, build and environment competence |
| `typo-rename` (multi-file), `migration-language`, mechanical `refactor`, `docs` edits in code | **Aider Polyglot** | Direct for edit-format adherence and multiple languages; proxy for large codebases | SWE-bench Verified | Measures *following edit instructions precisely* across 6 languages |
| `performance`, algorithmic `feature-small`, new functions, `test-unit` | **LiveCodeBench** | Proxy (contest-style), direct for self-repair | SWE-bench Verified | Freshness-filtered |
| `explore`, `architecture`, `review-code`, `review-security`, `prompt-agent`, `docs`, `data-db`, `migration-schema`, `migration-data`, `test-integration`, `test-e2e` | **Artificial Analysis** (intelligence, coding and agentic indices) | Proxy | SWE-bench Pro | No public benchmark fits these well. **Local outcomes are the primary evidence** once there is any. |

---

## 9. Patterns

### 9.0 Solo
One model does the task in the main loop. Used for small, clear, low-risk work.

### 9.1 Strong planner + cheap executor
**For:** predictable implementation (clear small features, scoped refactors, migrations with a known recipe).
- An **Opus planner subagent** reads the relevant code and writes the plan **and the failing tests first**. It returns the plan and the test file paths.
- The **Sonnet main loop** implements until the tests pass.
- A subagent, not a main-loop switch, because the task never changes model mid-way and Opus's planning context doesn't pollute the main cache.
- *Claude Code wiring:* the selector adds context telling the main loop to dispatch a Plan subagent first. `agent.spawn` sets that subagent to Opus at high effort.

### 9.2 Cheap worker + strong advisor
**For:** unknown bugs, performance, flaky CI.
- The **Sonnet main loop** works; an **Opus advisor** is consulted:
  - after **two failed test runs**, or
  - when the **same error repeats** (same normalised error signature twice), or
  - before any **irreversible action** at high risk.
- *Claude Code wiring:* the `tool.call` hook watches Bash calls that run tests (matched by the project's test command and framework output) and their exit codes. At the trigger it adds a reminder (`$.session.append`): "Two test runs failed: consult the advisor before the next attempt." The advisor is an Opus subagent of a type the plugin registers (`advisor`, read-only tools), or the native server-side advisor tool if available (Q6).

### 9.3 Cheap read-only fan-out (map-reduce)
**For:** exploration, review, migration inventories, "find every X".
- **Haiku read-only subagents** (Explore-type, or a plugin `scout` type with Read/Grep/Glob only), each on a slice.
- The **Sonnet main loop** reduces the results.
- *Wiring:* `agent.spawn` maps read-only agent types → Haiku; the context suggests the fan-out with slice boundaries.

### 9.4 Hybrid
**For:** large features, large refactors, framework and language migrations, incidents.
1. Fan out (Haiku scouts) to gather context.
2. **Opus planner** subagent writes the plan and failing tests.
3. **Sonnet main loop** executes.
4. **Opus advisor** acts as circuit breaker (9.2 triggers) and does a **final diff review** before the task is declared done.

### 9.5 Effort
- **Default (the user's decision): `effort: fixed`.** The selector leaves the session's effort setting (high) alone.
- **`effort: auto` (offered, because the spike proved it works).** The rules table's effort column is applied per request through `turn.step`, at task boundaries only, never below `medium` on the main loop.
- Recommendation: try `auto` in shadow first, then enable it once Q1 (the cache cost of effort changes) is measured.
- Anthropic's own advice applies: try **the same strong model at lower effort** before a cheaper model, because it keeps one cache namespace. That is why the break-even rule (§10.3) prefers "keep the model, lower the effort" for short tasks in long contexts.

---

## 10. Rules table

### 10.1 Base rows
Executor = main-loop model. Scouts = read-only fan-out subagents. Effort applies only when `effort: auto`.

| Type | Default pattern | Main loop | Subagents | Advisor (trigger) | Step up when | Auto effort |
|---|---|---|---|---|---|---|
| `typo-rename` | Solo | Sonnet | Haiku scouts for >10-file renames | — | Tests fail twice → advisor | low |
| `bug-known` | Solo → Worker+Advisor | Sonnet | — | Opus (2 fails / repeat error) | Advisor says "cause wrong" → relabel `bug-unknown` | medium |
| `bug-unknown` | Worker+Advisor (≤M, risk ≤ med); Hybrid (L or risk high) | Sonnet | Haiku scouts (logs, call sites) | Opus | Risk high + clarity vague → Opus main at the next boundary | high |
| `test-unit` | Solo | Sonnet | — | — | — | medium |
| `test-integration` | Solo | Sonnet | Haiku scouts (fixtures, setup) | Opus on 2 fails | — | medium |
| `test-e2e` | Worker+Advisor | Sonnet | Haiku scouts | Opus on flakiness or repeat error | — | high |
| `feature-small` | Planner+Executor (clear); Solo (XS) | Sonnet | Opus planner | — | Clarity vague → Opus main | medium |
| `feature-large` | Hybrid | Sonnet | Haiku scouts, Opus planner | Opus + final review | Clarity vague → Opus main for the design task first | high |
| `refactor` | Solo (≤S); Planner+Executor (M); Hybrid (L) | Sonnet | Opus planner pins behaviour with tests first | Opus final review (M/L) | — | medium |
| `migration-schema` | Planner+Executor | Sonnet (floor Opus if a risky path) | Opus planner (reversible plan, dry run) | Opus, **required**, final review | Always risk high | high |
| `migration-data` | Planner+Executor | **Opus** (irreversible by default) | Opus planner, Haiku scouts for data shape | Opus final review | — | high |
| `migration-framework` | Hybrid | Sonnet | Haiku scouts (inventory), Opus planner | Opus | — | high |
| `migration-language` | Hybrid | Sonnet | Haiku scouts; batch workers Sonnet | Opus final review | — | medium |
| `migration-dependency` | Worker+Advisor | Sonnet | Haiku scouts read changelogs and usages | Opus on 2 fails | Major version + no tests → Planner+Executor | medium |
| `migration-api` | Planner+Executor (few call sites); Hybrid (many) | Sonnet | Haiku scouts, Opus planner | Opus | — | medium |
| `architecture` | Solo + fan-out | **Opus** | Haiku scouts for context | — | (Fable 5.2 for the hardest calls: Q4) | high |
| `review-code` | Fan-out + reduce | Sonnet | Haiku scouts per file or area | Opus when risk high | Risk high → Opus main | medium |
| `review-security` | Fan-out + reduce | **Opus** | Sonnet scouts (judgment needed), never external | — | — | high |
| `incident` | Hybrid | **Opus** (unsure + high risk) | Haiku scouts (logs, recent deploys) | — | — | high |
| `performance` | Worker+Advisor | Sonnet | Haiku scouts (hot paths) | Opus on 2 failed measurements | — | high |
| `docs` | Solo | Sonnet | Haiku scouts for large doc sets | — | — | low |
| `explore` | Fan-out + reduce | Sonnet | Haiku scouts | — | Question is design-level → relabel `architecture` | low |
| `ci-cd` | Worker+Advisor | Sonnet | Haiku scouts (logs) | Opus on 2 fails | — | medium |
| `build-deploy` | Worker+Advisor | Sonnet | Haiku scouts | Opus, **required before** prod or irreversible steps | — | medium |
| `deps` | Solo | Sonnet | Haiku scouts (usage audit) | — | — | low |
| `data-db` | Solo (read); Worker+Advisor (write) | Sonnet (read) / **Opus** (destructive write) | Haiku scouts (schema) | Opus for writes | — | medium |
| `scaffold` | Solo | Sonnet | — | — | — | low |
| `observability` | Solo | Sonnet | Haiku scouts | — | — | medium |
| `release-git` | Solo | Sonnet | Haiku (changelog draft) | Opus before force-push or history rewrite | — | low |
| `prompt-agent` | Solo (edit) / Planner+Executor (new agent) | Sonnet (edit) / **Opus** (design) | — | Opus review | — | high |

### 10.2 Modifiers (applied in this order; the first that sets a value wins, except floors, which only raise)
1. **Tags** (`#manual`, `#opus` …).
2. **Unsure** (confidence below threshold after Haiku) → main = `floors.unsure` (Opus).
3. **Risk high** → the advisor is required; final diff review by Opus; risk high + clarity vague → main = Opus.
4. **Clarity vague** (and not exploration) → main = Opus, *or* add a clarifying question first (Q8).
5. **No tests and scope ≥ S** → risk +1 (done in §6), and the planner is told to write tests first.
6. **Risky-path floors** → main and advisor ≥ `minModel` for any task touching a matching path. This is applied again whenever a later step edits a matching file: it raises the **advisor** requirement mid-task, never the main model.
7. **Local outcomes** (§12.3) → may raise a row's main model; may suggest (never apply) a lower one until the user accepts.
8. **Main floor** → never below `floors.main` (Sonnet) unless `allowHaikuMain`.

### 10.3 Break-even rule for main-loop switches
A switch rewrites the conversation into the new model's cache once. Measured in the spike: about 22k tokens of a 45k context; prices from the API reference.

```
switchCost   ≈ convTokens × cacheWritePrice(new)          # conversation beyond the shared system prefix
stepSaving   ≈ convTokens × (cacheReadPrice(old) − cacheReadPrice(new))
             + avgOutTokens × (outPrice(old) − outPrice(new))
expectedSteps by scope: XS 3 · S 8 · M 20 · L 50        # tuned by the outcome log
switch only if  stepSaving × expectedSteps > 1.5 × switchCost
```

- **Worked example:** 50k-token conversation, Opus→Sonnet with a 1h-TTL write.
  - switchCost ≈ 50k × $4/M = $0.20.
  - stepSaving ≈ 50k × $0.10/M + 500 × $10/M ≈ $0.01.
  - Break-even ≈ 20 steps; with the 1.5 margin, ≈ 30 steps.
  - So **a small task in a long conversation stays on the current model.** The selector then:
    1. lowers effort, if `effort: auto`;
    2. pushes reading into Haiku subagents;
    3. offers "start this task fresh?", meaning `/clear` or a new session (`↻ fresh` in the badge, never automatic).
- **Short conversations** (under ~10k tokens beyond the system prefix) switch freely: the rewrite is cents.
- Prices on a **Max plan** are a proxy for plan usage; the real weighting is not published (Q2).

---

## 11. Recommendation format
One structure, produced by the core, rendered three ways: the badge, context for the model, and a JSON log row.

```yaml
task: { id: t_8f2c, label: bug-unknown, scope: M, risk: med, clarity: partial,
        confidence: 0.82, classifiedBy: rules }        # rules | haiku | tag | default
pattern: worker-advisor
executor: { harness: claude-code, model: sonnet, effort: high }   # effort omitted when fixed
subagents: { scouts: haiku, planner: null }
advisor:   { model: opus, trigger: "2 failed test runs or repeated error" }
free:      { option: null, blocked: "external.allowed is false" }  # or { harness: opencode, model: <catalog id>, why }
stepUp:    "after advisor consult if root cause still unknown → Opus main at next boundary"
switch:    { from: opus, to: sonnet, breakEven: "ok: est. 20 steps × $0.012 > 1.5 × $0.09" }
basis:     { preset: swe-bench-pro, evidence: direct, local: "sonnet bug-unknown: 14/17 kept (n=17)" }
why:       "stack trace + no file named + 6 files in diff → bug-unknown/M"
```

**Badge** (one line, `AbovePrompt`; also `$.ui.status`):
`→ Sonnet · bug (cause unknown) · M/med · advisor Opus after 2 fails · ↓ from Opus (break-even ok)`
- Shadow mode prefixes `would route`.
- Manual mode shows `manual`.
- Unsure shows `→ Opus · unsure (0.55)`.

**Context to the model** (short, every task start): the model it runs on, the pattern's next step, the advisor trigger, and "the user sees this in a badge".

---

## 12. Outcome log

### 12.1 Storage
- **SQLite** at `~/.sp-ai-workflow/outcomes.db`: per user, never in the repo.
- The mod can't load SQLite itself (no Node). It appends **JSONL** to `~/.sp-ai-workflow/spool/<date>.jsonl` via `$.fs`, and the core CLI (`spw outcomes ingest`, using Node's built-in `node:sqlite`) loads it.
- Ingest runs on demand and at `session.start` through `$.process`, if permitted. Whether `$.fs` may write there is checked in build step 0.

### 12.2 Schema (v1)
```sql
tasks(id PK, session_id, repo_id, started_at, ended_at, label, scope, risk, clarity,
      confidence, classified_by, pattern, main_model, advisor_model, effort, mode,
      override_tag, recommendation_json)
steps(task_id, turn_id, agent_id, idx, model, effort, input_tokens, output_tokens,
      cache_read, cache_write_5m, cache_write_1h, stop_reason, ts)          -- from turn.step results
events(task_id, kind, detail, ts)  -- test_run | test_fail | test_pass | retry | advisor_call |
                                   -- escalation | switch | user_override | reclassified
outcomes(task_id PK, tests_passed, retries, kept, kept_checked_at, files_changed,
         lines_added, lines_removed, commit_sha, user_rating)
```
`repo_id` is a hash of the repo root path and remote URL. No prompt text is stored by default; a `logPrompts: true` opt-in stores the first 200 characters.

### 12.3 "Kept", and why local results win
- **Kept detection:** at task end, record the diff fingerprint (files and hunk hashes) and HEAD. At the next session start, or on `spw outcomes check`, classify it:
  - `kept`: committed and still present after 24 h.
  - `reverted`: reverted commit, or files restored.
  - `discarded`: uncommitted and gone.
  - `unknown`.
- **Weighting:** each model × type cell has `score = prior(benchmark) × k/(n+k) + localKeptRate × n/(n+k)` with `k = 20`. After ~20 tasks of a type, local evidence dominates.
- The badge's `basis.local` shows it. A local score may **raise** a model automatically; **lowering** one only produces a suggestion the user accepts once per type.

---

## 13. Baseline: estimating savings from past transcripts (plan only; not run)

- **Scope:** `~/.claude/projects/**/*.jsonl` on this Mac only, **read-only** (user-approved). Output stays local in `~/.sp-ai-workflow/baseline/`, never in the repo, never sent anywhere.
- **Steps:**
  1. **Inventory.** Count sessions per project, date range and models used. Assistant messages carry `message.model` and `usage`; the spike confirmed this in stream-json, and the same fields are in transcripts.
  2. **Segment into tasks** with the same boundary rules (§5), rules only.
  3. **Classify each task** with the rules classifier only (no Haiku calls). Report the share labelled `unsure`. That share doubles as a classifier coverage test.
  4. **Actual cost per task** from recorded usage × list prices (catalog), split by main and subagents, plus cache reads and writes.
  5. **Counterfactual cost** under the selector's decision: same token counts repriced for the chosen models, plus the break-even rewrite cost at each simulated switch, plus estimated scout savings (subagent reads repriced at Haiku).
  6. **Report:**
     - savings ranges by type and project;
     - the top 10 task kinds by Opus spend that rules would have routed lower;
     - the switch count avoided by the break-even rule;
     - caveats: the counterfactual assumes equal token counts and success, cheaper models may take more steps, and the Max plan weighting is unknown.
- **Privacy:** prompts are processed in memory; the report holds labels, counts and costs only, with no prompt text unless the user asks for samples.
- **Optional, needs approval:** a Haiku pass on a 50-task sample, to measure rules-vs-Haiku agreement. It costs plan usage and sends excerpts to Anthropic, which they already processed once.

---

## 14. Executor guide: models outside Claude (recommend only)

The selector **only decides**. When a free or external model fits and the gates allow it, the recommendation's `free` field names one. **Running it is the future sub-agent spawning block's job.**

### 14.1 Executors (planned; none in use yet; command flags to be verified when that block is built)

| Executor | What it is | How the spawning block would call it | Notes |
|---|---|---|---|
| **OpenRouter** | One API across many providers and models, some offered free (`:free` variants) with tighter rate limits | Its OpenAI-compatible chat endpoint; models from `/api/v1/models` | Per-provider data policies differ; prefer routing that excludes providers which train on or retain prompts. Free tiers are rate-limited and may log prompts. |
| **OpenCode** | Open-source terminal coding agent, multi-provider | Its non-interactive run mode in a worktree, model set per run | Natural first external harness: it reads the same repo and can use OpenRouter. |
| **Kilo Code** | Open-source coding agent (VS Code extension, plus CLI), multi-provider | Its CLI or extension task API | Overlaps with OpenCode; pick one first (Q9). |
| **Codex** | OpenAI's coding agent CLI | Its non-interactive exec mode | Needs an OpenAI account; not free. |

**Good candidates for free or external models:** `docs`, `scaffold`, `typo-rename` (multi-file), `test-unit`, `explore` on public repos, `migration-language` batches. **Never:** `review-security`, `incident`, `data-db` writes, `migration-data`, anything on a risky path.

### 14.2 Gates (all must pass, checked by the core; the badge explains a block)
1. **Repo not sensitive:** `sensitive: true` in the repo config, or listed in the user-level `sensitiveRepos` → never, no override.
2. **Approved once per repo:** stored in `~/.sp-ai-workflow/approvals.yaml` (repo_id, date, executor list). Asked the first time a free option would be recommended for this repo, through an `AskUserQuestion`-style prompt from the mod (`$.ui.ask`), never silently.
3. **Secret scan of the exact payload** (prompt, file contents, diffs) before it leaves the machine:
   - built-in rules for common key formats, private keys, `.env`-style assignments and high-entropy strings;
   - plus `gitleaks` if installed.
   - **Any hit blocks the send** and lists file and line (values masked). There is no "send anyway"; the user removes the secret or marks a fixture path as allowed in config.

---

## 15. Model catalog

- **`catalog/models.yaml`**, curated and reviewed by a human. Per model:
  - id, provider, harnesses that can run it, tier;
  - prices (input, output, cache read, cache write), context window, effort levels;
  - `free` flag; data-policy note;
  - benchmark scores `{ value, date, source_url }` per preset in §8;
  - `last_reviewed`.
- **Seed entries:** Claude Opus 5.5, Sonnet 5.5, Haiku 5.5, and Fable 5.2 ($8/$40, most capable widely released; Q4), with prices from the claude-api reference (cached 2026-11-03). External entries are added only after review.
- **`scripts/propose-catalog-updates.ts`:**
  - fetches the OpenRouter models API;
  - diffs it against the catalog (new models, price changes, removed models, context changes);
  - writes `catalog/proposals/<date>.yaml` and a short summary for review.
  - It **never edits `models.yaml` itself**. Benchmark scores are added by hand with a source URL (scraping them is a later option).

---

## 16. Repo layout (TypeScript monorepo, pnpm workspaces)

```
SP-AI-Workflow/
├─ .claude-plugin/marketplace.json      # one marketplace; one entry per block plugin
├─ packages/
│  ├─ core/            @sp-ai-workflow/core            config + schema, repo signals, secret scan,
│  │                                                   spool writer, shared types, ports
│  ├─ model-selector/  @sp-ai-workflow/model-selector  classifier, rules, decision table, break-even,
│  │                                                   boundary detection, recommendation (pure)
│  └─ cli/             @sp-ai-workflow/cli  (bin: spw) outcomes ingest/check, baseline, catalog propose,
│                                                      `spw explain "<prompt>"` (dry-run a decision)
├─ plugins/
│  └─ model-selector/                                  # Claude Code adapter (the mod)
│     ├─ .claude-plugin/plugin.json
│     ├─ hooks/hooks.json  hooks/register.tsx          # imports the bundled core (esbuild output)
│     ├─ types/index.d.ts                              # $.state contract
│     └─ hooks/*.test.tsx                              # claude plugin test
├─ catalog/models.yaml  catalog/proposals/
├─ rules/*.yaml                                        # classifier rules as data
├─ schema/sp-ai-workflow.schema.json                   # config JSON Schema
├─ docs/model-selector/{SPEC,ROUTING-SPIKE}.md
├─ spikes/routing/                                     # throwaway; deleted after build step 6
└─ LICENSE (MIT, pending confirmation) · README.md
```

- Future blocks add `packages/<block>` and `plugins/<block>`. The marketplace lists each plugin separately, so each installs on its own.
- Mods can only import files inside their plugin folder. So the build bundles `packages/*` into `plugins/<block>/hooks/vendor/*.js`, and the bundle is committed so installs work from git (verified in build step 0).

---

## 17. Test plan

| Layer | What | How |
|---|---|---|
| Classifier | Type agreement ≥ 85%; scope, risk and clarity agreement ≥ 80%; `unsure` share < 15% | Labelled corpus of ~150 prompts (synthetic, plus a user-approved sample from the baseline kept outside the repo), vitest |
| Decision table | Every type × risk × clarity combination yields a valid recommendation; floors and modifiers hold | Property tests, plus snapshot of the full table |
| Boundaries | Follow-ups inherit; new tasks split; ambiguous → continue | Scripted conversations, vitest |
| Break-even | Known inputs → known decisions | Unit tests with the worked example |
| Gates | Sensitive blocks, approval required once, secrets block (fake fixture keys only) | Unit tests |
| Adapter | Tags stripped; context added; model and effort set on **every** step of a task, main and subagent; no change mid-task; agent types mapped; badge on 4 surfaces; shadow mode routes nothing | `claude plugin test` (as in the spike) |
| End-to-end | Fixture repo; ~6 scripted headless tasks; check `usage.model` per request | `claude -p --plugin-dir`, **budget-capped** and run only on request (the account was at 91% of its weekly limit during the spike) |
| Live | Badge in desktop Code tab, VS Code, terminal | Manual checklist, about 10 min |
| Rollout | Shadow week: compare the selector's choice with what actually ran, and outcomes | Outcome log report |

---

## 18. Build order
0. **Close the spike gaps:**
   - bundled core imports in the mod runtime;
   - YAML parse in the mod runtime;
   - `$.fs` write to `~/.sp-ai-workflow`;
   - `$.process` for ingest;
   - live badge (desktop and IDE);
   - cache cost of a mid-session effort change.
1. **Monorepo skeleton:** pnpm, tsconfig, vitest, esbuild bundle step, marketplace file, MIT license (after confirmation).
2. **`core`:** config loader, schema, repo signals, secret scanner, spool writer.
3. **`model-selector` core:** types, rules classifier, decision table, modifiers, break-even, boundaries, recommendation; `spw explain`.
4. **Adapter in shadow mode:** classify, badge, context, spool log. Use it for a week.
5. **Outcome ingest and kept detection;** shadow report.
6. **Baseline script** (run after approval) → savings estimate → decide whether to turn routing on.
7. **Routing on:** `turn.step` and `agent.spawn`, tags, floors, risky paths, break-even. `effort: auto` behind the flag.
8. **Patterns:** planner and advisor subagent types, test-failure trigger, final-review hook.
9. **Catalog** and the update-proposal script.
10. **External recommendations and gates** (recommend only); README; release `v0.1.0` to the private repo once the user approves creating it.

---

## 19. Risks
- **Hidden model.** `/model` still says Opus while Sonnet runs, and the model itself believes it is Opus. Mitigations: the badge, context injection, and `mode: shadow` as the default for new repos.
- **Mod API is early access** and may change between Claude Code releases. Mitigations: pin the tested CLI version range in the plugin README; a smoke test in CI with `claude plugin test`.
- **Misclassification costs quality.** Mitigations: floors, unsure → Opus, advisor triggers, and local outcomes that can only *raise* automatically.
- **Plan usage.** The Haiku fallback and end-to-end tests spend plan usage; both are bounded and logged.

---

## 20. Open questions (need the user's answers)
1. **Effort:** keep `fixed` (high) as the default, or adopt `effort: auto` after the step-0 cache measurement? *Recommendation:* fixed for v0.1, auto behind the flag, revisit with shadow data.
2. **Max plan weighting:** is plan usage weighted like API prices (Opus = 2× Sonnet)? Unknown; it affects the break-even and the savings estimate. Any data the user has from `/usage` observations helps.
3. **`#haiku` in the main loop:** allow it on a user's explicit tag (default off), or never?
4. **Fable 5.2** ($8/$40, above Opus) for `architecture`, `review-security` or `incident` at high risk? *Recommendation:* not in v0.1; add it to the catalog only.
5. **Licence:** MIT, as assumed?
6. **Native advisor tool:** Claude Code 2.1.330 enables a server-side advisor (Opus 5.5). Should the worker + advisor pattern rely on it when present (cheaper, no subagent), with the subagent as fallback? Needs a small spike.
7. **Shadow mode as the default** in a repo's first week, even with `mode: auto`?
8. **Vague prompts:** route to Opus, or have Sonnet ask one clarifying question first?
9. **First external harness:** OpenCode or Kilo Code?
10. **GitHub repo:** create the private `srinivasprabhas/SP-AI-Workflow` via the `github-projectacct` SSH alias now, or after v0.1? (Nothing is pushed until you say so.)
11. **`/clear` suggestion:** is a `↻ fresh` hint in the badge for small new tasks in long conversations welcome, or noise?
