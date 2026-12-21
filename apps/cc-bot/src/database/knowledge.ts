import type { DatabaseSync } from 'node:sqlite'
import { requireExtensionWrite, SetupError, type Extensions } from '@reaperdxni/discord-core'
import { restoreKnowledgeBase, type KnowledgeBase, type KnowledgeState } from '@reaperdxni/discord-community'
import { runOne, transaction } from './schema.ts'

type Session = {
  profiles: Parameters<typeof restoreKnowledgeBase>[0]
  cases: { muted: (actor: string) => boolean }
}
type Revision = KnowledgeState['articles'][number]['revisions'][number]

// Rebuild one scope in revision order. The shared restore step validates the complete
// history, including recovered content, publication times and feedback, before use.
function load(db: DatabaseSync, scope: string) {
  const articles: KnowledgeState['articles'] = []
  for (const row of db.prepare('SELECT id FROM knowledge_articles WHERE scope=? ORDER BY id').iterate(scope)) {
    articles.push({ id: Number(row.id), revisions: [] })
  }
  const revisions = db.prepare(`SELECT r.*, p.publisher, p.published_at FROM knowledge_revisions r
    LEFT JOIN knowledge_publications p USING (scope, article, revision)
    WHERE r.scope=? ORDER BY r.article, r.revision`)
  for (const row of revisions.iterate(scope)) {
    const article = articles[Number(row.article) - 1]
    if (article?.id !== row.article) throw new SetupError('Inconsistent knowledge article IDs.')
    article.revisions.push({
      revision: Number(row.revision), content: JSON.parse(String(row.content)),
      author: String(row.author), createdAt: Number(row.created_at),
      recoveredFrom: row.recovered_from === null ? null : Number(row.recovered_from),
      publication: row.publisher === null ? null : { by: String(row.publisher), at: Number(row.published_at) },
      feedback: [],
    })
  }
  for (const row of db.prepare('SELECT * FROM knowledge_feedback WHERE scope=?').iterate(scope)) {
    const item = articles[Number(row.article) - 1]?.revisions[Number(row.revision) - 1]
    if (item?.revision !== row.revision || (row.rating !== 'helpful' && row.rating !== 'unhelpful')) {
      throw new SetupError('Inconsistent knowledge feedback.')
    }
    item.feedback.push({ actor: String(row.actor), rating: row.rating, at: Number(row.at) })
  }
  return { version: 1, articles }
}

export function localKnowledge(db: DatabaseSync, scope: string, extensions: Extensions | undefined,
  clock: () => number, state: (at: number) => Session): KnowledgeBase {
  function current(at: number) {
    const { profiles, cases } = state(at)
    return restoreKnowledgeBase(profiles, cases.muted, () => at, extensions, load(db, scope))
  }

  function read<T>(work: (service: KnowledgeBase) => T) {
    return transaction(db, false, () => work(current(clock()).service))
  }

  function write<T>(actor: string, action: 'create' | 'revise' | 'recover' | 'publish' | 'rate',
    work: (base: ReturnType<typeof current>, at: number) => { id: number, result: T }) {
    requireExtensionWrite(extensions, 'knowledgeBase')
    return transaction(db, true, () => {
      const at = clock()
      const { id, result } = work(current(at), at)
      runOne(db, 'INSERT INTO audit(scope,at,actor,action,resource) VALUES (?,?,?,?,?)',
        scope, at, actor, 'knowledge.' + action, id)
      return result
    })
  }

  function append(id: number, item: Revision) {
    runOne(db, `INSERT INTO knowledge_revisions(scope,article,revision,content,author,created_at,recovered_from)
      VALUES (?,?,?,?,?,?,?)`, scope, id, item.revision, JSON.stringify(item.content),
      item.author, item.createdAt, item.recoveredFrom)
  }

  return {
    published: actor => read(service => service.published(actor)),
    manage: actor => read(service => service.manage(actor)),
    history: (actor, id) => read(service => service.history(actor, id)),
    create(actor, input) {
      return write(actor, 'create', ({ service, snapshot }) => {
        const id = service.create(actor, input)
        runOne(db, 'INSERT INTO knowledge_articles(scope,id) VALUES (?,?)', scope, id)
        append(id, snapshot().articles[id - 1].revisions[0])
        return { id, result: id }
      })
    },
    revise(actor, id, expectedRevision, input) {
      return write(actor, 'revise', ({ service, snapshot }) => {
        const result = service.revise(actor, id, expectedRevision, input)
        append(id, snapshot().articles[id - 1].revisions[result - 1])
        return { id, result }
      })
    },
    recover(actor, id, expectedRevision, sourceRevision) {
      return write(actor, 'recover', ({ service, snapshot }) => {
        const result = service.recover(actor, id, expectedRevision, sourceRevision)
        append(id, snapshot().articles[id - 1].revisions[result - 1])
        return { id, result }
      })
    },
    publish(actor, id, expectedRevision) {
      write(actor, 'publish', ({ service }, at) => {
        service.publish(actor, id, expectedRevision)
        runOne(db, `INSERT INTO knowledge_publications(scope,article,revision,publisher,published_at)
          VALUES (?,?,?,?,?)`, scope, id, expectedRevision, actor, at)
        return { id, result: undefined }
      })
    },
    rate(actor, id, revision, choice) {
      write(actor, 'rate', ({ service }, at) => {
        service.rate(actor, id, revision, choice)
        runOne(db, `INSERT INTO knowledge_feedback(scope,article,revision,actor,rating,at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(scope,article,revision,actor) DO UPDATE SET rating=excluded.rating, at=excluded.at`,
          scope, id, revision, actor, choice, at)
        return { id, result: undefined }
      })
    },
  }
}
