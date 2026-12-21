import { z } from 'zod'
import { SetupError } from './errors.ts'
import { legacySchema, migrateLegacy } from './legacy.ts'

const bytes = (text: string) => new TextEncoder().encode(text).length
export const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const text = (max: number, min = 0) => z.string().max(max)
  .refine(value => !/[\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)
    && value.trim().length >= min && (!min || !/[\r\n\t]/.test(value)), 'Invalid text or name.')
export const resource = { id, name: text(100, 1) }
export const channel = z.strictObject({
  ...resource,
  type: z.enum(['text', 'voice', 'announcement', 'forum', 'stage']),
  topic: text(4096).optional(),
  userLimit: z.int().min(0).max(10000).optional(),
  slowmode: z.int().min(0).max(21600).optional(),
  nsfw: z.boolean().optional(),
}).superRefine((ch, ctx) => {
  const audio = ch.type === 'voice' || ch.type === 'stage'
  if (ch.topic !== undefined && (audio || (ch.type !== 'forum' && ch.topic.length > 1024))) {
    ctx.addIssue({ code: 'custom', path: ['topic'], message: 'Topic not supported or too long for this type.' })
  }
  if (ch.userLimit !== undefined && (!audio || (ch.type === 'voice' && ch.userLimit > 99))) {
    ctx.addIssue({ code: 'custom', path: ['userLimit'], message: 'Invalid user limit for this type.' })
  }
})

export const v1Schema = z.strictObject({
  version: z.literal(1),
  server: z.strictObject({ name: text(100, 2), description: text(1000) }),
  roles: z.array(z.strictObject(resource)).max(249),
  categories: z.array(z.strictObject({
    ...resource,
    access: z.enum(['standard', 'private', 'announcements']),
    roles: z.array(id).max(249),
    channels: z.array(channel).max(50),
  })).max(500),
}).superRefine((config, ctx) => {
  const ids = new Set<string>()
  const roleNames = new Set(['@everyone'])
  const roles = new Set(config.roles.map(role => role.id))
  function check(condition: boolean, path: (string | number)[], message: string) {
    if (!condition) ctx.addIssue({ code: 'custom', path, message })
  }
  function register(id: string, path: (string | number)[]) {
    check(!ids.has(id), [...path, 'id'], 'Duplicate resource ID.')
    ids.add(id)
  }
  config.roles.forEach((role, i) => {
    register(role.id, ['roles', i])
    const name = role.name.trim()
    check(!roleNames.has(name), ['roles', i, 'name'], 'Duplicate or reserved role name.')
    roleNames.add(name)
  })
  let total = config.categories.length
  config.categories.forEach((category, i) => {
    const path = ['categories', i]
    register(category.id, path)
    check(new Set(category.roles).size === category.roles.length, [...path, 'roles'], 'Duplicate role reference.')
    category.roles.forEach((ref, j) => check(roles.has(ref), [...path, 'roles', j], 'Unknown role ID.'))
    total += category.channels.length
    category.channels.forEach((ch, j) => register(ch.id, [...path, 'channels', j]))
  })
  check(total <= 500, ['categories'], 'At most 500 categories and channels combined.')
  check(bytes(JSON.stringify(config)) <= 900000, [], 'Configuration exceeds 900 KB.')
})

export type Config = z.infer<typeof v1Schema>
export type Category = Config['categories'][number]
export type Channel = Category['channels'][number]

function acceptingLegacy(serverName: string) {
  return z.preprocess((input, ctx) => {
    if (!input || typeof input !== 'object' || 'version' in input) return input
    const result = legacySchema.safeParse(input)
    if (result.success) return migrateLegacy(result.data, serverName)
    for (const issue of result.error.issues) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.code === 'unrecognized_keys'
        ? 'Unknown configuration key.' : issue.message })
    }
    return z.NEVER
  }, v1Schema)
}

export const schema = acceptingLegacy('Imported server')

// Scan already validated JSON syntax so escaped and literal forms of a key collide.
function rejectDuplicateKeys(source: string, publicKeys: readonly string[]) {
  const scopes: Set<string>[] = []
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') scopes.push(new Set())
    else if (token === '}') scopes.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1))
      const keys = scopes.at(-1)!
      if (keys.has(key)) {
        // Only identify fields from a trusted schema. Other keys can contain private text.
        throw new SetupError(publicKeys.includes(key) ? 'Duplicate JSON key "' + key + '".' : 'Duplicate JSON key.')
      }
      keys.add(key)
    }
  }
}

export function readJson(source: string, limit: number, message: string, publicKeys: readonly string[] = []): unknown {
  if (bytes(source) > limit) throw new SetupError(message)
  let input: unknown
  try {
    input = JSON.parse(source)
  } catch {
    throw new SetupError('Invalid JSON. Check commas, quotes and brackets.')
  }
  rejectDuplicateKeys(source, publicKeys)
  return input
}

export function parseConfig(source: string, legacyName = 'Imported server'): Config {
  const input = readJson(source, 1500000, 'JSON exceeds 1.5 MB.')
  const result = acceptingLegacy(legacyName).safeParse(input)
  if (result.success) return result.data
  throw new SetupError(result.error.issues.slice(0, 10).map(issue => {
    const reason = issue.code === 'unrecognized_keys' ? 'Unknown configuration key.' : issue.message
    return (issue.path.join('.') || 'root') + ' — ' + reason
  }).join('\n'))
}

export function serialize(config: Config) {
  return JSON.stringify(v1Schema.parse(config), null, 2) + '\n'
}
