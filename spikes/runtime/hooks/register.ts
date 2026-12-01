// Throwaway probe: answers every prompt itself ({ drop }), so no model call is made.
import type { Register } from 'claude-code'
import { parseYaml, bundleId } from './vendor/lib.js'

export const register: Register = on => {
  on('prompt.submit', async ($, e, next) => {
    if (!e.text.startsWith('PROBE')) return next(e)
    const out: Record<string, unknown> = { bundleId }
    const step = async (name: string, f: () => Promise<unknown>) => {
      try { out[name] = await f() } catch (err) { out[name] = `ERROR: ${String(err)}` }
    }
    const [, scratch, repoData] = e.text.split(/\s+/)
    await step('yaml', async () => parseYaml('modelSelector:\n  mode: shadow\n  floors: { main: sonnet }\n'))
    await step('fsWriteOutsideRepo', async () => {
      await $.fs.write(`${scratch}/probe/out.txt`, 'hello')
      return await $.fs.read(`${scratch}/probe/out.txt`)
    })
    await step('fsWriteRepoLocal', async () => {
      await $.fs.write(`${repoData}/probe.txt`, 'hello-repo')
      return await $.fs.read(`${repoData}/probe.txt`)
    })
    await step('processSqlite', async () => (await $.process.run(['sqlite3', '--version'])).stdout.slice(0, 20))
    await step('processNode', async () => (await $.process.run(['node', '--version'])).stdout.trim())
    await step('processGit', async () => (await $.process.run(['git', 'rev-parse', '--show-toplevel'])).stdout.trim())
    await step('sessionRoot', async () => await $.session.root())
    $.ui.log(`PROBE ${JSON.stringify(out)}`)
    return { drop: 'runtime probe done (no model call)' }
  })
}
