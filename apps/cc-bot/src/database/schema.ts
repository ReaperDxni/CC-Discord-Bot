import { DatabaseSync, backup, type SQLInputValue } from 'node:sqlite'
import { closeSync, existsSync, openSync, unlinkSync } from 'node:fs'
import { SetupError } from '@reaperdxni/discord-core'

// Only internal table names are interpolated. IDs, commands and content are bound values.
export const collections = ['tickets', 'cases', 'events', 'polls', 'applications'] as const
// The original table list also describes a V4 database before an explicit upgrade.
export const tables = [
  'members', 'verifications', ...collections, 'ticket_history', 'registrations', 'votes', 'audit',
  'knowledge_articles', 'knowledge_revisions', 'knowledge_publications', 'knowledge_feedback',
  'bug_history', 'suggestion_history',
]
export const requiredTables = [...tables, 'giveaway_history', 'self_role_history', 'update_history']
const application = 0x43434254
export const schemaV1 = `
  CREATE TABLE members (
    scope TEXT NOT NULL, id TEXT NOT NULL, joined_at INTEGER NOT NULL,
    PRIMARY KEY (scope, id)
  ) STRICT;
  CREATE TABLE verifications (
    scope TEXT NOT NULL, member TEXT NOT NULL, role TEXT NOT NULL, channel TEXT NOT NULL,
    accepted_at INTEGER NOT NULL, PRIMARY KEY (scope, member),
    FOREIGN KEY (scope, member) REFERENCES members(scope, id)
  ) STRICT;
  ${collections.map(name => `
    CREATE TABLE ${name} (
      scope TEXT NOT NULL, id INTEGER NOT NULL CHECK (id > 0),
      body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object'),
      PRIMARY KEY (scope, id)
    ) STRICT;`).join('\n')}
  CREATE TABLE ticket_history (
    scope TEXT NOT NULL, ticket INTEGER NOT NULL, position INTEGER NOT NULL,
    actor TEXT NOT NULL, action TEXT NOT NULL, message TEXT, at INTEGER NOT NULL,
    PRIMARY KEY (scope, ticket, position),
    FOREIGN KEY (scope, ticket) REFERENCES tickets(scope, id),
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id)
  ) STRICT;
  CREATE TABLE registrations (
    position INTEGER PRIMARY KEY, scope TEXT NOT NULL, event INTEGER NOT NULL, member TEXT NOT NULL,
    UNIQUE (scope, event, member),
    FOREIGN KEY (scope, event) REFERENCES events(scope, id),
    FOREIGN KEY (scope, member) REFERENCES members(scope, id)
  ) STRICT;
  CREATE TABLE votes (
    scope TEXT NOT NULL, poll INTEGER NOT NULL, member TEXT NOT NULL,
    choice INTEGER NOT NULL CHECK (choice BETWEEN 0 AND 7),
    PRIMARY KEY (scope, poll, member),
    FOREIGN KEY (scope, poll) REFERENCES polls(scope, id),
    FOREIGN KEY (scope, member) REFERENCES members(scope, id)
  ) STRICT;
  CREATE TABLE audit (
    seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, at INTEGER NOT NULL,
    actor TEXT NOT NULL, action TEXT NOT NULL, resource INTEGER,
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id)
  ) STRICT;
  CREATE INDEX audit_by_scope ON audit(scope, seq);
`

export const schemaV2 = `
  CREATE TABLE knowledge_articles (
    scope TEXT NOT NULL, id INTEGER NOT NULL CHECK (id > 0),
    PRIMARY KEY (scope, id)
  ) STRICT;
  CREATE TABLE knowledge_revisions (
    scope TEXT NOT NULL, article INTEGER NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
    content TEXT NOT NULL CHECK (json_valid(content) AND json_type(content) = 'object'),
    author TEXT NOT NULL, created_at INTEGER NOT NULL CHECK (created_at >= 0),
    recovered_from INTEGER CHECK (recovered_from < revision),
    PRIMARY KEY (scope, article, revision),
    FOREIGN KEY (scope, article) REFERENCES knowledge_articles(scope, id),
    FOREIGN KEY (scope, author) REFERENCES members(scope, id),
    FOREIGN KEY (scope, article, recovered_from) REFERENCES knowledge_revisions(scope, article, revision)
  ) STRICT;
  -- The highest published revision is current. Later drafts never replace that pointer.
  CREATE TABLE knowledge_publications (
    scope TEXT NOT NULL, article INTEGER NOT NULL, revision INTEGER NOT NULL,
    publisher TEXT NOT NULL, published_at INTEGER NOT NULL CHECK (published_at >= 0),
    PRIMARY KEY (scope, article, revision),
    FOREIGN KEY (scope, article, revision) REFERENCES knowledge_revisions(scope, article, revision),
    FOREIGN KEY (scope, publisher) REFERENCES members(scope, id)
  ) STRICT;
  CREATE TABLE knowledge_feedback (
    scope TEXT NOT NULL, article INTEGER NOT NULL, revision INTEGER NOT NULL, actor TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('helpful', 'unhelpful')), at INTEGER NOT NULL CHECK (at >= 0),
    PRIMARY KEY (scope, article, revision, actor),
    FOREIGN KEY (scope, article, revision) REFERENCES knowledge_publications(scope, article, revision),
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id)
  ) STRICT;
  CREATE TRIGGER knowledge_revision_no_update BEFORE UPDATE ON knowledge_revisions
    BEGIN SELECT RAISE(ABORT, 'Knowledge revisions are immutable.'); END;
  CREATE TRIGGER knowledge_revision_no_delete BEFORE DELETE ON knowledge_revisions
    BEGIN SELECT RAISE(ABORT, 'Knowledge revisions are immutable.'); END;
`

export const schemaV3 = `
  -- The submission is the permanent identity of a report. Subsequent events and
  -- private duplicate links must point to a submission in the same scope.
  CREATE TABLE bug_history (
    scope TEXT NOT NULL, position INTEGER NOT NULL CHECK (position > 0),
    event TEXT NOT NULL CHECK (json_valid(event) AND json_type(event) = 'object'),
    triage TEXT CHECK (triage IS NULL OR (json_valid(triage) AND json_type(triage) = 'object')),
    report INTEGER AS (json_extract(event, '$.id')) NOT NULL CHECK (report > 0),
    revision INTEGER AS (json_extract(event, '$.revision')) NOT NULL CHECK (revision > 0),
    actor TEXT AS (json_extract(event, '$.actor')) NOT NULL,
    action TEXT AS (json_extract(event, '$.type')) NOT NULL,
    submission INTEGER AS (CASE WHEN revision = 1 THEN report END),
    assignee TEXT AS (json_extract(event, '$.assignee')),
    original INTEGER AS (json_extract(event, '$.target')),
    article INTEGER AS (json_extract(event, '$.articleId')),
    article_revision INTEGER AS (json_extract(event, '$.articleRevision')),
    PRIMARY KEY (scope, position),
    UNIQUE (scope, report, revision),
    UNIQUE (scope, submission),
    CHECK ((revision = 1) = (action = 'submit')),
    CHECK ((triage IS NOT NULL) = (action IN ('submit', 'revise'))),
    CHECK ((original IS NOT NULL) = (action = 'duplicate') AND original IS NOT report),
    CHECK ((article IS NOT NULL) = (action = 'linkArticle')),
    CHECK ((article_revision IS NOT NULL) = (action = 'linkArticle')),
    FOREIGN KEY (scope, report) REFERENCES bug_history(scope, submission),
    FOREIGN KEY (scope, original) REFERENCES bug_history(scope, submission),
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id),
    FOREIGN KEY (scope, assignee) REFERENCES members(scope, id),
    FOREIGN KEY (scope, article, article_revision) REFERENCES knowledge_publications(scope, article, revision)
  ) STRICT;
  CREATE UNIQUE INDEX bug_single_confirmation ON bug_history(scope, report) WHERE action = 'confirm';
  CREATE INDEX bug_reports_by_actor ON bug_history(scope, actor, report) WHERE action = 'submit';
  CREATE TRIGGER bug_history_no_update BEFORE UPDATE ON bug_history
    BEGIN SELECT RAISE(ABORT, 'Bug report history is immutable.'); END;
  CREATE TRIGGER bug_history_no_delete BEFORE DELETE ON bug_history
    BEGIN SELECT RAISE(ABORT, 'Bug report history is immutable.'); END;
`

export const schemaV4 = `
  -- The event sequence includes every vote. Each voter's own revisions advance
  -- independently. Replay projects the latest choice without overwriting history.
  CREATE TABLE suggestion_history (
    scope TEXT NOT NULL, position INTEGER NOT NULL CHECK (position > 0),
    event TEXT NOT NULL CHECK (json_valid(event) AND json_type(event) = 'object'),
    suggestion INTEGER AS (json_extract(event, '$.id')) NOT NULL CHECK (suggestion > 0),
    revision INTEGER AS (json_extract(event, '$.revision')) NOT NULL CHECK (revision > 0),
    actor TEXT AS (json_extract(event, '$.actor')) NOT NULL,
    action TEXT AS (json_extract(event, '$.type')) NOT NULL,
    submission INTEGER AS (CASE WHEN revision = 1 THEN suggestion END),
    target INTEGER AS (json_extract(event, '$.target')),
    vote_revision INTEGER AS (json_extract(event, '$.voteRevision')) CHECK (vote_revision > 0),
    choice TEXT AS (json_extract(event, '$.choice')) CHECK (choice IN ('up', 'down')),
    PRIMARY KEY (scope, position),
    UNIQUE (scope, suggestion, revision),
    UNIQUE (scope, submission),
    CHECK ((revision = 1) = (action = 'submit')),
    CHECK ((target IS NOT NULL) = (action IN ('duplicate', 'link')) AND target IS NOT suggestion),
    CHECK ((vote_revision IS NOT NULL) = (action = 'vote')),
    CHECK ((choice IS NOT NULL) = (action = 'vote')),
    FOREIGN KEY (scope, suggestion) REFERENCES suggestion_history(scope, submission),
    FOREIGN KEY (scope, target) REFERENCES suggestion_history(scope, submission),
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id)
  ) STRICT;
  CREATE UNIQUE INDEX suggestion_vote_revision ON suggestion_history(scope, suggestion, actor, vote_revision)
    WHERE action = 'vote';
  CREATE TRIGGER suggestion_history_no_update BEFORE UPDATE ON suggestion_history
    BEGIN SELECT RAISE(ABORT, 'Suggestion history is immutable.'); END;
  CREATE TRIGGER suggestion_history_no_delete BEFORE DELETE ON suggestion_history
    BEGIN SELECT RAISE(ABORT, 'Suggestion history is immutable.'); END;
`

export const schemaV5 = `
  -- Each draw stores its original eligible pool and ordered winners together.
  -- The roster is consulted only for new actions, never to reconstruct a draw.
  CREATE TABLE giveaway_history (
    scope TEXT NOT NULL, position INTEGER NOT NULL CHECK (position > 0),
    event TEXT NOT NULL CHECK (json_valid(event) AND json_type(event) = 'object'),
    giveaway INTEGER AS (json_extract(event, '$.id')) NOT NULL CHECK (giveaway > 0),
    revision INTEGER AS (json_extract(event, '$.revision')) NOT NULL CHECK (revision > 0),
    actor TEXT AS (json_extract(event, '$.actor')) NOT NULL,
    action TEXT AS (json_extract(event, '$.type')) NOT NULL
      CHECK (action IN ('create','schedule','activate','end','cancel','enter','withdraw','draw','reroll')),
    creation INTEGER AS (CASE WHEN revision = 1 THEN giveaway END),
    entry_revision INTEGER AS (json_extract(event, '$.entryRevision')) CHECK (entry_revision > 0),
    PRIMARY KEY (scope, position),
    UNIQUE (scope, giveaway, revision),
    UNIQUE (scope, creation),
    CHECK ((revision = 1) = (action = 'create')),
    CHECK ((entry_revision IS NOT NULL) = (action IN ('enter','withdraw'))),
    CHECK (entry_revision IS NULL OR (entry_revision % 2 = 1) = (action = 'enter')),
    CHECK (action NOT IN ('draw','reroll') OR (
      json_type(event, '$.eligible') IS 'array' AND json_type(event, '$.winners') IS 'array'
      AND json_array_length(event, '$.winners') BETWEEN 1 AND json_array_length(event, '$.eligible')
    )),
    CHECK (action != 'reroll' OR (json_type(event, '$.reason') IS 'text'
      AND length(trim(json_extract(event, '$.reason'))) BETWEEN 1 AND 500)),
    FOREIGN KEY (scope, giveaway) REFERENCES giveaway_history(scope, creation),
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id)
  ) STRICT;
  CREATE UNIQUE INDEX giveaway_entry_revision ON giveaway_history(scope, giveaway, actor, entry_revision)
    WHERE entry_revision IS NOT NULL;
  CREATE UNIQUE INDEX giveaway_initial_draw ON giveaway_history(scope, giveaway) WHERE action = 'draw';
  CREATE TRIGGER giveaway_distinct_winners BEFORE INSERT ON giveaway_history
    WHEN NEW.action IN ('draw','reroll') AND (
      EXISTS (SELECT 1 FROM json_each(NEW.event, '$.winners') GROUP BY value HAVING count(*) > 1)
      OR EXISTS (
        SELECT value FROM json_each(NEW.event, '$.winners')
        INTERSECT
        SELECT winner.value FROM giveaway_history AS previous, json_each(previous.event, '$.winners') AS winner
        WHERE previous.scope = NEW.scope AND previous.giveaway = NEW.giveaway AND previous.action IN ('draw','reroll')
      )
    )
    BEGIN SELECT RAISE(ABORT, 'Repeated giveaway winner.'); END;
  CREATE TRIGGER giveaway_history_no_update BEFORE UPDATE ON giveaway_history
    BEGIN SELECT RAISE(ABORT, 'Giveaway history is immutable.'); END;
  CREATE TRIGGER giveaway_history_no_delete BEFORE DELETE ON giveaway_history
    BEGIN SELECT RAISE(ABORT, 'Giveaway history is immutable.'); END;
`

export const schemaV6 = `
  -- Each member owns an independent revision sequence in each scope.
  -- Only self-service changes belong here. The fixture supplies all other roles.
  CREATE TABLE self_role_history (
    scope TEXT NOT NULL, actor TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    role TEXT NOT NULL CHECK (length(role) BETWEEN 1 AND 64 AND role NOT GLOB '*[^a-zA-Z0-9_-]*'),
    action TEXT NOT NULL CHECK (action IN ('add','remove')),
    at INTEGER NOT NULL CHECK (at BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (scope, actor, revision),
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id)
  ) STRICT;
  CREATE INDEX self_role_by_role ON self_role_history(scope, actor, role, revision);
  CREATE TRIGGER self_role_history_sequence BEFORE INSERT ON self_role_history
    WHEN NEW.revision != 1 + COALESCE((
      SELECT max(revision) FROM self_role_history WHERE scope=NEW.scope AND actor=NEW.actor
    ), 0) OR NEW.at < (
      SELECT at FROM self_role_history WHERE scope=NEW.scope AND actor=NEW.actor ORDER BY revision DESC LIMIT 1
    ) OR NEW.action = COALESCE((
      SELECT action FROM self_role_history WHERE scope=NEW.scope AND actor=NEW.actor AND role=NEW.role
      ORDER BY revision DESC LIMIT 1
    ), 'remove')
    BEGIN SELECT RAISE(ABORT, 'Invalid notification role sequence.'); END;
  CREATE TRIGGER self_role_history_no_update BEFORE UPDATE ON self_role_history
    BEGIN SELECT RAISE(ABORT, 'Notification role history is immutable.'); END;
  CREATE TRIGGER self_role_history_no_delete BEFORE DELETE ON self_role_history
    BEGIN SELECT RAISE(ABORT, 'Notification role history is immutable.'); END;
`

const schemaV7 = `
  -- Templates and drafts have separate ID sequences. Only draft events can
  -- reference a creation, and a draft can have just one terminal decision.
  CREATE TABLE update_history (
    scope TEXT NOT NULL, position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 9007199254740991),
    event TEXT NOT NULL CHECK (json_valid(event) AND json_type(event) = 'object'),
    resource INTEGER AS (json_extract(event, '$.id')) NOT NULL CHECK (resource BETWEEN 1 AND 9007199254740991),
    revision INTEGER AS (json_extract(event, '$.revision')) NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    actor TEXT AS (json_extract(event, '$.actor')) NOT NULL,
    at INTEGER AS (json_extract(event, '$.at')) NOT NULL CHECK (at BETWEEN 0 AND 9007199254740991),
    action TEXT AS (json_extract(event, '$.type')) NOT NULL
      CHECK (action IN ('template','create','edit','review','schedule','publish','cancel')),
    draft INTEGER AS (CASE WHEN action != 'template' THEN resource END),
    creation INTEGER AS (CASE WHEN action = 'create' THEN resource END),
    PRIMARY KEY (scope, position),
    UNIQUE (scope, draft, revision),
    UNIQUE (scope, creation),
    CHECK ((revision = 1) = (action IN ('template','create'))),
    CHECK ((json_type(event, '$.input') IS 'object') = (action IN ('template','create','edit'))),
    CHECK ((json_type(event, '$.name') IS 'text') = (action = 'template')),
    CHECK (CASE WHEN action = 'schedule' THEN
      json_type(event, '$.scheduledAt') IS 'integer' AND json_extract(event, '$.scheduledAt') > at
      ELSE json_type(event, '$.scheduledAt') IS NULL END),
    FOREIGN KEY (scope, actor) REFERENCES members(scope, id),
    FOREIGN KEY (scope, draft) REFERENCES update_history(scope, creation)
  ) STRICT;
  CREATE UNIQUE INDEX update_template_id ON update_history(scope, resource) WHERE action = 'template';
  CREATE UNIQUE INDEX update_final_decision ON update_history(scope, draft) WHERE action IN ('publish','cancel');
  CREATE TRIGGER update_history_no_update BEFORE UPDATE ON update_history
    BEGIN SELECT RAISE(ABORT, 'Update history is immutable.'); END;
  CREATE TRIGGER update_history_no_delete BEFORE DELETE ON update_history
    BEGIN SELECT RAISE(ABORT, 'Update history is immutable.'); END;
`

const migrations = [schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6, schemaV7]

export const schemaVersion = migrations.length

// A trigger can silently ignore a write. Fail before committing its data or audit counterpart.
export function runOne(db: DatabaseSync, sql: string, ...params: SQLInputValue[]) {
  if (db.prepare(sql).run(...params).changes !== 1) throw new SetupError('Expected one database row to change.')
}

export function transaction<T>(db: DatabaseSync, write: boolean, work: () => T): T {
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT operation' : write ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const result = work()
    db.exec(nested ? 'RELEASE operation' : 'COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec(nested ? 'ROLLBACK TO operation; RELEASE operation' : 'ROLLBACK')
    throw error
  }
}

function version(db: DatabaseSync) {
  return Number(db.prepare('PRAGMA user_version').get()!.user_version)
}

function validate(db: DatabaseSync) {
  const id = db.prepare('PRAGMA application_id').get()!.application_id
  const names = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
  if (id !== application || version(db) !== schemaVersion || requiredTables.some(table => !names.has(table))) {
    throw new SetupError('Unknown database or unsupported schema version. Keep the original file.')
  }
}

export function openDatabase(path: string, initialize = false) {
  if (path !== ':memory:' && !existsSync(path)) {
    if (!initialize) throw new SetupError('Database missing. Run npm run db -- init first.')
    closeSync(openSync(path, 'wx', 0o600))
  }
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true })
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF')
    // REPLACE must also fire the deletion triggers on immutable history.
    db.exec('PRAGMA recursive_triggers = ON')
    if (initialize) transaction(db, true, () => {
      const current = version(db)
      const id = db.prepare('PRAGMA application_id').get()!.application_id
      if (current === 0 && id === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        db.exec('PRAGMA application_id = ' + application)
      } else if (id !== application || current < 1 || current > schemaVersion) {
        throw new SetupError('Refusing to initialize an unrelated or unsupported database.')
      }
      for (let i = current; i < migrations.length; i++) {
        db.exec(migrations[i])
        db.exec('PRAGMA user_version = ' + (i + 1))
      }
      validate(db)
    })
    validate(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function checkDatabase(db: DatabaseSync) {
  validate(db)
  const checks = db.prepare('PRAGMA integrity_check').all()
  if (checks.length !== 1 || checks[0].integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new SetupError('Database integrity check failed. Keep the file and review a backup.')
  }
}

export async function saveBackup(db: DatabaseSync, target: string) {
  closeSync(openSync(target, 'wx', 0o600))
  try {
    await backup(db, target)
    const copy = new DatabaseSync(target, { readOnly: true })
    try { checkDatabase(copy) } finally { copy.close() }
  } catch (error) {
    unlinkSync(target)
    throw error
  }
}
