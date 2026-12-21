import { z } from 'zod'

const name = z.string().min(1).max(100).regex(/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u)
  .refine(value => value === value.trim())
const channels = {
  name,
  text: z.array(z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(100)).default([]),
  voice: z.array(name).default([]),
}
const category = z.discriminatedUnion('access', [
  z.strictObject({ ...channels, access: z.literal('standard') }),
  z.strictObject({
    ...channels,
    access: z.enum(['announcements', 'private']),
    roles: z.array(name).min(1),
  }),
])

export const legacySchema = z.strictObject({
  roles: z.array(name),
  categories: z.array(category).min(1),
}).superRefine(({ roles, categories }, ctx) => {
  function check(condition: boolean, message: string) {
    if (!condition) ctx.addIssue({ code: 'custom', message })
  }
  function unique(names: string[]) {
    check(new Set(names.map(n => n.toLowerCase())).size === names.length,
      'Names must be unique within each list of roles, categories or channels.')
  }
  unique(roles)
  unique(categories.map(c => c.name))
  for (const c of categories) {
    const names = [...c.text, ...c.voice]
    unique(names)
    check(names.length > 0 && names.length <= 50, 'Each category must contain 1 to 50 channels.')
    if (c.access !== 'standard') {
      unique(c.roles)
      for (const role of c.roles) check(roles.includes(role), 'Unknown role reference.')
    }
    check(c.access !== 'announcements' || !c.voice.length,
      'Announcement categories only support text channels.')
  }
})

type Legacy = z.infer<typeof legacySchema>

// Allocate keys once during migration. V1 edits always keep the stored IDs.
export function migrateLegacy(input: Legacy, serverName: string) {
  const keys = new Set<string>()
  function key(prefix: string, name: string) {
    const stem = (prefix + '-' + name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')).slice(0, 58)
    let id = stem
    for (let n = 2; keys.has(id); n++) id = stem + '-' + n
    keys.add(id)
    return id
  }
  const roles = input.roles.map(name => ({ id: key('role', name), name }))
  const ids = new Map(roles.map(role => [role.name, role.id]))
  return {
    version: 1,
    server: { name: serverName, description: '' },
    roles,
    categories: input.categories.map(c => ({
      id: key('category', c.name), name: c.name, access: c.access,
      roles: c.access === 'standard' ? [] : c.roles.map(role => ids.get(role)!),
      channels: (['text', 'voice'] as const).flatMap(type =>
        c[type].map(name => ({ id: key('channel', name), name, type }))),
    })),
  }
}
