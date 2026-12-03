# SP-AI-Workflow: plan and status

Last updated: 2026-12-03. Sources: the planning sessions of 2026-11-30 and 2026-12-01, this repo's commit history, and the docs it links to. For the full design, see [WORKFLOW-OVERVIEW.md](WORKFLOW-OVERVIEW.md) and [docs/model-selector/SPEC.md](docs/model-selector/SPEC.md).

---

## 1. The original plan

**The problem.** Fixing bugs and building features in Claude Code wasted a lot of tokens, because almost everything ran on Opus at high effort, whatever the task. Measured on past sessions, Opus accounted for about 99.9% of the cost, and every subagent ran on Opus as well.

**The first idea (2026-11-30).** Add a model-routing table to one project's workflow docs: Opus for risky multi-file work, Sonnet for small edits, Haiku or Sonnet for read-only research subagents. Plan first, and make Claude flag when the session's model doesn't match the task.

**The direction it took the same day.** Instead of a one-project fix, build a generic, reusable tool:
- **Coding only.** Usable in any project, not tied to one.
- **Not limited to Claude.** Use free or cheaper models through OpenRouter, OpenCode or Kilo Code when they can do the same work.
- **Automatic, within one session.** You prompt as usual, optionally with a tag such as `#opus`, and the right model is picked for each task without you switching it by hand.
- **Defaults:** Sonnet is fine for small tasks. Opus stays the model you trust most.
- **Its own GitHub repo** (`srinivasprabhas/SP-AI-Workflow`), MIT licence.

**The bigger goal.** The model selector is the first block of a larger set of **workflow blocks** for AI coding. Each block works on its own or together with the others:

1. Model selector
2. Sub-agent spawning (handoff)
3. Orchestration
4. Planning
5. Context
6. Evaluation and testing

These blocks aren't a harness themselves. They sit on top of a harness such as Claude Code, OpenCode or Codex and steer it.

**The guiding principle,** after research on model selection: optimise **cost per successful task**, not price per token. A weaker model that fails and retries can cost more than a strong one. So nothing routes until data from your own work shows it's safe.

---

## 2. What we are building

| Block | What it does | How it ships |
|---|---|---|
| **1. Model selector** | Classifies each prompt, picks a model and effort level, shows a badge explaining why, and logs the outcome. Tags: `#auto`, `#opus`, `#sonnet`, `#haiku`, `#manual`. | `packages/model-selector` (harness-neutral core) and `plugins/model-selector` (Claude Code mod) |
| **2. Handoff** | Hands one task to a named target (a native subagent, a separate `claude -p`, and later OpenCode or Codex) and returns a receipt: the answer, a patch (never merged automatically), tests, usage and cost. Read-only by default. | `packages/handoff` and plugin, on a branch |
| **3. Orchestration** | Runs one task as a pattern: `solo`, `worker-advisor` (a cheaper worker that escalates once to a stronger advisor), `planner-executor`, `fanout-reduce` or `hybrid`. Code drives the control flow, so no model turns are spent on scheduling. | `packages/orchestration` and plugin, on a branch |
| **4–6. Planning, context, evaluation** | Named, not designed yet. | — |

Shared parts: `packages/core` holds the task-case record that every block reads and writes. `packages/eval` holds the transcript miner and evaluator. `policy/` holds the versioned routing policy.

---

## 3. Where we are (2026-12-03)

### Model selector (on `main`)

| Step | State |
|---|---|
| Routing spike: proved a mod can reroute requests and subagents | ✅ Done |
| Spec r2 → r3 → r4 | ✅ All approved 2026-12-01 |
| Step 0: close the spike's open questions | ✅ Done (about $0.37 of live turns) |
| Step 1: mine past transcripts and build a labelled task set | ✅ Done |
| Step 2: policy, evaluator and baselines | ✅ Done |
| Step 3: rules classifier and offline go/no-go | ✅ Done. **Result: NO-GO for classifier routing.** The classifier scored 0.53 on held-out tasks and sent 3 of 4 high-risk tasks to cheaper models |
| Step 4: shadow-mode adapter (classifies and logs, never routes) | ✅ Built |
| J1: optional classifier backends (`rules`, `haiku`, `jev`) | ✅ Built, tested on fixtures only |
| r4 M1, M2, M4: measurement logging, P0 mode, paired Sonnet-vs-Opus eval harness | ✅ Built (the eval is a dry run only) |
| **P0 baseline turned on in this repo** | ✅ On since 2026-12-01 |

**What P0 means** (`.sp-ai-workflow.yaml`: `mode: p0`; `.claude/settings.json`: `model: sonnet`):
- The main conversation runs on **Sonnet**.
- **Opus** runs only through `#opus`, a risky path (`policy/**`), or the advisor taking over after a failed run.
- Read-only subagents run on **Haiku**.
- The classifier keeps running in shadow and logs what it *would* have picked, so P0 and the selector can be compared on the same tasks.

Why P0: on past work, always-Sonnet ($2.01 per successful task) already beat the classifier-based selector ($2.09) and always-Opus ($3.35). So the simplest policy is the baseline, and routing is added only per route where the numbers prove it pays off.

### Handoff and orchestration (branch `claude/handoff-orchestration-16d61e`, not merged)

| Step | State |
|---|---|
| Plans approved | ✅ 2026-12-01 |
| Handoff A1–A5: core, runner, `claude-cli` executor, secret scan and approvals, plugin | ✅ Built, tests pass |
| Handoff A7: OpenCode executor (offline only, free models only) | ✅ Built, OpenCode not installed |
| Orchestration B1, B2, B4: patterns and circuit breaker, standalone runner, in-session plugin | ✅ Built, tests pass |
| Live checks on Haiku | ✅ Passed ($0.0059 + $0.068); 3 bugs found and fixed |
| Write path through the approval dialog | ⏳ Needs you in an interactive session |
| B5 templates, B6 selector integration, A8 Codex | ⏳ Not built |
| Merge into `main` | ⏳ Not done. The selector merges first |

### Repo
- Pushed to GitHub as `srinivasprabhas/SP-AI-Workflow` over the project's own SSH key (2026-12-03).
- `keys.md` in the root is an empty file. Never put real keys in it: `.gitignore` doesn't cover it.

---

## 4. What's next

**Now: collect P0 data.**
1. Do real coding work with P0 on for about 1–2 weeks, or until routes R2, R4 and R5 each have at least 30 finished tasks. Outcome rows go to the gitignored `.local-data/spool`; no rows have been written there yet.
2. Run the spool report to see Sonnet's success rate per route.

**Then (each needs your explicit yes, because it spends model quota):**
3. Run the paired Sonnet-vs-Opus eval: 24 task pairs, about $25–50 at list price, capped at $50.
4. Turn on routing **only for routes where it beats P0 by at least 10%** in cost per successful task. Do it one route at a time with automatic rollback. R1 (design and high-risk work) always stays on Opus.
5. Optionally switch the classifier backend to `haiku`, which is free on Max. Jev needs a paid key and is only worth it if the Haiku logs disappoint.

**Handoff and orchestration:**
6. Try one write through the approval dialog in an interactive session.
7. Merge the branch into `main` after the selector work settles.
8. When you want free models: install OpenCode and create an OpenRouter account.

**Later:** design blocks 4–6 (planning, context, evaluation). The usage data points to **context** as the biggest saving: cache reads were 53% of cost, so a small, fresh context per task matters more than which model runs it.

---

## 5. Ground rules carried through every step
- Nothing that changes a model, spends live quota, or reaches an external service happens without your explicit OK and a stated budget.
- Past transcripts are read-only. Prompts aren't logged, and local data stays in the gitignored `.local-data/`.
- Sensitive repos are never sent to external models.
- Code adapted from [Harnest](https://github.com/harshanandak/harnest) (MIT) keeps its credit.
