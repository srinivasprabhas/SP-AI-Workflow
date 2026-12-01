# model-selector (SP-AI-Workflow), shadow mode

A Claude Code mod that classifies each coding task and shows which model it **would** use, without changing anything. It is block 1 of [SP-AI-Workflow](../../README.md).

**Shadow mode only.** Every request goes out on the model and effort the session already uses. Routing will be enabled later, one route at a time, behind guards and with your approval.

## What it does
- **Classifies each task** (not each prompt) into a route: design or high-risk, read-only, mechanical bulk, multi-file or unclear, routine edit. Follow-ups such as "yes, go ahead" stay in the task.
- **Shows a badge** above the prompt, for example `→ shadow · would route → Sonnet · R5 routine-edit · advisor Opus`. `/selector-why` shows the full reasoning.
- **Re-checks once** after the task's first two requests, using what the model actually did.
- **Adds one context line** at task start, saying the task is classified and nothing is rerouted.
- **Writes one outcome row per task** to a local spool. The row carries the policy version, route, would-be decision and per-request token usage. Prompt text is logged only with `logPrompts: true`.

## Turn it on for a repo
Add `.sp-ai-workflow.yaml` at the repo root:

```yaml
modelSelector:
  mode: shadow                 # off | shadow | auto (auto acts as shadow in this version)
  riskyPaths:                  # optional: paths that need a stronger model
    - { glob: "db/migrations/**", minModel: opus }
  logPrompts: false            # true stores the first 200 characters of each task's prompt
  # spoolDir: /path/to/spool   # default: ~/.sp-ai-workflow/spool
```

- With no file, or `mode: off`, the mod does nothing.
- An unknown field turns it off and shows why.

**Tags** (stripped before the model sees the prompt):
- `#auto`: on for this task.
- `#manual`: off for this task.
- `#opus` / `#sonnet` / `#haiku`: in shadow mode, recorded as your choice, nothing more.
- `#new`: start a new task.

## Run it from this folder
```bash
claude --plugin-dir plugins/model-selector
```

## Build
The hooks module imports the harness-neutral core as a bundle (`hooks/vendor/selector.js`). Rebuild it after changing `packages/` or `policy/`:
```bash
npm run build:plugin
```

## Credits
Some techniques are adapted from [Harnest](https://github.com/harshanandak/harnest), MIT © 2026 Harsha Nanda. See the root README.
