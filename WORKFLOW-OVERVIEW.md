# SP-AI-Workflow: how it works

**Status as of 2026-12-01.** This is an overview. The detailed, approved design for block 1 is [`docs/model-selector/SPEC.md`](docs/model-selector/SPEC.md). Measured results are in `docs/model-selector/STEP*-RESULTS.md` and [`ROUTING-SPIKE.md`](docs/model-selector/ROUTING-SPIKE.md).

**What it is.** A set of workflow blocks for AI-assisted coding. Each block can be used on its own or together with the others. The aim is higher quality at lower cost.

**What it isn't.** It isn't a harness. Claude Code, OpenCode and Codex are harnesses: they run the model loop. These blocks sit on top of a harness and steer it.

---

## 1. The whole workflow

```mermaid
flowchart LR
    U([Your prompt]) --> MS
    subgraph WF[SP-AI-Workflow blocks]
        MS[1. Model selector<br/><b>shadow mode</b>]
        SA[2. Handoff<br/>sub-agent spawning<br/><b>built, on a branch</b>]
        OR[3. Orchestration<br/><b>built, on a branch</b>]
        PL[4. Planning<br/><i>planned</i>]
        CX[5. Context<br/><i>planned</i>]
        EV[6. Evaluation & testing<br/><i>planned</i>]
    end
    MS -- "which model + effort,<br/>which pattern" --> OR
    OR --> PL
    PL --> SA
    CX -. "small, fresh context" .-> PL
    SA -- "runs work on Claude,<br/>or later OpenRouter / OpenCode / Codex" --> H[(Harness:<br/>Claude Code)]
    H --> EV
    EV -- "outcomes:<br/>tests passed, retries, kept?" --> MS
```

- **Block 1 (model selector)** is built through shadow mode on `main`.
- **Blocks 2 (handoff) and 3 (orchestration)** are designed, built and live-checked. They're on the branch `claude/handoff-orchestration-16d61e`, not merged yet (see §6).
- Blocks 4–6 (planning, context, evaluation) have names but no design yet.
- Every block ships separately: one package plus one Claude Code plugin per block. All of them are listed in a single plugin marketplace in this repo, and you can install any one without the others.
- Blocks share one small record, the **task case**. A block can read it and add to it, but no block requires another.

```mermaid
flowchart TB
    subgraph Repo[SP-AI-Workflow repo]
        MKT[.claude-plugin/marketplace.json]
        subgraph P1[Block 1]
            CORE1[packages/model-selector<br/>pure TypeScript core]
            PLUG1[plugins/model-selector<br/>Claude Code mod adapter]
        end
        SHARED[packages/core<br/>task-case schema, usage, secret scan]
        EVAL[packages/eval<br/>transcript miner + evaluator CLI]
        POL[policy/model-selector.policy.yaml<br/>versioned rules]
    end
    MKT --> PLUG1
    PLUG1 --> CORE1
    CORE1 --> SHARED
    EVAL --> SHARED
    CORE1 --> POL
```

---

## 2. Block 1: model selector

### 2.1 What happens on every prompt

The selector is a Claude Code **plugin mod** (a JavaScript hooks module). It works inside the same session; you don't switch anything by hand.

> **Today it runs in shadow mode.** It classifies, shows the badge (`→ shadow · would route → Sonnet · R5 routine-edit`) and writes an outcome row. Every request and subagent goes out **unchanged**, on the session's own model and effort; a test checks this.
>
> The diagram below is the design for when a route is enabled. In shadow mode, the two "sent on the chosen model" steps pass through as-is, and the context line says nothing is rerouted. Repo signals in today's build are the file paths named in the prompt (for risky-path floors); diff size and test signals come later.

```mermaid
sequenceDiagram
    actor You
    participant Mod as Selector mod
    participant Core as Core (classify + policy)
    participant CC as Claude Code
    participant API as Claude model

    You->>CC: prompt (optionally with #auto / #opus / #sonnet / #haiku / #manual)
    CC->>Mod: prompt.submit
    Mod->>Core: prompt + repo signals (files, diff size, risky paths, tests)
    Core-->>Mod: task label, route, model, effort, reason
    Mod->>CC: add context ("you are Sonnet, route R5, why")
    Mod->>You: badge: → Sonnet · routine edit · why
    loop every model request in the turn
        CC->>Mod: turn.step
        Mod->>API: request sent on the chosen model + effort
    end
    CC->>Mod: agent.spawn (subagent)
    Mod->>API: subagent on Haiku / Sonnet / Opus per route
    CC->>Mod: tool.call / turn.complete
    Mod->>Mod: probe after the first steps, then log the outcome
```

What the routing test proved (`ROUTING-SPIKE.md`):

| Mechanism | Result |
|---|---|
| Read the prompt and add context (`prompt.submit`) | ✅ verified |
| Send a request to another model (`turn.step`) | ✅ verified. It lasts **one request**, so it's re-applied on every step, and `/model` doesn't show it (hence the badge) |
| Set **effort** per request (`turn.step`) | ✅ verified, and changing effort **keeps the prompt cache** |
| Set a subagent's model (`agent.spawn`) | ✅ verified |
| Cheap Haiku classifier call from the mod | ✅ verified |
| Switching the *main* model rewrites the whole cached conversation | ✅ measured, so the main model switches only at task boundaries |
| Badge in your live desktop / IDE session | ⏳ not yet verified live |

### 2.2 How a task is classified

```mermaid
flowchart TD
    P[Prompt + repo signals] --> T{Tag present?}
    T -- "#opus / #sonnet / #haiku" --> FORCE[Use that model]
    T -- "#manual" --> OFF[Selector off for this prompt]
    T -- none / #auto --> B{New task or follow-up?}
    B -- "follow-up<br/>('yes, go ahead')" --> KEEP[Keep the current task's route]
    B -- new task --> CL[Classifier backend<br/>set per project]
    CL --> R[Rules: always first]
    R -- confident --> ROUTE
    R -- unsure --> F{Backend}
    F -- rules --> UNSURE[Unsure → Opus]
    F -- haiku --> HK[Haiku call] --> ROUTE
    F -- jev --> JV[Jev, if allowed<br/>see 2.5] --> ROUTE
    ROUTE[Pick a route] --> PR[Probe after 1–2 steps:<br/>tools used, edits, tests, errors]
    PR -- "re-evaluate once<br/>(never out of R1)" --> ROUTE2[Final route]
```

- **Labels describe, routes decide.** A task gets one of about 23 descriptive labels, such as bug fix, migration, CI/CD or docs. Those labels are only for logs and analysis. Routing uses five routes that never overlap.

### 2.3 The five routes

A task takes the **first** route whose condition matches.

```mermaid
flowchart TD
    S[Classified task] --> R1{High risk, design work,<br/>or unsure?}
    R1 -- yes --> A1["<b>R1 design-or-high-risk</b><br/>main: Opus<br/>Haiku read-only scouts"]
    R1 -- no --> R2{Read-only?<br/>explore, Q&A, review}
    R2 -- yes --> A2["<b>R2 read-only</b><br/>main: Sonnet if the context is small<br/>Haiku scouts fan out"]
    R2 -- no --> R3{Same clear change<br/>across many files?}
    R3 -- yes --> A3["<b>R3 mechanical-bulk</b><br/>main: Sonnet<br/>Haiku/Sonnet workers per batch"]
    R3 -- no --> R4{Multi-file, unclear,<br/>unknown bug, CI/build failure?}
    R4 -- yes --> A4["<b>R4 multi-file-or-unclear</b><br/>main: Sonnet + Opus advisor<br/>Opus planner when large"]
    R4 -- no --> A5["<b>R5 routine-edit</b><br/>main: Sonnet<br/>Opus only on escalation"]
```

Rules applied on top, in order (floors only ever raise the model):

1. **Tags** override everything.
2. **Route state:** a route that is off, in shadow or rolled back changes nothing.
3. **Unsure** goes to Opus.
4. **Risky paths** (`riskyPaths` in the project config) set a minimum model.
5. **Break-even:** the main model switches only if the saving outweighs rewriting the cache.
6. **Your own outcomes** can raise a route's model automatically; lowering it only produces a suggestion.
7. **Main conversation floor:** Sonnet. Haiku is used only for subagents.
8. **Effort is tried before switching model,** because changing effort keeps the cache.

### 2.4 Escalation (circuit breaker)

```mermaid
stateDiagram-v2
    [*] --> Working: cheap worker (Sonnet)
    Working --> Working: test passes / progress
    Working --> Escalate: 2 failed test runs<br/>or the same error repeats
    Escalate --> Advisor: Opus takes over<br/>(one clean restart)
    Advisor --> Done
    Working --> Done
    Done --> [*]
```

Escalation is triggered only by what actually happens: test results and errors. It never relies on a model judging its own work.

### 2.5 Optional Jev classifier backend

Jev (TypeSafe AI) is a decision model: it answers only over options you give it. Each project can choose its classifier: `classifier: rules | haiku | jev`. When the rules are unsure, Jev picks one of the 2–3 shortlisted **routes**, never a model. It also answers one yes/no question, "would this change production, credentials, billing, shared infrastructure or unrestorable data?", and a confident yes can only raise the task to R1.

```mermaid
flowchart LR
    Q[Unsure task] --> G1{Repo marked<br/>sensitive?}
    G1 -- yes --> FB[Fall back: Haiku if allowed,<br/>else unsure → Opus]
    G1 -- no --> G2{Approved once<br/>for this repo?}
    G2 -- no --> FB
    G2 -- yes --> G4{API key set?<br/>under 3 failures<br/>this session?}
    G4 -- no --> FB
    G4 -- yes --> G3{Secret scan clean?}
    G3 -- no --> FB
    G3 -- yes --> J[Call Jev<br/>with a timeout]
    J -- "error / timeout /<br/>answer outside options" --> FB
    J -- answer --> FL[Apply floors<br/>after its answer] --> OUT[Route]
```

- **Built:** the backend, the gates, the secret scanner and tests, all against recorded fixtures (step J1).
- **No real call has been made yet.** That needs your TypeSafe key and your approval of a spend budget (step J2).
- **Only the first 600 characters of the prompt** and the route options are sent. The call is `POST https://api.typesafe.ai/v1/systemone`, model `jev-1.14.0` (pinned); the key comes from `TYPESAFE_API_KEY` only.
- The question we ask returns a route, not an effort. Effort stays with the policy (§2.3 rule 8). The OpenRouter `typesafe/jev-router` model id is a different product: it also *runs* the model it picks, so it isn't used here.

#### Cost: Jev isn't free

TypeSafe requires credits before it will create an API key, and no free tier is confirmed. The usual rate is about $0.042 per million input tokens, with output free. That makes a classifier call about $0.00003, so a one-time $5 credit covers roughly 150,000 calls. Gateways (OpenRouter, Vercel AI Gateway, Cloudflare) also serve Jev, but they need an account too, and the code would need a small change to call them.

**Recommended now: `classifier: { backend: haiku }`.** It does the same job on your Claude Max plan, which you already pay for, so it adds no account, key or credits. Each unclear prompt costs about 100 Haiku tokens. The Jev code stays in place. Buy a Jev credit only if shadow logs show Haiku routing unclear prompts badly.

```yaml
# .sp-ai-workflow.yaml
modelSelector:
  mode: shadow
  classifier: { backend: haiku }   # free on Max; switch to jev later if logs justify it
```

#### Turning on Jev later (once you have a key)

```mermaid
flowchart LR
    K["1. Buy credit,<br/>create key at TypeSafe"] --> E["2. export TYPESAFE_API_KEY<br/>in ~/.zshrc, restart the app"]
    E --> R["3. claude --plugin-dir<br/>plugins/model-selector"]
    R --> ID["4. /selector-why<br/>shows the repo id"]
    ID --> AP["5. Add the id to<br/>~/.sp-ai-workflow/approvals.yaml"]
    AP --> CF["6. classifier: backend jev<br/>in .sp-ai-workflow.yaml"]
    CF --> V["7. Vague prompt, then /selector-why<br/>shows Classifier: jev"]
```

1. **Key:** buy the smallest credit pack at TypeSafe and create a key in the console.
2. **Environment:** add `export TYPESAFE_API_KEY=…` to `~/.zshrc`, or the `env` block of `~/.claude/settings.json`. Then fully restart the desktop app and the IDE. Never put the key in a repo or in chat.
3. **Run:** `npm install && npm run build:plugin`, then `claude --plugin-dir plugins/model-selector`.
4. **Repo id:** `/selector-why` prints it.
5. **Approve the repo:** create `~/.sp-ai-workflow/approvals.yaml` containing `jev: ["<repo id>"]`. Never approve a sensitive repo such as Fatcat; mark those with `sensitive: true` instead.
6. **Switch:** set `classifier: { backend: jev }` in that repo's `.sp-ai-workflow.yaml`.
7. **Check:** after a vague prompt, `/selector-why` shows `Classifier: jev · Jev N ms`. If it shows `fallback: …`, the reason is given: no key, not approved, a secret detected, a timeout, or 3 failures this session. Decisions are logged in `.local-data/spool`.

### 2.6 Models outside Claude (recommend only)

Claude Code can only run Claude models. For free or other models (OpenRouter, OpenCode, Kilo Code, and Codex later), the selector only **recommends**. Running the work belongs to block 2, sub-agent spawning.

The same gates apply as for Jev: you approve each repo once, code is scanned for secrets before anything leaves the machine, and nothing is sent from repos marked sensitive.

OpenRouter is also planned as the data source for a script that **proposes** updates to the curated model catalog (YAML) for you to review.

---

## 3. Rollout: nothing routes until data says it's safe

```mermaid
stateDiagram-v2
    [*] --> Off
    Off --> Shadow: classify + badge,<br/>never changes the model
    Shadow --> R2_on: ≥2 weeks or n≥30/route<br/>and shadow go/no-go passes
    R2_on --> R3_on: n≥30 within guards
    R3_on --> R5_on
    R5_on --> R4_on
    R2_on --> RolledBack: guard limit breached
    R3_on --> RolledBack
    R5_on --> RolledBack
    R4_on --> RolledBack
    RolledBack --> Shadow
    note right of R4_on: R1 always stays on Opus
```

Every log row records the policy version, so any change can be traced and rolled back.

---

## 4. What was measured on your own history

Read-only and local, from `~/.claude/projects`. These are aggregates only.

| Finding | Number |
|---|---|
| Model use | Opus ≈ 99.9% of cost; effort `high` ≈ 91% |
| Where cost goes | cache reads 53%, cache writes 32%, output 15% |
| Cache hit rate | 98.3% |
| Subagent share | 41% of calls, **all on Opus** |
| Tasks that start with a small context (where a model switch is worth it) | 17.5% |
| Double counting from forked or resumed sessions (now removed) | 33% |

What this means:
- **Context size is the biggest lever:** a fresh, small context per task (cache reads alone are 53% of cost), and trimming the tool definitions every session loads (about 10%).
- **Next, subagents on Sonnet:** about 13% at equal quality, since subagents run all on Opus today.
- **Effort** changes keep the cache.
- **Haiku for read-only subagents** saves only about 0.7% on this history: few subagents were read-only end to end.
- **Switching the main model mid-session matters much less.**

### Offline go/no-go (step 3): **NO-GO for routing, for now**

| Policy, held-out tasks, ρ = 0.9 | Cost per successful task |
|---|---|
| always-Opus (today) | $3.35 |
| always-Sonnet | $2.01 |
| selector, sessions start on Sonnet | $2.09 |
| selector, sessions start on Opus | $2.89 |

ρ is how often Sonnet succeeds relative to Opus on the same task. The table uses 0.9.

- The selector beats today's always-Opus, but it doesn't beat always-Sonnet.
- The rules classifier scored 0.71 accuracy on the tuning set but **0.53 on held-out tasks**, and it sent 3 of 4 high-risk tasks to cheaper routes.
- So **routing stays off**. Shadow mode ships to collect real labelled data.

What would change the verdict:
1. Measuring ρ per route.
2. Better signals than the prompt alone: repo signals, a stronger probe, Haiku or Jev, more labelled high-risk tasks.
3. A simpler policy that needs no classifier: start sessions on Sonnet; use Opus through `#opus`, risky-path floors and the advisor; and use Haiku read-only subagents everywhere.

---

## 5. Build progress

```mermaid
flowchart LR
    S0[Step 0<br/>close spike gaps ✅] --> S1[Step 1<br/>mine transcripts,<br/>usage report ✅]
    S1 --> S2[Step 2<br/>policy + evaluator<br/>+ baselines ✅]
    S2 --> S3[Step 3<br/>classifier +<br/>go/no-go ✅<br/><b>NO-GO</b>]
    S3 --> S4[Step 4<br/>shadow-mode adapter ✅<br/>on in this repo]
    S4 --> S5[Step 5<br/>shadow period<br/>⏳ next]
    S5 --> S6[Steps 6–10<br/>enable routes, patterns,<br/>catalog, packaging]
    S3 -.-> J1[J1 Jev backend<br/>fixtures ✅]
    J1 -.-> J2[J2 live Jev in shadow<br/>optional: needs paid credit<br/>haiku backend recommended]
```

**This repo today** (`.sp-ai-workflow.yaml`):
- `modelSelector.mode: shadow`, so it classifies and shows the badge but never changes the model.
- Outcomes are written to the gitignored `.local-data/spool`.
- Prompts are not logged.
- `policy/**` is a risky path with a minimum model of Opus.

---

## 6. Blocks 2 and 3: handoff and orchestration

Designed from [Harnest](https://github.com/harshanandak/harnest) (MIT, © 2026 Harsha Nanda), whose techniques were rebuilt as our own TypeScript. The plans are `docs/handoff/PLAN.md` and `docs/orchestration/PLAN.md` (approved r1) on branch `claude/handoff-orchestration-16d61e`; each has a build log at the end.

### 6.1 Handoff: hand one task to another model and get a receipt

```mermaid
flowchart LR
    REQ["run(target, model, effort,<br/>task, write, verify)"] --> GATE{Gates}
    GATE -- "write? → ask you" --> GATE
    GATE -- "external? → per-repo approval,<br/>secret scan, never sensitive repos" --> GATE
    GATE --> T{Target}
    T -- "claude-native<br/>(default)" --> N[Subagent in this session<br/>handoff:reader / handoff:writer]
    T -- claude-cli --> C["separate claude -p<br/>(safe mode, no credentials passed)"]
    T -- opencode --> O[OpenCode → OpenRouter / free models<br/><i>not installed yet</i>]
    N --> RC[Receipt]
    C --> RC
    O --> RC
    RC --> OUT["answer · patch (never merged) ·<br/>tests seen · usage · list-price cost ·<br/>honest state + typed error"]
```

- **Read-only by default.** Writes happen in a disposable git worktree and come back as a patch, which you apply separately.
- **It never picks a model.** The caller (you, the selector or orchestration) names the target, model and effort.
- Controls a target can't enforce are **rejected**, not silently weakened.
- Receipts use the same record shape as the selector's outcome log, so handoffs count in cost per successful task.
- In Claude Code: the tools `mcp__handoff__run` and `mcp__handoff__result`. Outside it: a CLI.

### 6.2 Orchestration: run one task as a pattern of subagents

| Pattern | What happens |
|---|---|
| `solo` | One model does the task |
| `worker-advisor` | A cheaper worker runs. After 2 failed runs of the same test, the same error twice, or 3 tool errors in a row, it's stopped and the stronger advisor **starts fresh** with the task plus a short failure summary. At most one escalation |
| `planner-executor` | The planner may only add test files, and those tests must really fail. The executor then makes them pass |
| `fanout-reduce` | Read-only scouts each take a slice; the results are combined |
| `hybrid` | Fan out → plan → execute → advisor and final diff review |

- Code decides the control flow; no model turns are spent on scheduling.
- It runs **in-session** (native subagents, via `mcp__orchestration__run`) or **standalone** (a CLI runner over the handoff block, needed for external or free models). Both use the same pure controllers.
- One approval per plan names the models allowed to write. Writes go to a task worktree and come back as a patch.

### 6.3 Status (2026-12-01)

| Step | State |
|---|---|
| Handoff A1–A5: core, runner, `claude-cli` executor, secret scan and approvals, plugin | ✅ built, tests pass |
| Orchestration B1, B2, B4: pure patterns and breaker, standalone runner, in-session plugin | ✅ built, tests pass |
| Live checks (`claude-cli` runs and plugin runs, Haiku) | ✅ passed: $0.0059 + $0.068 at list price; 3 bugs found and fixed |
| Write path through the approval dialog | ⏳ needs you in an interactive session |
| B5 Workflow templates, B6 selector integration, A7 OpenCode, A8 Codex | ⏳ not built |
| Merge into `main` | ⏳ not done. Model selector first; then `packages/handoff/src/core-secrets.ts` is replaced by core's copy (see each plan's merge-time list) |

---

## 7. Waiting on you

- **Model selector:**
  - a decision on how to measure ρ per route (STEP2-RESULTS);
  - whether to try the simpler no-classifier policy;
  - switch the classifier to `haiku` (free on Max). A Jev credit and key (J2) are optional and only needed if the Haiku logs disappoint (§2.5).
- **Handoff and orchestration:**
  - try one write in an interactive session (approve the dialog);
  - when to merge the branch;
  - install OpenCode and create an OpenRouter account when you want free models.
- **Repo:** confirm the MIT licence and when to create the private GitHub repo.
