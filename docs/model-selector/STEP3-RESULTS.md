# Build step 3: classifier and offline go/no-go

**Date:** 2026-12-01 · **Spec:** [SPEC.md](SPEC.md) r2 §8, §13.3, §22 step 3 · **Policy:** v0.1.0
**Data:** accepted labels (none individually reviewed; see STEP2-RESULTS.md). The rules were written against the **tuning split only**. The **held-out split (32 tasks) was scored once**, after the rules were committed (`3ff410d`).

## What was built
- **Rules classifier** (`packages/model-selector/src/classify.ts`, harness-neutral, so the mod can use it):
  - weighted rules per route, each leaving a reason;
  - confidence from the margin between the top two routes;
  - below 0.7 is *unsure*, which falls to Opus (R1).
  - Pasted text counts as the ask; IDE and app tags are ignored.
- **Probe:** one re-evaluation from the task's first two main-loop requests (tools used, edits, tests, errors).
  - It resolves unsure prompts from what the model actually did.
  - It moves only between neighbouring routes, and **never out of R1**.
- **`eval-classifier`** reports accuracy, under-routing (a cheaper main loop than the label) and over-routing, and cost per success with classifier routes.
- **81 tests pass**; typecheck clean.
- **Not done:**
  - The Haiku fallback isn't evaluated offline: that needs live calls, about 100 tasks × ~100 tokens, so I'm asking first.
  - The trained-classifier comparison (§8.5) is not done: 73 tuning examples are too few to fit one meaningfully.

## Results

| | tuning (73) | **held-out (32)** |
|---|---|---|
| Route accuracy, prompt only | 0.66 · unsure 22% | **0.34** · unsure 47% |
| Route accuracy, prompt + probe | 0.71 · unsure 4% | **0.53** · unsure 3% |
| Under-routed, prompt + probe | 13 | **8** (3 of the 4 R1 tasks) |

Held-out cost per successful task (classifier routes, prompt + probe):

| policy | ρ=1 | ρ=0.9 | ρ=0.8 | ρ=0.7 |
|---|---|---|---|---|
| always-Opus (today) | $3.35 | $3.35 | $3.35 | $3.35 |
| always-Sonnet | $1.67 | $2.01 | $2.34 | $2.68 |
| selector, Opus start | $2.72 | $2.89 | $3.05 | $3.21 |
| selector, Sonnet start | $1.73 | $2.09 | $2.46 | $2.81 |

## Offline go/no-go (§13.3): **NO-GO for routing**
- **Cost.** On held-out the selector beats always-Opus but not always-Sonnet at any uniform ρ. The rule is "beat all three baselines", so the cost test fails.
- **Quality.** The classifier doesn't generalise: accuracy drops from 0.71 to 0.53 between tuning and held-out. It under-routes high-risk work, sending 3 of the 4 held-out R1 tasks to cheaper routes.
  - Under a uniform ρ that error looks cheap; in reality it is the expensive kind, because a high-risk task on a cheaper model is where failures cost most.
- **Why.**
  - The tuning set is small (73) and dominated by one project.
  - Prompts are often short and context-dependent ("Merge and stage", "continue").
  - Keyword rules fit the phrasing they were written against. This matches the research review's finding that prompt-only routers plateau and collapse out of distribution.

Per the spec (§22): **routing stays off**. Step 4 (shadow mode, badge, fresh-context hint, outcome log) still goes ahead. It is how labelled live data accumulates, and the badge and log are useful on their own.

## What would change the verdict
1. **Measured ρ per route** (the A/B/C decision in STEP2-RESULTS.md). Even a perfect classifier can't beat always-Sonnet offline without it.
2. **A better route signal than the prompt.** Candidates:
   - repo signals at submit time: risky paths, diff size, files named;
   - a stronger probe;
   - the Haiku fallback;
   - more labelled tasks, especially R1, from the shadow-mode outcome log.
3. **A simpler policy that needs no classifier.** "Sessions start on Sonnet; Opus via `#opus`, risky-path floors and the advisor", plus Haiku read-only subagents everywhere. Offline it is within a few percent of always-Sonnet, and it keeps Opus where the person or the repo config says the risk is.
