// Bundle entry: the harness-neutral core, as one ES module the mod imports (hooks/vendor/selector.js).
// Built by `npm run build:plugin`; the bundle is committed so installs from git work.
// @ts-expect-error: esbuild loads .yaml as text
import policyText from '../../../policy/model-selector.policy.yaml'

export {
  classifyPrompt, probe, decide, loadPolicy, fnv1a, parseTags, readsAsFollowUp, isInjected, tierOf,
  badgeText, contextLine, liveRow, freshContextSaving, UNSURE, classifyWithBackend, JEV_ENDPOINT, JEV_MODEL,
  errorSignature, escalationNote, isReadOnlyAgent, overlap, p0Badge, p0ContextLine, p0MainFor, significantWords,
} from '../../../packages/model-selector/src/index.ts'
export { classifyTool, editedFile } from '../../../packages/core/src/tools.ts'
export { parse as parseYaml } from 'yaml'
export const POLICY_TEXT: string = policyText
