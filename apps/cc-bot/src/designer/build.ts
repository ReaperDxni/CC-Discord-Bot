import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'
import { SetupError } from '@reaperdxni/discord-core'
import { loadBot, runtimeFromReport } from '../bot.ts'
import { loadPermissions, loadThreads } from '../permissions.ts'
import { loadCommunity } from '../community.ts'
import { loadConfig, repoRoot } from '../config.ts'

function inputs() {
  try {
    const report = loadBot()
    const runtime = runtimeFromReport(report)
    return {
      BOT_REPORT: JSON.stringify({ updateStatus: report.status === 'ready' ? report.updateStatus : undefined,
        roleReadiness: report.status === 'ready' ? report.roleReadiness : undefined, extensions: runtime?.extensions, moduleStatuses: report.moduleStatuses, diagnostics: report.diagnostics }),
      BOT_RUNTIME: JSON.stringify(runtime) ?? 'undefined',
      THREAD_SCENARIOS: JSON.stringify(runtime?.config.modules.verification ? loadThreads() : []),
      PERMISSION_FIXTURE: JSON.stringify(loadPermissions()),
      REPOSITORY_CONFIG: JSON.stringify(loadConfig()),
      COMMUNITY_CONFIG: JSON.stringify(loadCommunity()),
    }
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : 'Cannot load the offline preview settings.')
    process.exit(1)
  }
}

const bundle = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['app.ts'],
  bundle: true, write: false, platform: 'browser', target: 'es2022', minify: true,
  define: inputs(),
  metafile: true,
})
for (const path of Object.keys(bundle.metafile.inputs)) {
  if (/(@discordjs\/rest|(?:^|\/)(discord|cli|plan|observe|observations)\.ts$)/.test(path)) {
    throw new Error('Unexpected live dependency in designer bundle.')
  }
}
const script = bundle.outputFiles[0].text.replaceAll(/<\/script/gi, tag => '<\\/' + tag.slice(2))
const hash = createHash('sha256').update(script).digest('base64')
const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
const html = read('index.html')
  .replace('SCRIPT_HASH', hash)
  .replace('/* STYLE */', () => ['style.css', 'overview.css', 'readiness.css', 'binding-review.css', 'protection.css', 'operations.css', 'knowledge.css', 'bugs.css', 'suggestions.css', 'updates.css', 'giveaways.css', 'self-roles.css'].map(read).join('\n'))
  .replace('/* SCRIPT */', () => script)

mkdirSync(new URL('.local/', repoRoot), { recursive: true })
writeFileSync(new URL('.local/designer.html', repoRoot), html)
console.log('Open .local/designer.html in a browser. Drafts stay in memory until exported.')
