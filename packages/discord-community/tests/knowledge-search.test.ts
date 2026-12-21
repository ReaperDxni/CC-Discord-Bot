import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseExtensions } from '@reaperdxni/discord-core'
import { createKnowledgeBase, type KnowledgeInput, type PublishedArticle } from '../src/knowledge.ts'
import { searchKnowledge, type KnowledgeQuery } from '../src/knowledge-search.ts'

const article: KnowledgeInput = {
  kind: 'Troubleshooting guide', title: 'Restore a missing map',
  body: 'Open the journal, then select the compass.', category: 'Exploration',
  tags: ['navigation', 'waypoint'], affectedVersions: [],
}

function entry(id: number, patch: Partial<KnowledgeInput> = {}): PublishedArticle {
  return { ...article, ...patch, id, revision: 1, rating: null }
}

function ids(articles: PublishedArticle[], input: KnowledgeQuery, limit?: number) {
  return searchKnowledge(articles, input, limit).map(result => result.article.id)
}

test('standalone search normalizes Unicode, accents, case, punctuation and whitespace', () => {
  const articles = [entry(1, { title: 'Café — Mini-map', tags: ['Co-op', '地図'] })]
  for (const query of ['CAFE', 'cafe\u0301!', 'ＭＡＰ', ' mini /  map? ', 'CO-OP', '地図', 'JOURNAL\n']) {
    assert.deepEqual(ids(articles, query), [1])
    assert.deepEqual(ids(articles, { query }), [1])
  }
  assert.deepEqual(ids(articles, 'maple'), [])
  assert.deepEqual(ids(articles, 'ourn'), [])
})

test('short, specific questions and diagnostic codes remain searchable', () => {
  const articles = [
    entry(1, { title: 'Reset UI scaling' }),
    entry(2, { title: 'E7: connection refused' }),
    entry(3, { title: 'Error 404 when joining' }),
  ]
  assert.deepEqual(ids(articles, 'UI?'), [1])
  assert.deepEqual(ids(articles, 'Error E7'), [2])
  assert.deepEqual(ids(articles, '404'), [3])
  assert.deepEqual(ids([entry(4)], 'How do I restore my map?'), [4])
})

test('empty, vague and unrelated requests have no suggestions even with matching context', () => {
  const articles = [entry(1, { title: 'Help! Game not working', affectedVersions: ['1.2'] })]
  for (const query of [
    '', ' \n ', '…!?', '😕', 'a', '1.2', 'v1.2', 'Game bug', 'Something is wrong!',
    'HELP!!!', 'It’s not working', "I don't know", 'the game won’t work', 'How do I fix this?',
    'How do I harvest a pumpkin?', 'A strange compass error while building a bridge',
  ]) assert.deepEqual(ids(articles, { query, category: 'Exploration', version: '1.2' }), [])
  assert.deepEqual(ids([], 'journal'), [])
  assert.deepEqual(ids(articles, { subject: '', message: '', category: 'Exploration' }), [])
})

test('a title outranks a tag which outranks a repeated body match', () => {
  const articles = [
    entry(1, { body: 'Map '.repeat(500) }),
    entry(2, { title: 'Directions', tags: ['map'] }),
    entry(3, { title: 'Directions', body: 'Map '.repeat(500) }),
  ]
  assert.deepEqual(ids(articles, 'map'), [1, 2, 3])
  assert.deepEqual(ids(articles, 'map map map MAP'), [1, 2, 3])
  assert.deepEqual(searchKnowledge(articles, 'map').map(hit => hit.explanation), [
    'Matches the title.', 'Matches the tags.', 'Matches the body.',
  ])
})

test('common ticket phrases and incidental instructions do not imply a matching topic', () => {
  const articles = [entry(1, { title: 'Game keeps freezing after the latest patch', tags: ['Common issues'] })]
  for (const query of ['It keeps happening', 'issues', 'Open game', 'Select', 'Anyone still having issues?']) {
    assert.deepEqual(ids(articles, query), [])
  }
  assert.deepEqual(ids(articles, 'Game keeps freezing'), [1])
  assert.deepEqual(ids(articles, 'Open the journal'), [1])
})

test('ticket subject is weighted above details and additional terms improve relevance', () => {
  const articles = [
    entry(1, { title: 'Sorrel identification', tags: [] }),
    entry(2, { title: 'Harvest tips', tags: [] }),
    entry(3, { title: 'Harvest tips', tags: ['sorrel'] }),
  ]
  const subject = 'Harvest'
  const description = 'I need help with sorrel.'
  assert.deepEqual(ids(articles, { subject, description }), [3, 2, 1])
  assert.deepEqual(ids(articles, { subject, message: description, category: 'Support' }), [3, 2, 1])
  assert.deepEqual(ids(articles, { subject: '', description: 'sorrel' }), [1, 3])
  assert.deepEqual(ids(articles, { subject: 'sorrel', description: '' }), [1, 3])
})

test('explicit releases and category rank matches without admitting conflicting versions', () => {
  const articles = [
    entry(1, { category: 'Basics' }),
    entry(2, { affectedVersions: ['1.20'] }),
    entry(3, { affectedVersions: ['1.2', '1.1'], category: 'Basics' }),
    entry(4, { affectedVersions: ['V1.2'] }),
    entry(5, { affectedVersions: ['1.2-beta.1'] }),
  ]
  const input = { query: 'map', version: ' v1.2 ', category: 'EXPLORATION' }
  assert.deepEqual(ids(articles, input), [4, 3, 1])
  assert.equal(searchKnowledge(articles, input)[0].explanation, 'Matches the title, affected version and category.')
  assert.deepEqual(ids(articles, { query: 'map', version: '9.0' }), [1])
  assert.deepEqual(ids(articles, { query: 'map', category: 'BASICS' }), [1, 3, 2, 4, 5])
  assert.deepEqual(ids(articles, { subject: 'Map', description: 'Game version v1.2.' }), [3, 4, 1])
  assert.deepEqual(ids(articles, 'Map 1.2-beta.1'), [5, 1])
  assert.deepEqual(ids(articles, { query: 'Map 1.2', version: '1.20' }), [2, 1])
  assert.deepEqual(ids(articles, 'Map 1.2 to 1.20'), [1, 2, 3, 4, 5])
})

test('ordinary decimal measurements do not suppress a published ticket recommendation', () => {
  const kb = createKnowledgeBase([{ id: 'manager', staff: true }, { id: 'player', staff: false }],
    () => false, () => 1, { ...parseExtensions(), knowledgeBase: true })
  const subject = 'Map disappeared'
  const id = kb.create('manager', { ...article, title: subject, affectedVersions: ['1.0'] })
  kb.publish('manager', id, 1)
  kb.revise('manager', id, 1, { ...article, title: subject, body: 'Private draft', affectedVersions: ['2.5'] })
  const search = (message: string) => searchKnowledge(kb.published('player'), { subject, message })
  const expected = search('After about two hours of play')
  assert.deepEqual(expected.map(hit => [hit.article.id, hit.explanation]), [[id, 'Matches the title.']])
  assert.deepEqual(expected[0].article, entry(id, { title: subject, affectedVersions: ['1.0'] }))
  for (const message of [
    'After about 2.5 hours of play', 'After downloading 1.5 GB', 'RAM usage reached 1.5GiB',
    'After a 2.5-hour session', 'After the patch 2.5 hours ago', 'At 3.75 km from spawn',
    'After the update 1.5 GB was free', 'After the update 2.5-hour sessions started crashing',
    'At 87.5% progress', 'Zoom is 1.0', 'The reading was 2.5.', 'At coordinates 1.5, 2.5',
    'After the update 2.5 weeks ago', 'Since the patch 2.5 months ago',
    'After installing the new version 2.5 hours ago', 'After the update 2.5-3.5 minutes pass',
    'After the update 2.5 in-game hours pass', 'After the patch 2.5–3 hours of play',
    'After the update 2.5 gigabytes were free', 'After the patch 2.5 metres from spawn',
    'After the update 2.5 percent loaded', 'After the update 2.5× zoom fails',
    'Since the update 2.5-week seasons freeze', 'After the update 2.5 to 3.5 seconds pass',
    'After installing the new version 4.5 tiles from spawn',
    'After the update 1.5 tiles from spawn', 'After installing the new version 1.5–2.5 tiles from spawn',
  ]) assert.deepEqual(search(message), expected, message)
})

test('compact and spaced measurement ranges keep the same recommendations', () => {
  const articles = [entry(1), entry(2, { affectedVersions: ['1.20'] }), entry(3, { affectedVersions: ['2.5'] })]
  const search = (message: string) => searchKnowledge(articles, { subject: 'Map missing', message })
  const expected = search('After the update')
  assert.deepEqual(expected.map(hit => hit.article.id), [1, 2, 3])
  for (const separator of ['–', '—', '-', ' to ']) {
    for (const amount of ['3.5 GB', '3.5GB', '3GB', '3.5GiB']) {
      const message = 'After the update 2.5' + separator + amount + ' free'
      assert.deepEqual(search(message), expected, message)
    }
  }
})

test('a version label before game objects filters releases unless the form specifies another version', () => {
  const articles = [entry(1), entry(2, { affectedVersions: ['1.2'] }), entry(3, { affectedVersions: ['1.20'] })]
  const subject = 'Map missing'
  for (const message of [
    'In game version 1.2 tiles above water are invisible', 'Game version 1.2 pixels below trees flicker',
    'Since version 1.2 tiles disappear', 'Game version 1.2 tiles disappear',
    'Game version: 1.2 tiles disappear', 'Version 1.2 pixels flicker',
  ]) {
    assert.deepEqual(ids(articles, { subject, message }), [2, 1], message)
    assert.deepEqual(ids(articles, { subject, message, version: '1.20' }), [3, 1], message)
  }
})

test('release ranges do not select either endpoint but allow an explicit version filter', () => {
  const articles = [entry(1), entry(2, { affectedVersions: ['1.2'] }), entry(3, { affectedVersions: ['1.20'] })]
  const subject = 'Map missing'
  for (const separator of ['–', '—', '-', ' to ', ' vs. ', ' → ']) {
    const message = 'Patch 1.2' + separator + '1.20'
    assert.deepEqual(ids(articles, { subject, message }), [1, 2, 3], message)
    assert.deepEqual(ids(articles, { subject, message, version: '1.20' }), [3, 1], message)
  }
})

test('measurement context cannot introduce a second release or hide a real conflict', () => {
  const articles = [entry(1), entry(2, { affectedVersions: ['1.2'] }), entry(3, { affectedVersions: ['1.20'] })]
  const subject = 'Map missing'
  for (const message of [
    'Game version 1.2 after the patch 2.5 weeks ago', 'On v1.2 and 2.5 gigabytes free',
    'After the update 1.5 tiles from spawn on build 1.2', 'Patch 1.2 uses 2.5 GB',
    'Release 1.2 crashes at 2.5 percent', 'After the patch 2.5 in-game days pass on ver. 1.2',
    'On game version 1.2 FPS drops in caves', 'Game version: 1.2 FPS drops in the orchard', 'Patch 1.2 blocks map loading',
  ]) {
    const matches = searchKnowledge(articles, { subject, message })
    assert.deepEqual(matches.map(hit => hit.article.id), [2, 1], message)
    assert.equal(matches[0].explanation, 'Matches the title and affected version.')
  }
  const conflict = { subject, message: 'Game version 2.5 after the update 1.5 weeks ago' }
  assert.deepEqual(ids(articles, conflict), [1])
  assert.deepEqual(ids(articles, { ...conflict, version: 'v1.20' }), [3, 1])
  assert.deepEqual(ids(articles, { subject, message: 'Updated from version 1.2 to 1.20 after 2.5 hours' }), [1, 2, 3])
  for (const range of ['v1.2-1.20', 'v1.2.3-1.2.4', 'v1.2-v1.3']) {
    assert.deepEqual(ids(articles, { subject, message: 'Affected versions ' + range }), [1, 2, 3])
  }
  assert.deepEqual(ids(articles, { subject, message: 'Map zoom changed from 1.2 to 1.20' }), [1, 2, 3])
})

test('only clear inline releases affect ranking and an explicit filter always takes precedence', () => {
  const articles = [entry(3, { affectedVersions: ['2.5'] }), entry(2, { affectedVersions: ['1.0'] }), entry(1)]
  const subject = 'Map disappeared'
  for (const description of ['Game version: 1.0', 'V1.0 after 2.5 hours', 'Patch 1.0 uses 1.5 GB', 'Build 1.0']) {
    const matches = searchKnowledge(articles, { subject, description })
    assert.deepEqual(matches.map(hit => hit.article.id), [2, 1], description)
    assert.equal(matches[0].explanation, 'Matches the title and affected version.')
  }
  assert.deepEqual(ids(articles, { subject, message: 'Version 2.5', version: '1.0' }), [2, 1])
  assert.deepEqual(ids(articles, { subject, message: 'Game version 3.0 after 2.5 hours' }), [1])
  assert.deepEqual(ids(articles, { subject: 'Map v1.0', message: 'Now using version 2.5' }), [1, 2, 3])
  assert.deepEqual(ids(articles, 'Map after upgrading from version 1.0 to 2.5'), [1, 2, 3])
  assert.deepEqual(ids(articles, 'Map on v1.0 and 2.5'), [1, 2, 3])
  assert.deepEqual(ids(articles, 'Map on v1.0 and 2.5 GB free'), [2, 1])
  assert.deepEqual(ids(articles, 'Map 2.5'), [1, 2, 3])
  assert.deepEqual(ids(articles, 'Map 2.5.1'), [1])
})

test('numeric ID breaks ties independently of source order, personal ratings and limits', () => {
  const articles = Array.from({ length: 14 }, (_, i) => entry(i + 1)).reverse()
  articles[0].rating = 'helpful'
  articles.at(-1)!.rating = 'unhelpful'
  assert.deepEqual(ids(articles, 'map'), [1, 2, 3, 4, 5])
  assert.deepEqual(ids(articles, 'map', 2), [1, 2])
  assert.deepEqual(ids(articles, 'map', 100), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.deepEqual(searchKnowledge(articles, 'map'), searchKnowledge(articles.toReversed(), 'map'))
  assert.equal(articles[0].id, 14)
  for (const limit of [0, -1, 0.9, NaN, Infinity]) assert.deepEqual(ids(articles, 'map', limit), [])
})

test('only the authorized, current publication is searchable through draft changes and recovery', () => {
  const kb = createKnowledgeBase([{ id: 'manager', staff: true }, { id: 'player', staff: false }],
    () => false, () => 1, { ...parseExtensions(), knowledgeBase: true })
  const id = kb.create('manager', article)
  const search = (text: string) => searchKnowledge(kb.published('player'), text)
  assert.deepEqual(search('map'), [])
  kb.publish('manager', id, 1)
  kb.rate('player', id, 1, 'helpful')
  kb.revise('manager', id, 1, { ...article, title: 'Unreleased storage', tags: ['private-draft'] })
  kb.create('manager', { ...article, title: 'Confidential inventory guide' })
  for (const query of ['unreleased', 'storage', 'private', 'inventory', 'manager']) {
    assert.deepEqual(search(query), [])
  }
  assert.deepEqual(search('map')[0].article, { ...entry(id), rating: 'helpful' })
  kb.publish('manager', id, 2)
  kb.recover('manager', id, 2, 1)
  assert.deepEqual(search('map'), [])
  assert.equal(search('storage')[0].article.revision, 2)
  kb.publish('manager', id, 3)
  assert.equal(search('map')[0].article.revision, 3)
  assert.deepEqual(search('storage'), [])
})

test('malformed requests, transcripts and staff views are excluded, with no ticket text in results', () => {
  const ticket = { subject: 'Map', description: 'Confidential details about a waypoint and compass.' }
  const articles = [entry(1)]
  const matches = searchKnowledge(articles, ticket)
  assert.equal(matches[0].explanation, 'Matches the title, tags and body.')
  assert.ok(!JSON.stringify(matches).includes('Confidential'))
  matches[0].article.tags.pop()
  assert.deepEqual(articles[0].tags, ['navigation', 'waypoint'])
  const transcript = { ...ticket, history: [{ actor: 'staff' }], requester: 'player' }
  assert.deepEqual(searchKnowledge(articles, transcript), [])
  const staffView = { ...entry(2), author: 'staff', publication: null, body: 'Hidden draft' }
  assert.deepEqual(ids([...articles, staffView], 'map'), [1])
  assert.deepEqual(ids([staffView], 'Hidden draft'), [])
  for (const invalid of [{ query: 5 }, { query: 'map', version: 1 }, { subject: 'map' }, null, 'map '.repeat(2000)]) {
    assert.deepEqual(searchKnowledge(articles, invalid as KnowledgeQuery), [])
  }
})
