# Routing spike: what a Claude Code mod can actually do

**Date:** 2026-11-30 · **Claude Code:** 2.1.330 (macOS) · **Mod:** [`spikes/routing/`](../../spikes/routing/) (throwaway)
**Raw evidence:** [`spike-evidence.txt`](spike-evidence.txt), summarised from `claude -p --output-format stream-json --verbose --debug` runs. The `ui_log` lines are the mod's own logs. The `model` on each assistant message, and in `usage.model`, is the model id **the API reported**, so it is ground truth for "which model answered".

## Verdict summary

| # | Claim | Result |
|---|---|---|
| 1 | `prompt.submit` can read the prompt and add `context` before the turn | **VERIFIED** |
| 2a | `turn.step` → `next({ ...e, model: 'sonnet' })` sends that request to Sonnet | **VERIFIED** |
| 2b | …and it does **not** carry over to later turns | **VERIFIED** (no carry-over) |
| 2c | …and `/model` or the UI does **not** show it | **VERIFIED** for `$.session.model()` and the session's `init` model; live `/model` screen **NOT VERIFIED** |
| 2d | …and it can apply to subagent requests (`e.agentId`) | **VERIFIED** |
| 3 | `agent.spawn` → `next({ ...e, model })` sets a subagent's model | **VERIFIED** |
| 4a | `$.model.complete({ model: 'haiku' })` works from a mod | **VERIFIED** |
| 4b | …and counts against the Max plan | **NOT VERIFIED** directly; it is counted in the session's cost and `modelUsage` (VERIFIED) |
| 5 | "No mod event can set effort" | **FAILED**: `turn.step` takes `effort` per request, and it works |
| 6 | A visible per-turn badge | **VERIFIED** in `claude plugin test` on all 4 surfaces; live UI **NOT VERIFIED** |
| 7a | A model switch costs prompt-cache misses | **VERIFIED**, measured below |
| 7b | A model switch drops earlier thinking blocks | **NOT VERIFIED** by observation; the API reference documents it for Opus→Sonnet, not for Sonnet→Opus |

## Method

- `spikes/routing/hooks/register.tsx` reads tags from the prompt and strips them before the model sees it:
  - `#route=<m>`: main-loop model for this prompt only.
  - `#effort=<lvl>`: main-loop effort.
  - `#agent=<m>`: set at `agent.spawn`.
  - `#subroute=<m>`: subagent requests at `turn.step`.
  - `#classify`: a Haiku `$.model.complete`.
- Every hook logs its input and output with `$.ui.log`. A headless host receives these as `ui_log` messages.
- `claude plugin validate` passes. `claude plugin test` passes 3 of 3 tests ([`register.test.tsx`](../../spikes/routing/hooks/register.test.tsx)).
- Real sessions: `claude -p --model opus --plugin-dir spikes/routing`, run in a throwaway git folder in the scratchpad. This session never loaded the mod, so its own model was never rerouted.
- **Cost note:** the runs reported the account at **91% of its 7-day limit** (`rate_limit_event`, `seven_day` utilization 0.91). So the real runs were kept to seven short turns, at about $1.1 list-price equivalent in total.

## Findings

### 1. `prompt.submit` reads the prompt and adds context — VERIFIED
- The mod logged `prompt.submit seen chars=71 … sessionModel=claude-opus-5-5`.
- It added a context block, "the verification word is PELICAN-7". The model then answered `PELICAN-7` (t1), so the context reached the model.
- The tag rewrite also worked: the debug log shows `prompt.submit: text rewritten by a hook (108 -> 82 chars)`.
- **Spec consequence:** the classifier runs here, and the label and reason can go to the model as context.

### 2. `turn.step` routing — VERIFIED, scoped to one request
- **2a.** In t2 (`#route=sonnet`, resumed Opus session), the assistant message has `model=claude-sonnet-5-5`, and so does `usage.model`. The debug log shows `[API:timing] dispatching to firstParty model=claude-sonnet-5-5`.
- **2b. No carry-over.** In t3 (same session, no tag), the request went back to `claude-opus-5-5`. A rewrite applies to **that one request only**, so a selector must re-apply its choice on **every step of every turn** in the task.
- **2c. Invisible to the session setting.** `$.session.model()` was `claude-opus-5-5` both before and after the rerouted turn, and the stream's `init` model stayed Opus. The system prompt also still says Opus: in t2 **Sonnet answered "Claude Opus 5.5"** about itself.
  - Spec consequence: the badge is the only honest signal of the model in use.
  - The selector should add context such as "this turn runs on Sonnet" if self-identity matters.
  - The live `/model` dialog was not opened (see 6).
- **2d. Subagents.** `turn.step` fires for subagent requests with `e.agentId` set. In t5, `#subroute=haiku` turned a general-purpose subagent that would have inherited Opus (`inModel=claude-opus-5-5`) into `claude-haiku-5-5`, on both of its steps.

### 3. `agent.spawn` sets a subagent's model — VERIFIED
- t4: `agent.spawn type=general-purpose inModel=- parentModel=claude-opus-5-5 setModel=haiku`.
- Every request of that subagent reported `claude-haiku-5-5`; the main loop stayed on Opus.
- `agent.spawn` has **no** `effort` field. Subagent effort goes through `turn.step` (match on `e.agentId`) or an agent definition's `effort`.
- `turn.complete` also fires when a subagent finishes. To act at the end of the main loop only, check `e.agentId`.

### 4. `$.model.complete` with Haiku — works; counted as session cost
- t4: `$.model.complete({ model: 'haiku', effort: 'low', maxTokens: 10 })` returned `isAnswered=true text="question"`, with usage of 95 input and 126 output tokens.
  - 126 output tokens is more than `maxTokens: 10`. That suggests some thinking or overhead is billed beyond the cap; treat the cap as soft for budgeting.
- Its usage shows up in the run's `modelUsage["claude-haiku-5-5"]`, and the type docs say it counts toward `/cost` with `query_source: plugin_model_complete`.
- Whether it draws on the **Max plan limit**: it goes through the session's own API client and the same subscription login, so almost certainly yes. But I could not isolate one call's effect on the 7-day utilization figure, which only moves at coarse steps. So this is **NOT VERIFIED**; plan as if it counts. That cost is small: about 100 input tokens of Haiku per classification.
- Classifier quality: it labelled "read a.txt via a subagent" as `question`. That is defensible but shows that a one-word Haiku label needs a constrained label set and rules in front.
- There is also `$.model.classify(text, labels, { model })`, a built-in fixed-label classifier (`query_source: plugin_model_classify`). It is a better fit than a hand-rolled prompt.

### 5. Effort *can* be set from a mod — the claim FAILED
- In the 2.1.330 types, `TurnStepInput` says: "A hook rewrites `model` or `effort` going down." The field is `effort?: 'low'|'medium'|'high'|'xhigh'|'max'|number`.
- The upstream file at `anthropics/claude-code/main/mods/types/claude-code.d.ts` has the same declaration (fetched 2026-11-30).
- **It works in practice.** Same question, fresh session each, Opus:

  | effort sent via `turn.step` | thinking tokens | output tokens | answer |
  |---|---|---|---|
  | `low` | 0 (no thinking block) | 15 | 191 |
  | `max` | 179 (thinking block present) | 182 | 191 |

  This is one paired sample. The direction is unambiguous, but the size of the effect is not a benchmark.
- The fine print, from the types:
  - A rewrite lasts **one step**, so it must be re-applied per step.
  - A number is refused on public builds.
  - A `maxEffortLevel` setting or the model's own levels can lower it.
  - It is absent when `CLAUDE_CODE_EFFORT_LEVEL` is `unset` or `auto` with no cap.
- `-p` sessions default to `medium` on this account (`inEffort=medium`).
- **Spec consequence:** effort can be automated per task, the same way the model can.

### 6. Per-turn badge — VERIFIED in the test kit, NOT VERIFIED live
- An `AbovePrompt` `ui.render` hook draws `→ <model> · <label> · <why>` from a `$.state` atom.
  - `claude plugin test` mounts it on terminal, desktop, vscode and mobile, and finds the text on each.
  - `$.ui.status("→ sonnet · spike route")` reached the host as `ui_status` in every real run.
- I tried a live interactive run in a Terminal tab, but it stopped at Claude Code's **folder-trust prompt**. That is the user's decision, so I closed the tab without answering it.
- The live check needs one manual run (below).

### 7. Cost of a switch — cache measured; thinking not verified
- From t1–t3 (one resumed session, about 45k-token context, 1-hour cache TTL on this account):

  | turn | model | cache read | cache write |
  |---|---|---|---|
  | t1 | Opus | 24,694 | 21,050 |
  | t2 (switched) | Sonnet | 24,694 | **22,374** (the whole conversation rewritten for Sonnet) |
  | t3 (switched back) | Opus | **45,744** | 1,477 (Opus cache still warm) |

- **Reading:** a switch re-writes roughly the whole conversation into the new model's cache once. Switching back within the TTL is cheap.
  - The 24,694 read on Sonnet's very first request suggests a shared prefix cached separately (the stable system or tool block). Treat that as observed, not explained.
  - **Rule for the spec:** switch at task boundaries only. A switch "pays for itself" only when the task that follows is long enough that the cheaper model's per-token savings beat one full cache write.
- **Thinking blocks:** t1 (Opus) produced a thinking block; t2 went to Sonnet. Nothing in the stream or debug log shows whether earlier thinking blocks were sent, stripped or ignored. **NOT VERIFIED by observation.**
  - **The API reference documents it**, in the Claude Code 2.1.330 `claude-api` skill (model table cached 2026-11-03). Thinking blocks are tied to the model that wrote them. The API silently drops, unbilled, any block the current model can't read.
    - Opus 5.5's blocks are read only by Fable/Mythos 5.2 (and on the Claude API, 5.1).
    - Sonnet 5.5's blocks are read by Opus 5.5.
    - So **Opus → Sonnet loses the earlier reasoning; Sonnet → Opus keeps it.** That asymmetry favours "start cheap, step up" over "start strong, step down" *within* a conversation.
  - **Effort changes can also cost cache.** The same reference says a mid-conversation top-level effort change invalidates the messages cache, unless a per-message effort is used. The `turn.step` docs say Claude Code sends per-message effort only on models and settings that support it (`CLAUDE_CODE_MODEL_CAPABILITIES=per_turn_effort`).
    - My effort runs used fresh sessions, so this was **not measured**.
    - Treat an effort change like a model change: only at a task boundary.

### Other things the spike surfaced
- **A server-side advisor tool exists in this build.** The debug log shows `[AdvisorTool] Server-side tool enabled with claude-opus-5-5 as the advisor model`, and the types list `advisor` under `TurnStepResult.serverToolUses`. Hooks can read its calls but cannot refuse or rewrite them.
  - This matters for the "cheap worker + strong advisor" pattern: on Sonnet or Haiku main loops the advisor may already be available natively.
  - **Open question** for the spec: how to trigger and observe it.
- `$.model.fork` runs a tool-less completion over the session's own transcript, served from its cache, at a chosen `effort`. It is a cheap "ask the current context a side question" primitive, useful for task-boundary detection.

## Not done / next manual checks

1. **Live badge and `/model` check (about 2 minutes, the user's own terminal).** Answer the trust prompt yourself, then run `/model` after the reply to confirm it still says Opus:
   ```bash
   cd ~/Desktop/Prabhas/SP-AI-Workflow && claude --plugin-dir spikes/routing --model opus
   ```
   then type `#route=sonnet say hi`. Expect the dim `→ sonnet · routed by spike · no tag` row above the prompt and the status line.
2. **Desktop Code tab and IDE.** Load the mod via `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` `env`, and confirm the badge draws there.
3. **Thinking-block handling across a switch.** Confirm the documented behaviour with request-body capture (for example a local proxy via `ANTHROPIC_BASE_URL`).
4. **Cache cost of an effort change mid-session.** Run two turns on the same model with different `#effort` and compare `cache_read_input_tokens`.
