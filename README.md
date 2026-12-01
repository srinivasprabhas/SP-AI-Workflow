# SP-AI-Workflow

Workflow blocks for AI coding, each usable on its own, on top of harnesses such as Claude Code:
- model selector;
- sub-agent spawning;
- orchestration;
- planning;
- context;
- evaluation and testing.

**Status:**
- **Block 1, the model selector:** built through shadow mode. It classifies tasks, shows which model it would use and logs outcomes. It does not route yet.
  - Spec: [docs/model-selector/SPEC.md](docs/model-selector/SPEC.md).
  - Results so far: [STEP0](docs/model-selector/STEP0-RESULTS.md), [STEP1](docs/model-selector/STEP1-DATASET.md), [STEP2](docs/model-selector/STEP2-RESULTS.md), [STEP3](docs/model-selector/STEP3-RESULTS.md).
  - Optional classifier backends (`rules | haiku | jev`) are built and tested on fixtures only (step J1). No Jev call is made until there's a key and an approved budget.
- **Blocks 2 and 3, handoff and orchestration:** built and live-checked on branch `claude/handoff-orchestration-16d61e`, not merged yet. Plans and build logs: `docs/handoff/PLAN.md`, `docs/orchestration/PLAN.md` on that branch.
- **Blocks 4–6:** not designed yet.
- **How it all works:** [WORKFLOW-OVERVIEW.md](WORKFLOW-OVERVIEW.md).

## Layout
| Path | What |
|---|---|
| `packages/core` | Shared types: the `task_case` schema (one shape for logs and eval cases), prices, usage normalisation, tool classification |
| `packages/model-selector` | Harness-neutral selector: policy loader, classifier, probe, explained `decide()`, session rules |
| `packages/eval` | Transcript miner, labelling, counterfactual evaluator (reads `~/.claude/projects` read-only; writes only to gitignored `.local-data/`) |
| `plugins/model-selector` | Claude Code adapter (a mod), shadow mode |
| `policy/` | The versioned routing policy |
| `.claude-plugin/marketplace.json` | One marketplace listing each block's plugin |

## Develop
```bash
npm install
```
```bash
npm test
```
```bash
npm run typecheck
```
```bash
npm run build:plugin
```
```bash
claude plugin test plugins/model-selector
```

## Credits
Some techniques and code are adapted from **[Harnest](https://github.com/harshanandak/harnest)**, MIT License, Copyright (c) 2026 Harsha Nanda:
- **Usage normalisation:** `packages/core/src/usage.ts`, adapted from Harnest `src/usage.mjs`.
- **Fail-closed policy validation, and decisions explained with reason codes:** `packages/model-selector/src/policy.ts`, `decide.ts`, after Harnest `src/routing-policy.mjs`.

Each adapted file keeps the notice in its header. [SPEC.md Appendix A](docs/model-selector/SPEC.md) lists every borrowed technique and the build step that uses it.

## License
[MIT](LICENSE), Copyright (c) 2026 Prabhas. Code adapted from Harnest keeps Harnest's own MIT notice (see Credits).
