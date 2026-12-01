# Build step 0: closing the spike gaps

**Date:** 2026-12-01 · **Claude Code:** 2.1.330 · **Spec:** [SPEC.md](SPEC.md) r2 §22 step 0
**Live budget approved:** about 6 short turns, under $1. **Used:** 5 model turns, about **$0.37** at list prices. The runtime probe made no model call.

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Effort change mid-session keeps the prompt cache | **VERIFIED: the cache survives** → spec §11.4 **Branch A** | Table below |
| 2 | `opusplan` usable as a baseline | **VERIFIED**: Sonnet in normal mode, Opus in plan mode | `op1`/`op2` below |
| 3 | A core bundled by esbuild can be imported by a mod | **VERIFIED** | `spikes/runtime`, `bundleId` returned |
| 4 | YAML parses inside the mod runtime (bundled `yaml@2`) | **VERIFIED** | Parsed config object returned |
| 5 | `$.fs.write`/`read` outside the repo, and inside it | **VERIFIED** (scratchpad path, and repo `.local-data/`) | `fsWriteOutsideRepo`, `fsWriteRepoLocal` |
| 6 | `$.process.run` for `sqlite3`, `node`, `git` | **VERIFIED** (sqlite3 3.54.0, node v26.13.1, git toplevel) | `process*` fields |
| 7 | Live badge in a real interactive session | **NOT VERIFIED** (second attempt) | Stopped at Claude Code's "3 new MCP servers found in this project" dialog, before any model call. That choice is the user's. |

## 1. Effort change and the cache (3 turns, one resumed Opus session)

| Turn | Effort sent via `turn.step` | Cache read | Cache write | Reading |
|---|---|---|---|---|
| ec1 | medium (default in `-p`) | 24,694 | 15,672 | Fresh session: total context 40,366 |
| ec2 | **low** (changed) | **40,366** | 1,026 | Read the *entire* previous context; wrote only the new tail |
| ec3 | **max** (changed again) | **41,392** | 133 | Same: no invalidation |

- **Conclusion:** in Claude Code 2.1.330 on Opus 5.5, an effort change made by a `turn.step` hook **does not invalidate the messages cache**.
- This is consistent with the API reference's per-message effort path, which Claude Code appears to use here. The top-level change that the API docs warn about is not what happens.
- **Spec consequence (§11.4 Branch A):** effort is the **first lever**. For short tasks in long contexts, lower effort per route instead of switching model; the effort column joins the route table.
- **Caveat:** this is one model on one account. Re-check Sonnet before relying on it there; the guard metrics (§17) would catch a regression.

## 2. `opusplan`

| Run | Mode | Session model reported | Model that answered (API) |
|---|---|---|---|
| op1 | normal | `claude-sonnet-5-5` | `claude-sonnet-5-5` |
| op2 | `--permission-mode plan` | `claude-sonnet-5-5` | `claude-opus-5-5` |

So the baseline can be replayed on transcripts: **Opus for plan-mode turns, Sonnet for the rest**.

## 3–6. Mod runtime probe (no model call)
- `spikes/runtime/` answers any prompt starting `PROBE` itself (`{ drop }`), so no request is sent. The result's `modelUsage` was `{}`.
- Returned: `{"bundleId":"runtime-probe-vendor-1","yaml":{"modelSelector":{"mode":"shadow","floors":{"main":"sonnet"}}},"fsWriteOutsideRepo":"hello","fsWriteRepoLocal":"hello-repo","processSqlite":"3.54.0 …","processNode":"v26.13.1","processGit":"/Users/prabhas/Desktop/Prabhas/SP-AI-Workflow","sessionRoot":"/Users/prabhas/Desktop/Prabhas/SP-AI-Workflow"}`
- **Consequences:**
  - The plugin can import the core as an esbuild bundle in `hooks/vendor/`.
  - The YAML config works in the mod.
  - The adapter can write its spool and **invoke `sqlite3` or `node` for ingest directly**, so the outcome DB can be fed from the mod.
  - `$.fs` has no append, so the spool writes one file per task.

## Deviation from the spec
- **npm workspaces instead of pnpm.** pnpm isn't installed, and installing it would change global state. npm 11 workspaces cover the need.
- **esbuild's postinstall script was blocked** by npm's install-scripts policy. The platform binary (`@esbuild/darwin-arm64`) installed anyway and works.

## Still manual (the user)
**Live badge** (about 2 minutes). Run this in your own terminal:
```bash
cd ~/Desktop/Prabhas/SP-AI-Workflow && claude --plugin-dir spikes/routing --model opus
```
1. Answer the MCP-server and trust dialogs as you prefer.
2. Type `#route=sonnet say hi`. Expect a dim `→ sonnet · routed by spike · no tag` row above the prompt.
3. Then run `/model` to confirm it still says Opus.
