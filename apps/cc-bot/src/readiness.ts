import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SetupError } from '@reaperdxni/discord-core'
import { bindingLimit, parseBindings, snowflake } from '@reaperdxni/discord-core/observation'
import {
  evaluateReadiness, serializeReadinessReport, type DraftRequirement, type ReadinessReport, type ReadinessRequirement,
} from '@reaperdxni/discord-core/readiness'
import { onboardingChannels } from '@reaperdxni/discord-community'
import { loadBotRuntime } from './bot.ts'
import { loadCommunity } from './community.ts'
import { loadConfig, repoRoot } from './config.ts'
import { loadMessageCatalog } from './messages/command.ts'
import { authorizedReader, directory, label, loadLocal } from './observations.ts'

function destinations() {
  const { welcome, verification } = loadCommunity()
  const catalog = loadMessageCatalog(true)
  const templates = new Map(catalog?.templates.map(t => [t.id, t]))
  const drafts: DraftRequirement[] = []
  let rulesEmbed = false
  for (const draft of catalog?.messages ?? []) {
    const template = templates.get(draft.templateId)!
    const embed = Boolean(template.embeds?.length)
    if (embed && template.buttons?.some(button => button.action === 'verify')) rulesEmbed = true
    drafts.push({
      draftId: draft.id, resourceId: draft.channelId,
      permissions: [
        draft.threadId ? 'SendMessagesInThreads' : 'SendMessages',
        ...(embed ? ['EmbedLinks' as const] : []),
      ],
    })
  }
  const requirements: ReadinessRequirement[] = onboardingChannels({ version: 1, welcome }).map(resourceId => ({
    moduleId: 'welcome', resourceId, kind: 'channel',
    permissions: resourceId === welcome.channelId ? ['SendMessages'] : ['ReadMessageHistory'],
  }))
  if (verification) {
    requirements.push({
      moduleId: 'verification', resourceId: verification.rulesChannelId, kind: 'channel',
      permissions: ['ReadMessageHistory', 'SendMessages', ...(rulesEmbed ? ['EmbedLinks' as const] : [])],
    }, { moduleId: 'verification', resourceId: verification.roleId, kind: 'assignRole' })
  }
  return { requirements, drafts }
}

function summary(report: ReadinessReport, filename: string) {
  const lines = [
    'Read-only Discord readiness · ' + report.capturedAt,
    'Guild ' + report.name + ' (' + report.guildId + ') · Bot ' + report.bot.username + ' (' + report.bot.id + ')',
  ]
  function blockers(checks: ReadinessReport['bindingBlockers']) {
    for (const row of checks) {
      if (row.code !== 'passed') lines.push('  ' + [row.target, row.requirement, row.code, row.remediation].join(' · '))
    }
  }
  blockers(report.bindingBlockers)
  for (const item of [...report.modules, ...report.drafts.map(draft => ({ ...draft, id: 'Draft ' + draft.id }))]) {
    lines.push(item.id + ' · ' + item.status)
    blockers(item.checks)
  }
  lines.push('Private report saved to observations/' + filename)
  const blocked = report.bindingBlockers.length || [...report.modules, ...report.drafts].some(item => item.status === 'blocked')
  return { output: lines.join('\n'), exitCode: blocked ? 2 : 0 }
}

export async function readinessCommand(args: string[]) {
  const [id, links, name] = args
  if (args.length !== 3 || !snowflake.safeParse(id).success || !label.test(links) || !label.test(name)) {
    throw new SetupError('Expected readiness <authorized-guild-id> <bindings-name> <report-name>.')
  }
  const root = fileURLToPath(repoRoot)
  const bindings = parseBindings(loadLocal(root, links + '.bindings.json', bindingLimit))
  if (bindings.guildId !== id) throw new SetupError('Bindings must belong to the selected Discord server.')
  const filename = name + '.readiness.json'
  const path = join(directory(root), filename)
  if (existsSync(path)) throw new SetupError('Readiness report already exists. Choose a new name.')
  const runtime = loadBotRuntime()
  if (!runtime) throw new SetupError('Enable Bot Management before checking Discord readiness.')
  const layout = loadConfig()
  const { requirements, drafts } = destinations()

  const reader = await authorizedReader(id)
  const { readReadinessSource } = await import('@reaperdxni/discord-core/observe')
  const source = await readReadinessSource(reader, id)
  const report = evaluateReadiness(layout, runtime.config, runtime.administration, bindings, source, requirements, drafts)
  const text = serializeReadinessReport(report)
  try {
    writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
  } catch {
    throw new SetupError('Could not save the readiness report. Check permissions and choose an unused name.')
  }
  return summary(report, filename)
}
