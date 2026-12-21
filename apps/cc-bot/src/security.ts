import { SetupError } from '@reaperdxni/discord-core'
import { severities, type Severity } from '@reaperdxni/discord-core/security'
import { auditServer } from '@reaperdxni/discord-community/bot'

export { auditServer }

const usage = 'Expected security [--json] [--fail-on critical|high|medium|low].'

export function securityCommand(report: ReturnType<typeof auditServer>, args: string[]) {
  let json = false
  let threshold: Severity | undefined
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json' && !json) json = true
    else if (args[i] === '--fail-on' && !threshold) {
      const value = args[++i]
      threshold = severities.find(level => level === value)
      if (!threshold) throw new SetupError(usage)
    } else throw new SetupError(usage)
  }
  const { counts, findings, coverage } = report
  const failed = threshold !== undefined && severities.slice(0, severities.indexOf(threshold) + 1)
    .some(level => counts[level] > 0)
  const result = { ...report, threshold: threshold ?? null, failed }
  if (json) return { output: JSON.stringify(result, null, 2), failed }
  const lines = [
    'Offline security audit · Simulated access only',
    coverage.roles + ' roles · ' + coverage.channels + ' channels · ' + coverage.members + ' samples · '
      + coverage.threads + ' thread scenarios · ' + coverage.messages + ' message drafts',
    severities.map(level => counts[level] + ' ' + level).join(' · '),
  ]
  if (threshold) lines.push('Fail on ' + threshold + ' or higher · ' + (failed ? 'FAILED' : 'PASSED'))
  for (const finding of findings) {
    lines.push('', '[' + finding.severity.toUpperCase() + '] ' + finding.code + ' · ' + finding.target,
      '  ' + finding.message, '  Affected · ' + finding.subjects.join(', '), '  ' + finding.recommendation)
  }
  if (!findings.length) lines.push('No findings in the modeled scenarios.')
  return { output: lines.join('\n'), failed }
}
