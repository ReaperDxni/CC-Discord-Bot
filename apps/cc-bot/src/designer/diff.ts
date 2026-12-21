import type { Config } from '@reaperdxni/discord-core'

function resources(config: Config) {
  const items = new Map<string, { label: string, parent?: string, details?: string }>()
  for (const role of config.roles) items.set(role.id, { label: 'Role · ' + role.name })
  for (const category of config.categories) {
    items.set(category.id, {
      label: 'Category · ' + category.name,
      details: category.access + ' ' + JSON.stringify(category.roles),
    })
    for (const { id, name, type, ...settings } of category.channels) {
      items.set(id, { label: type + ' · ' + name, parent: category.id, details: JSON.stringify(settings) })
    }
  }
  return items
}

export function changes(base: Config, draft: Config) {
  const lines: string[] = []
  const before = resources(base)
  const after = resources(draft)
  if (JSON.stringify(base.server) !== JSON.stringify(draft.server)) {
    lines.push('~ Server · ' + JSON.stringify(base.server) + ' → ' + JSON.stringify(draft.server))
  }
  function order(label: string, oldList: { id: string }[], newList: { id: string }[]) {
    const oldIds = oldList.map(item => item.id)
    const newIds = newList.map(item => item.id)
    const shared = newIds.filter(id => oldIds.includes(id))
    if (oldIds.filter(id => newIds.includes(id)).some((id, i) => shared[i] !== id)) {
      lines.push('↕ ' + label + ' · ' + newIds.join(' → '))
    }
  }
  order('Roles', base.roles, draft.roles)
  order('Categories', base.categories, draft.categories)
  for (const category of draft.categories) {
    const previous = base.categories.find(c => c.id === category.id)
    if (previous) order(category.name, previous.channels, category.channels)
  }
  for (const [id, item] of before) {
    if (!after.has(id)) lines.push('- ' + item.label + ' [' + id + ']')
  }
  for (const [id, item] of after) {
    const old = before.get(id)
    if (!old) {
      lines.push('+ ' + item.label + ' [' + id + ']' + (item.parent ? ' in ' + item.parent : ''))
      continue
    }
    if (old.label !== item.label) lines.push('~ ' + old.label + ' → ' + item.label + ' [' + id + ']')
    if (old.parent !== item.parent) lines.push('↪ ' + id + ' · ' + (old.parent ?? 'root') + ' → ' + (item.parent ?? 'root'))
    if (old.details !== item.details) lines.push('~ ' + id + ' · ' + (old.details ?? '') + ' → ' + (item.details ?? ''))
  }
  return lines
}
