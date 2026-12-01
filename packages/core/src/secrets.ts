// Secret detection for anything that leaves the machine or is shown to a model (SPEC r2 §16.3,
// §19.2, §8.6). Fail closed: an outbound payload with any hit is not sent at all.
// Pure and Node-free, so the mod can bundle it.

const RULES: { kind: string; re: RegExp }[] = [
  { kind: 'api-key', re: /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g },
  { kind: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{10,}/g },
  { kind: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g },
  { kind: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { kind: 'aws-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { kind: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'assignment', re: /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi },
  // A credential mentioned in prose: "<token> this is the password", "the password is <token>".
  { kind: 'prose-credential', re: /\S*\d\S*(?=\s+(this|that|it)\s+is\s+(the|my|our)\s+(password|passcode|pin|token|secret)\b)/gi },
  { kind: 'prose-credential', re: /\b(password|passcode|pin|token|secret)\s+(is|=|:)\s+\S+/gi },
  { kind: 'prose-credential', re: /\b[A-Za-z]+-[A-Za-z0-9]*\d[A-Za-z0-9]*\b(?=[^.\n]{0,40}\bpassword\b)/gi },
  { kind: 'high-entropy', re: /\b[A-Za-z0-9+/_-]{40,}\b/g }, // long key-like strings (also flags 40-char hashes: fail closed)
]

export type SecretHit = { kind: string; index: number; length: number }

/** Every likely secret in `text`, by kind and position. Values are never returned. */
export const scanSecrets = (text: string): SecretHit[] => {
  const hits: SecretHit[] = []
  for (const { kind, re } of RULES) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) hits.push({ kind, index: m.index ?? 0, length: m[0].length })
  }
  return hits.sort((a, b) => a.index - b.index)
}

/** The text with every likely secret replaced by [REDACTED] (for local review material). */
export const maskSecrets = (text: string): string => RULES.reduce((acc, { re }) => acc.replace(new RegExp(re.source, re.flags), '[REDACTED]'), text)
