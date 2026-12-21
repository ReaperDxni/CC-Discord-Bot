import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { SetupError, type Config } from '@reaperdxni/discord-core'
import { createMessageSession, parseMessages, type Catalog, type MessageInputs } from '@reaperdxni/discord-community/messages'
import { loadBotRuntime, optionalBotFileMissing } from '../bot.ts'
import { repoRoot } from '../config.ts'
import { loadCommunity } from '../community.ts'
import { loadPermissions, loadThreads } from '../permissions.ts'

export function loadMessageCatalog(): Catalog
export function loadMessageCatalog(optional: true): Catalog | undefined
export function loadMessageCatalog(optional = false) {
  let source: string
  try {
    source = readFileSync(new URL('config/messages.json', repoRoot), 'utf8')
  } catch (error) {
    if (optional && optionalBotFileMissing(error)) return undefined
    throw new SetupError('Cannot read config/messages.json.')
  }
  return parseMessages(source)
}

export function loadMessages(layout: Config): MessageInputs {
  return {
    layout, community: loadCommunity(), fixture: loadPermissions(), threads: loadThreads(),
    catalog: loadMessageCatalog(), modules: loadBotRuntime()?.config.modules,
  }
}

export async function buildMessagePage(input: MessageInputs) {
  const { build } = await import('esbuild')
  const bundle = await build({
    absWorkingDir: import.meta.dirname, entryPoints: ['page.ts'], platform: 'browser', target: 'es2022',
    bundle: true, minify: true, write: false, metafile: true,
  })
  if (Object.keys(bundle.metafile.inputs).some(path => /@discordjs\/rest|\/(discord|cli|plan)\.ts$/.test(path))) {
    throw new SetupError('Unexpected live dependency in message preview.')
  }
  const script = bundle.outputFiles[0].text.replaceAll(/<\/script/gi, tag => '<\\/' + tag.slice(2))
  const hash = createHash('sha256').update(script).digest('base64')
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
  return read('index.html').replace('SCRIPT_HASH', hash)
    .replace('/* STYLE */', () => read('style.css'))
    .replace('/* SCRIPT */', () => script)
    .replace('/* INPUT */', () => JSON.stringify(input).replaceAll('<', '\\u003c'))
}

export async function messageCommand(input: MessageInputs, args: string[]) {
  const json = args.at(-1) === '--json'
  const ids = json ? args.slice(0, -1) : args
  if (ids.length > 2 || ids.some(id => id.startsWith('--'))) {
    throw new SetupError('Expected messages [message-id [member-id]] [--json].')
  }
  const session = createMessageSession(input)
  if (ids.length || json) {
    const plan = session.preview(ids[0] ?? session.messages[0].id, ids[1] ?? session.profiles[0])
    if (!plan.visible) throw new SetupError('Message is hidden for this sample member.')
    if (json) return JSON.stringify({ offline: true, ...plan }, null, 2)
    return [
      'Offline message · #' + plan.channelName + (plan.threadId ? ' / ' + plan.threadId : '') + ' · ' + plan.memberId,
      plan.welcomeDisabled && 'Welcome disabled in bot.json. Template preview only.',
      plan.payload.content,
      ...plan.payload.embeds.flatMap(e => [e.author?.name, e.title, e.description,
        ...(e.fields ?? []).map(f => f.name + '\n' + f.value), e.footer?.text]),
      ...plan.actions.map(button => '[ ' + button.label + ' ]' + (button.disabled ? ' · Verification disabled in bot.json' : '')),
      ...plan.checks.map(check => (check.allowed ? 'PASS' : 'BLOCKED') + ' · ' + check.name + ' · ' + check.reason),
      plan.wouldUnarchive && 'Replying would reopen this thread.',
    ].filter(Boolean).join('\n')
  }
  const lines = ['Offline message checks · No Discord writes']
  for (const message of session.messages) {
    const plan = session.preview(message.id, session.profiles[0])
    for (const member of session.profiles.slice(1)) session.preview(message.id, member)
    lines.push(message.id + ' · ' + (plan.canPost ? 'Posting allowed' : 'Posting blocked')
      + (plan.wouldUnarchive ? ' · Would reopen thread' : ''))
  }
  const html = await buildMessagePage(input)
  mkdirSync(new URL('.local/', repoRoot), { recursive: true })
  writeFileSync(new URL('.local/messages.html', repoRoot), html)
  lines.push('Open .local/messages.html to try the sample interactions.')
  return lines.join('\n')
}
