import { SetupError, type SelfRoleContext, type Extensions, type BotAdministration, type BotConfig, type Config } from '@reaperdxni/discord-core'
import { auditPermissions, type PermissionFixture } from '@reaperdxni/discord-core/permissions'
import { updateDestinations, type TriageCriteria, practiceParticipants, practiceProfiles } from '@reaperdxni/discord-community'
import type { Casebook } from '@reaperdxni/discord-moderation'
import { practiceSession } from './practice-session.ts'

export type PracticeBot = { config: BotConfig, administration: BotAdministration, extensions?: Extensions, criteria?: TriageCriteria,
  notificationRoles?: Pick<SelfRoleContext, 'config' | 'verificationRoleId' | 'threads'> }

// Legacy exercises predate the optional project marker.
const legacy: BotAdministration = { staffRoleIds: ['role-cc-team', 'role-cc-moderator'], testerRoleId: 'role-cc-tester' }

export function isOperatorRole(id: string, administration = legacy) {
  return administration.staffRoleIds.includes(id)
}

export function communityProfiles(config: Config, fixture: PermissionFixture, administration = legacy) {
  const report = auditPermissions(config, fixture)
  const protectedMembers = new Set(report.members.filter(person => person.bypass).map(person => person.id))
  return practiceProfiles(fixture, administration, protectedMembers)
}

export function createPractice(config: Config, fixture: PermissionFixture, source?: string, bot?: PracticeBot) {
  const administration = bot?.administration ?? legacy
  const profiles = communityProfiles(config, fixture, administration)
  const roleContext = bot?.notificationRoles && {
    ...bot.notificationRoles, layout: config, permissions: fixture, administration,
  }
  const updateContext = { ...bot?.notificationRoles, layout: config, permissions: fixture, administration }
  const session = practiceSession(config.server.name, profiles, source, bot?.config.modules, bot?.extensions, bot?.criteria,
    new Set(fixture.roles.map(role => role.id)), roleContext, updateContext)
  const { cases } = session
  function currentFixture() {
    const members = fixture.members.map(member => ({ ...member, timedOut: cases.muted(member.id) }))
    return { ...fixture, members }
  }
  function access(layout: Config) {
    return auditPermissions(layout, currentFixture()).members.map(member => ({
      id: member.id,
      posting: member.channels.filter(channel => channel.permissions.SendMessages?.allowed).length,
      voice: member.channels.filter(channel => channel.permissions.Connect?.allowed).length,
    }))
  }
  function updateRoleLayout(layout: Config) {
    // Bind before checking access. A failed check must never leave the old
    // policy available to another profile or confirmation.
    updateContext.layout = layout
    if (roleContext) roleContext.layout = layout
  }
  return { profiles, ...session, updateContext, access, updateRoleLayout }
}

// Both demos exercise the same commands. Small fixtures may have only one member.
type DemoCases = Pick<Casebook, 'issue' | 'report' | 'claim' | 'investigate' | 'resolve' | 'appeal' | 'reviewAppeal'>
export function rehearseWarning(cases: DemoCases, profiles: ReturnType<typeof communityProfiles>, staff: string, target: string) {
  const reporter = profiles.find(p => p.id !== target && !p.staff && !p.timedOut)
  const warning = { type: 'warning', reason: 'Please keep event announcements in one thread.' } as const
  if (!reporter) return cases.issue(staff, target, warning)
  const id = cases.report(reporter.id, target, 'Repeated event announcements')
  cases.claim(staff, id)
  cases.investigate(staff, id, 'Checked the event threads.')
  cases.resolve(staff, id, warning)
  cases.appeal(target, id, 'The schedule changed.')
  cases.reviewAppeal(staff, id, { type: 'upheld', reason: 'Please edit the original announcement for schedule changes.' })
  return id
}

export function practicePreview(config: Config, fixture: PermissionFixture, args: string[], bot?: PracticeBot) {
  if (args.length) throw new SetupError('Expected practice without arguments.')
  const session = createPractice(config, fixture, undefined, bot)
  const { profiles, cases, tickets, access, activities } = session
  const lines = ['Offline practice · Synthetic members only']
  const modules = bot?.config.modules
  const exercises = ['events', 'polls', 'tickets', 'moderation'] as const
  const enabled = (id: typeof exercises[number]) => !modules || modules[id]
  for (const id of exercises) if (!enabled(id)) lines.push(id + ' · Disabled')
  if (session.selfRolesEnabled) {
    const actor = profiles.find(profile => !profile.staff && !profile.timedOut)?.id
    const service = session.selfRoles
    const options = actor && service ? service.current(actor).panels.flatMap(panel => panel.roles) : []
    const choice = options.find(option => option.allowed && !option.selected)
    if (actor && service && choice) {
      const preview = service.preview(actor, choice.roleId, 'add')
      const added = service.add(actor, choice.roleId, preview.revision)
      service.remove(actor, choice.roleId, added.revision)
      lines.push('Notification roles · Previewed, added and removed a notification role.')
    } else lines.push('Notification roles · ' + (options[0]?.reason ?? 'Check panels and eligible profiles.'))
  }
  if (session.updatesEnabled && session.updates) {
    const actor = profiles.find(profile => profile.staff && !profile.timedOut)?.id
    const target = updateDestinations(session.updateContext)[0]
    if (actor && target) {
      const service = session.updates
      const id = service.create(actor, {
        kind: 'Announcement', title: 'Market day', body: 'Fictional orchard news.', channelId: target.id,
      })
      const { delivery } = service.preview(actor, id)
      if (delivery.canPost) {
        service.review(actor, id, 1)
        service.publish(actor, id, 2)
        lines.push('Updates · Reviewed and published in the exercise only.')
      } else lines.push('Updates · ' + delivery.reason)
    } else lines.push('Updates · Check staff profiles and public destinations.')
  }
  if (!session.giveawaysEnabled && !session.suggestionsEnabled && !exercises.some(enabled)) return lines.join('\n')

  const { staff, member, target: moderationTarget } = practiceParticipants(profiles)
  if (!staff) throw new SetupError('Add an active sample moderator to the permission fixture.')
  const target = (enabled('moderation') ? moderationTarget : member)?.id
  if (!target) throw new SetupError('Add an eligible sample member to the permission fixture.')

  if (session.giveawaysEnabled) {
    const { giveaways } = session
    const id = giveaways.create(staff.id, {
      title: 'Harvest festival', prize: 'Fictional seed pack', startsAt: 1, endsAt: 2, winnerCount: 1,
    })
    giveaways.schedule(staff.id, id, 1)
    cases.advance(staff.id, 1)
    giveaways.activate(staff.id, id, 2)
    giveaways.enter(target, id, 0)
    cases.advance(staff.id, 1)
    giveaways.end(staff.id, id, 4)
    giveaways.draw(staff.id, id, 5)
    const [result] = giveaways.list(target)
    if (!result.won || !result.announcement) throw new SetupError('Giveaway draw check failed.')
    lines.push(result.label + ' · ' + result.announcement)
  }
  if (session.suggestionsEnabled) {
    const { suggestions } = session
    const id = suggestions.submit(target, {
      title: 'Orchard markers', description: 'Label trees on the map.',
      problem: 'Trees are hard to find.', improvement: 'Show a fruit icon.',
    })
    if (suggestions.published(target).length) throw new SetupError('Suggestion visibility check failed.')
    suggestions.transition(staff.id, id, 1, 'Published', 'Share this idea with players.')
    suggestions.vote(target, id, 1, 0, 'down')
    suggestions.vote(target, id, 1, 1, 'up')
    const [idea] = suggestions.published(target)
    if (idea.upvotes !== 1 || idea.downvotes !== 0) throw new SetupError('Suggestion voting check failed.')
    lines.push(idea.label + ' · Private review → Published · 1 changed vote')
  }
  if (enabled('events')) {
    const event = activities.schedule(staff.id, { title: 'Weekend session', startsIn: 10, capacity: 1 })
    activities.register(target, event)
  }
  if (enabled('polls')) {
    const poll = activities.ask(staff.id, { question: 'Choose a map', options: ['Forest', 'Coast'], closesIn: 10 })
    activities.vote(target, poll, 0)
  }
  if (enabled('tickets')) {
    const id = tickets.open(target, { category: 'Support', subject: 'Finding events', message: 'Where are events listed?' })
    tickets.act(staff.id, id, { type: 'claim' })
    tickets.act(staff.id, id, { type: 'reply', message: 'Check the events channel.' })
    tickets.act(staff.id, id, { type: 'close', message: 'Question answered.' })
    const log = tickets.transcript(target, id)
    if (!log.closed) throw new SetupError('Ticket check failed.')
    lines.push('Ticket #' + id + ' · ' + log.history.map(entry => entry.type).join(' → '))
  }

  if (enabled('moderation')) {
    const count = () => access(config).find(member => member.id === target)!.posting
    const before = count()
    const warning = rehearseWarning(cases, profiles, staff.id, target)
    cases.revoke(staff.id, warning, 'Exercise complete')
    const [review] = cases.search(staff.id, { member: target, type: 'warning', status: 'revoked' })
    lines.push('Case #' + warning + ' · ' + review.events.map(event => event.type).join(' → '))
    cases.issue(staff.id, target, { type: 'timeout', minutes: 10, reason: 'Sample timeout' })
    const during = count()
    cases.advance(staff.id, 10)
    const after = count()
    if (during || before !== after || cases.muted(target)) throw new SetupError('Moderation check failed.')
    lines.push('Cases · ' + cases.history(staff.id).map(entry => entry.type + ' ' + entry.status).join(', '),
      'Channels with posting access before, during and after timeout · ' + [before, during, after].join(' → '))
  } else if (enabled('events') || enabled('polls')) {
    cases.advance(staff.id, 10)
  }
  if (enabled('events')) {
    const [signup] = activities.events(target)
    if (signup?.status !== 'Started' || signup.attending !== 1) throw new SetupError('Event check failed.')
    lines.push('Event started · 1 registration')
  }
  if (enabled('polls')) {
    const [ballot] = activities.polls(target)
    if (!ballot?.closed || ballot.total !== 1) throw new SetupError('Poll check failed.')
    lines.push('Poll closed · 1 vote')
  }
  return lines.join('\n')
}
