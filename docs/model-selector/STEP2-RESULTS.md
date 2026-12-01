# Build step 2: evaluator and baselines

**Date:** 2026-12-01 · **Spec:** [SPEC.md](SPEC.md) r2 §13, §16.4, §22 step 2 · **Policy:** `policy/model-selector.policy.yaml` v0.1.0
**Data:** the accepted labels (accepted as proposed by the user), on the **tuning split only**: 73 tasks, 63 with known success. The held-out split (32 tasks) is untouched. Aggregates only; nothing here is prompt text.

## What was built
- **Segmentation fixes** (from step 1):
  - App-injected events continue a task.
  - Short steering instructions are follow-ups unless they name new work or a target.
  - Task ids are keyed on the opening prompt.
  - `carry-labels` moved 105 of 121 accepted labels to the new ids. The other 16 tasks were follow-ups that merged into the task they continued. The set is now 194 tasks: 105 labelled, split 73 tuning / 32 held-out.
- **Null-aware usage** (`core/usage.ts`, adapted from Harnest `src/usage.mjs`, MIT): `null` = not reported, and totals carry a `partial` flag. On this history every request reported its usage, so no total is partial.
- **Policy v0.1.0** with a fail-closed loader: unknown or missing fields reject the file, and the id `version+hash` goes on every row.
  - The label → route defaults are the majority gold route per label on the tuning split.
  - `expectedSteps` for the break-even rule are median main-loop requests per route: R1 22, R2 4, R4 48, R5 15.
- **`decide()` with an explanation object** (technique from Harnest `src/routing-policy.mjs`, MIT):
  - routes by precedence;
  - hard filters with reason codes (`below-route-model`, `below-main-floor`, `below-risky-path-floor`, `below-unsure-floor`, `break-even-fails`);
  - lexicographic choice, with no bonus arithmetic;
  - effort ordered explicit > fixed > derived (derived = higher of route tier and difficulty, capped at `high`).
- **Counterfactual evaluator** (`node packages/eval/src/cli.ts eval`) and **63 tests** (all pass; typecheck clean).

## How the evaluator prices a policy
- **Repricing.** Each task's recorded tokens are repriced at the models the policy picks: the main loop, read-only subagents as scouts, and other subagents as workers.
- **Main-model change.** A main model other than the one the session's context is cached on pays a one-time cache rewrite of that context.
- **Success is a parameter: ρ**, Sonnet's (or Haiku's) success rate relative to Opus on the same task. Recorded transcripts can't show whether a cheaper model would have succeeded.
- **Failure.** Under every policy, a failed attempt is redone on Opus: by the advisor's clean restart where the route has one, else by the person. It is priced as a full Opus redo, which is conservative.
- **Not modelled:** effort (token counts are kept as recorded) and the classifier's own errors (oracle routes; that is step 3).

## Results (tuning split, 63 tasks with known success)

| policy | ρ=1 | ρ=0.95 | ρ=0.9 | ρ=0.85 | ρ=0.8 | ρ=0.7 |
|---|---|---|---|---|---|---|
| always-Opus (today) | $8.67 | $8.67 | $8.67 | $8.67 | $8.67 | $8.67 |
| `opusplan` | $4.33 | $4.76 | $5.19 | $5.63 | $6.06 | $6.92 |
| always-Sonnet | $4.33 | $4.76 | $5.19 | $5.63 | $6.06 | $6.92 |
| delegate-only (Opus main, cheaper subagents) | $7.03 | $7.25 | $7.47 | $7.69 | $7.91 | $8.35 |
| selector, sessions start on Opus | $6.05 | $6.42 | $6.79 | $7.14 | $7.49 | $8.16 |
| selector, sessions start on Sonnet | $5.49 | $6.05 | $6.59 | $7.10 | $7.59 | $8.51 |

`opusplan` equals always-Sonnet here because no request in the history used plan mode.

| route (ρ = 0.9) | tasks | always-Opus | always-Sonnet | selector (Opus start) | selector (Sonnet start) | ρ* selector (Opus start) | ρ* selector (Sonnet start) |
|---|---|---|---|---|---|---|---|
| R1 design-or-high-risk | 6 | $13.37 | $8.02 | $13.37 | $16.42 | never cheaper | never cheaper |
| R2 read-only | 20 | $0.65 | $0.39 | $0.46 | $0.37 | 0.50 | 0.51 |
| R4 multi-file-or-unclear | 19 | $20.95 | $12.56 | $14.85 | $14.57 | 0.63 | 0.67 |
| R5 routine-edit | 18 | $3.72 | $2.23 | $3.56 | $2.23 | 0.50 | 0.50 |
| all | 63 | | | | | **0.62** | **0.68** |

ρ* is the relative success at which a policy ties always-Opus; above it the policy is cheaper.

## What this means
1. **On cost alone, every Sonnet-heavy policy beats today** once Sonnet succeeds on more than about **50–68%** of the tasks Opus succeeds on. Opus is 2× Sonnet's price, so a failed Sonnet attempt plus an Opus redo still costs less than Opus every time, down to about ρ = 0.5.
2. **Offline replay cannot rank always-Sonnet against the selector.** The selector's extra cost comes from keeping Opus where it judges Opus is needed (R1, and long Opus contexts under break-even). That only pays if Sonnet's success is *lower on those routes*, which recorded Opus transcripts can't show.
   - The spec's offline go/no-go ("beat all three baselines on held-out") therefore **can't be decided from transcripts alone**.
3. **The session's starting model matters more than per-task switching.** "Opus start + step down" keeps Opus on 41 of 63 tasks (break-even blocks switches in long contexts). "Sonnet start + step up" puts 55 of 63 on Sonnet and pays 7 step-up rewrites.
4. **Subagent delegation alone** (Opus main, Haiku scouts and Sonnet workers) saves about 19% at ρ = 1. It is the lowest-risk lever, and it is concentrated in R4, where half the calls are subagents.
5. **Caveats:**
   - Gold success is Claude-proposed and optimistic: 62 of 63 tasks marked successful.
   - Costs are list-price proxies for plan usage (Q2).
   - The Opus redo is priced at full cost.

## Decision needed (go/no-go method)
To decide whether routing goes on, the missing number is **ρ per route**: how often Sonnet does the job where Opus did. Options:
- **A. Staged live measurement with guards (spec §14 and §17, as designed).** Enable R2 (read-only, lowest risk, ρ* ≈ 0.5) behind its guards and automatic rollback, and measure ρ from the outcome log. Then R5, then R4. This costs nothing extra beyond normal work, but it is slow and uses your real tasks.
- **B. Small head-to-head on replayable tasks.** For example, 5 tasks per route, re-run on Sonnet in throwaway worktrees and compared with the recorded Opus outcome. This is faster, but needs a quota budget you approve (Q7). Ops tasks (deploys, production data) can't be replayed safely, so it covers mainly R2, R4 and R5 code tasks.
- **C. Benchmark priors.** Use published Sonnet 5.5 vs Opus 5.5 gaps as ρ per route. These are cheap but weak evidence, since they are not your tasks.

Separately, **which model a session starts on** is a product decision. Today the spec says Opus when the selector is off or unsure. The data favours starting on Sonnet and stepping up to Opus for R1.

## Label review status (recorded 2026-12-01)
- **User decision:** "accept the 36 labels as proposed", without individual review.
- In the dataset, each label's `gold.review` now records how it was checked:
  - `user-accepted-unreviewed`: **28**, the 36 low-confidence labels minus the 8 whose tasks merged into the task they continued;
  - `not-shown`: **77**, the high-confidence labels, never put on the review sheet.
- **No label has been individually reviewed** by a person. Treat agreement numbers and the success column as Claude's judgment.
