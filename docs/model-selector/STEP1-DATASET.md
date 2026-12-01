# Build step 1: data before rules

**Date:** 2026-12-01 · **Spec:** [SPEC.md](SPEC.md) r2 §16 · **Code:** `packages/eval`
**Privacy:**
- Transcripts were read read-only from `~/.claude/projects`, on this Mac only.
- Everything derived (tasks, label cards, labels, review sheet, the full report) is in gitignored `.local-data/dataset/`.
- This page holds **aggregates only**: no prompt text, no per-project breakdown.

## What was built
- **Miner** (`node packages/eval/src/cli.ts mine`) parses Claude Code transcripts into `task_case` rows (the one schema from §15.2):
  - API calls are merged per message id; tool errors are read from tool results.
  - Bash commands are classified per segment (read / edit / test / git / run).
  - Subagent transcripts are attributed to the task that was running when they ran.
- **Dedup across forked sessions.** Forked and resumed sessions copy earlier history into new transcript files. Without dedup, **33% of usage was double-counted** ($1,658 → $1,117 after dedup).
- **Segmenter** implements the §6 boundary rules.
- **Usage report** (§16.1).
- **Sampler** (stratified by project × cost tier), **label cards** with secret masking, **fixed hash split**, and a **review sheet**.
- **27 vitest tests** on synthetic fixtures; typecheck clean.

## Where today's usage goes (deduplicated history: 40 sessions, 229 tasks, 9,422 API calls)

| | Value |
|---|---|
| List-price equivalent | **$1,117** (not what Max bills; a proxy for plan usage) |
| Models | Opus 5.5 ≈ 99.9% of cost; effort `high` ≈ 91% |
| Cost split | cache reads **53%**, cache writes **32%**, output **15%**, uncached input ≈ 0% |
| Cache hit rate | **98.3%** of prompt-side tokens (TurnCost reported 98.6%) |
| Subagents | 41% of calls; all on Opus |
| Session prefix (first request: system, tools, memory) | p10 68k · p50 121k · p90 137k tokens |
| Conversation carried into a task | p50 127k · p90 609k tokens |
| Tasks starting with under 10k of conversation | **17.5%** |
| Re-reading the session prefix on every main request | ≈ $117 (**10.5%**) |
| Cost per task | p50 $1.74 · p90 $11.60 · max $55 |
| Plan mode | 0% of calls (so the `opusplan` baseline equals always-Sonnet on this history) |

**What this says about the levers** (before any counterfactual, which is step 2):
1. **Context size dominates.** 85% of cost is cache reads and writes of very large contexts. A big part is the per-session prefix (68k–137k, mostly tool definitions), re-read on every call. Fresh contexts for new tasks, and trimming the always-loaded tool set, attack this directly. The tool set is a *context block* concern, worth noting for that block.
2. **Main-loop model switching rarely qualifies.** Only 17.5% of tasks start small enough for the break-even rule to allow a switch. This confirms the r2 framing: delegate first.
3. **Subagents are the clearest model lever.** They make 41% of calls, all on Opus. Read-heavy subagents are where Haiku and Sonnet fit.
4. **Effort.** Nearly everything runs at `high`. Step 0 showed that effort changes keep the cache.

## Labelled set (Claude-proposed, awaiting your review)
- **121 tasks**, a stratified sample of the 229. **Split:** 77 tuning / 44 held-out, by fixed hash.
- **Confidence:** 85 high / 36 low. The review sheet has all 36 low-confidence tasks, above the §16.3 minimum of 30.

| Proposed route | Tasks | Share of labelled cost | Median cost | Conversation at start (p50) | Subagent share of calls |
|---|---|---|---|---|---|
| R1 design or high-risk | 13 | 19% | $2.78 | 201k | 51% |
| R2 read-only | 42 | 6% | $0.48 | 43k | 11% |
| R4 multi-file or unclear | 26 | **52%** | $7.98 | 53k | 50% |
| R5 routine edit | 40 | 24% | $2.12 | 177k | 3% |
| R3 mechanical bulk | 0 | — | — | — | — |

**Labels:** explore 25 · feature-small 24 · release-git 15 · build-deploy 12 · docs 7 · bug-unknown 7 · bug-known 6 · architecture 6 · data-db 5 · feature-large 4 · test-e2e 4 · other 6.

## Questions the labelling raised (rule changes to decide in step 2)
1. **R2 vs R4 boundary.** A deep diagnosis with no code edits (root-cause write-ups, bug triage against production) matches both "no edits" (R2) and "cause unknown" (R4). I labelled these **R4**.
   - Proposed rule: R2 covers lookups, explanations and status checks; any investigation of an unknown cause is R4.
2. **Production merges and deploys.** I labelled these R1 by risk. The alternative is R5 plus the irreversible-action gate (an advisor approves before the action). That alternative is cheaper, since the action itself is mechanical.
3. **Report files vs answers.** Generating a report or PDF was labelled R5 (writes a file); answering in chat is R2.
4. **R3 never occurred** in this history: no codemods or bulk renames. Keep the route, but it gets no evidence from this data.
5. **Segmentation fixes:**
   - App event prompts (`<side-sessions-event>`, cross-session messages) were read as typed prompts; they should continue the prior task.
   - Short instructions in long sessions ("skip the CI", "Just reply yes or no") are often follow-ups.

   Both will be fixed in step 2, with task ids made stable (keyed on the first prompt) so labels carry over.

## Redaction note
- One label card showed a staging test password written in prose ("… this is the password"), which the first redaction rules missed.
- The rules were widened, with tests, before the review sheet was written. The value is not repeated anywhere in this repo.

## Next (step 2, after your review)
1. Apply your corrections.
2. Build the counterfactual evaluator.
3. Cost always-Opus, `opusplan` and always-Sonnet on the tuning split.
4. Tune routes and the label→route map.
5. Take `expectedSteps` for the break-even rule from this data.
