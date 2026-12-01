import { defineConfig } from 'vitest/config'

// Mod tests (spikes/, plugins/) run under `claude plugin test`, not vitest.
export default defineConfig({ test: { include: ['packages/*/test/**/*.test.ts'] } })
