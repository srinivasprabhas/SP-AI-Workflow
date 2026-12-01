import type { ToolCategory } from '@sp-ai-workflow/core'

// Bash commands are the bulk of tool calls in real transcripts (about 10k of 14k),
// so they are classified by what they do, not by the tool name. A compound command
// (`A=x; cd d && grep … | head`) is split into segments; the strongest category wins:
// edit > test > git > run > read. Assignments, cd, export and echo are neutral.
const TEST_RE =
  /\b(vitest|jest|pytest|mocha|playwright|cypress|go test|cargo test|rspec|phpunit|npm (run )?test|pnpm (run )?test|yarn test|bun test|deno test|tsc|eslint|ruff|mypy|npm run (lint|typecheck|check|build)|make test)\b/
const GIT_READ_RE = /^(git|gh)( -C \S+)? (status|log|diff|show|blame|branch|rev-parse|remote|grep|ls-tree|ls-files|fetch|cat-file|describe|shortlog|reflog|tag -l|pr (view|list|diff|checks)|run (view|list)|api)\b/
const GIT_RE = /^(git|gh)\b/
const EDIT_RE =
  /^(rm|mv|cp|mkdir|touch|chmod|ln|tee|npm (i|install|uninstall|ci)|pnpm (add|install)|yarn add|pip3? install|brew install|sed -i|perl -pi)\b/
// A redirect into a file (not /dev/null, not fd duplication like 2>&1).
const REDIRECT_RE = /(^|[^0-9&<>])>{1,2}\s*(?!&|\/dev\/null)[^\s&|;]/
const READ_RE =
  /^(cat|head|tail|sed -n|grep|egrep|rg|ag|find|fd|ls|tree|wc|jq|awk|less|file|stat|du|which|pwd|diff|sort|uniq|cut|nl|xxd|od|column|tr|basename|dirname|realpath|date|sqlite3|curl -s(?!.*-X (POST|PUT|PATCH|DELETE)))\b/
const NEUTRAL_RE = /^(cd|export|echo|printf|true|false|set|source|\.|sleep|:)\b|^$/

const RANK: Record<string, number> = { read: 0, run: 1, git: 2, test: 3, edit: 4 }

const classifySegment = (seg: string): ToolCategory | null => {
  // Drop leading VAR=value assignments (env prefixes and plain assignments).
  const s = seg.trim().replace(/^(\w+=("[^"]*"|'[^']*'|\S*)\s*)+/, '').trim()
  if (REDIRECT_RE.test(s)) return 'edit'
  if (NEUTRAL_RE.test(s)) return null
  if (TEST_RE.test(s)) return 'test'
  if (GIT_READ_RE.test(s)) return 'read'
  if (GIT_RE.test(s)) return 'git'
  if (EDIT_RE.test(s)) return 'edit'
  if (READ_RE.test(s)) return 'read'
  return 'run'
}

export const classifyBash = (command: string): ToolCategory => {
  // Heredoc bodies are data, not commands: keep only the line that opens one.
  const body = command.replace(/<<-?\s*'?(\w+)'?[\s\S]*?\n\1\b/g, '<<HEREDOC')
  let best: ToolCategory | null = null
  for (const seg of body.split(/&&|\|\||;|\||\n/)) {
    const c = classifySegment(seg)
    if (c && (best === null || RANK[c]! > RANK[best]!)) best = c
  }
  return best ?? 'read'
}

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'ToolSearch'])
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const WEB_TOOLS = new Set(['WebFetch', 'WebSearch'])
const ORCH_TOOLS = new Set([
  'Agent', 'Task', 'SendMessage', 'SubagentHandback', 'ListAgents', 'AskUserQuestion',
  'TodoWrite', 'Skill', 'Workflow', 'SendUserFile', 'ExitPlanMode', 'EnterPlanMode',
])

export const classifyTool = (name: string, input: unknown): ToolCategory => {
  if (name === 'Bash') {
    const cmd = (input as { command?: unknown } | null)?.command
    return typeof cmd === 'string' ? classifyBash(cmd) : 'run'
  }
  if (READ_TOOLS.has(name)) return 'read'
  if (EDIT_TOOLS.has(name)) return 'edit'
  if (WEB_TOOLS.has(name)) return 'web'
  if (ORCH_TOOLS.has(name) || name.startsWith('mcp__ccd_')) return 'orchestrate'
  if (name.startsWith('mcp__')) return 'mcp'
  return 'other'
}

/** The file a tool call edits, if any (Edit/Write family). */
export const editedFile = (name: string, input: unknown): string | undefined => {
  if (!EDIT_TOOLS.has(name)) return undefined
  const p = (input as { file_path?: unknown; notebook_path?: unknown } | null)
  const v = p?.file_path ?? p?.notebook_path
  return typeof v === 'string' ? v : undefined
}
