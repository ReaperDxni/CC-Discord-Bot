# Local community database

Phase 1 adds durable offline bot records. Run these commands in the repository root with Node.js 24+ after installing the workspace dependencies. No credentials, web server, gateway or background service are involved.

## Try it

| Command | Effect |
| --- | --- |
| `npm run db -- init` | Initialize `data/community.sqlite` and register the sample IDs in the current permissions file. Safe to repeat. |
| `npm run db -- status` | Check the database and print record counts without messages or decisions. |
| `npm run db -- demo` | Create or reopen the separate `data/demo.sqlite`. Run twice to see activity survive a process restart. |
| `npm run db -- accept-rules newcomer` | Record a rule confirmation for this example profile in the main offline database. Repeating an active confirmation has no effect. |
| `npm run db -- audit` | List the last 20 successful actions in the main offline database with UTC time, sample actor, operation and resource number where applicable. |
| `npm run db -- check` | Check database identity, schema version, required tables, SQLite integrity and foreign keys. |
| `npm run db -- backup` | Make and verify a new copy of the main database in `data/backups/`. |

The demo uses the fictional newcomer, player and moderator. If the moderator is unavailable, the demo looks for another active sample operator. Each enabled exercise runs once when its data is missing. With the bundled profiles and all modules enabled, it creates a verification, support conversation, event with one waiting member, poll with a vote and a warning after a member report. The demo shows the investigation and upheld appeal as event names on each run. An existing demo warning is preserved. With only one active non-staff profile the demo issues a direct warning. Reopening it reads existing records and fills in any newly enabled exercises. It leaves the main database untouched. The other database commands target the main file. The status includes all previously registered sample IDs and confirmation records, even if a fixture changes later.

## Module switches

The database CLI checks [Bot Management](configuration.md#bot-management) before initialization, verification and the demo. Managed projects use staff and tester IDs from the project marker. The demo lists disabled exercises and skips them. The status, audit, integrity check and backup commands remain available even if the module file is invalid.

- Playtesting is retired for all projects, including unmanaged projects and older configurations with the switch enabled. The demo skips it. The V1 applications table stays intact and authorized members and staff can still read their records through `view`. Submission, withdrawal and review always fail without a write.
- Disabling verification prevents new and repeated confirmations. Existing grants remain effective while the role, rules channel and permissions still pass validation. A saved grant cannot give someone a configured staff or tester role.
- Disabling tickets, moderation, events or polls blocks every change in that module. Authorized views and transcripts remain readable. Previously issued timeouts, signup deadlines and poll deadlines still apply.
- Disabled operations leave the records, ticket history and audit unchanged. Re-enable the switch and rerun the command to continue using existing records. No schema migration is required.

## How data is used

The Node application exposes `localCommunity` in [community.ts](../apps/cc-bot/src/database/community.ts). Tests use temporary databases and synthetic fixtures. The existing permission fixture supplies the trusted sample roster and base roles. Registration records the time an ID first appeared locally. A stored verification is applied only for a matching role and rules channel after rechecking permissions. Team access always depends on the current fixture. Archived records cannot add a staff profile.

Each community action runs inside a synchronous transaction. Failure rolls back the state change and audit entry together. Community and knowledge writes check the affected row count so a silently ignored operation also rolls back. Withdrawing an absent poll vote makes no change and adds no audit entry. IDs are local to each scope and resource type. Keep scopes stable across server renames. There is no live guild binding. Writes by separate connections serialize before loading the affected state.

Ticket entries, signups and votes have individual rows. Each poll permits one current choice per member. Event registrations retain queue order. Historical application decisions preserve the reviewer and reason. No role is assigned. The audit contains metadata only. It omits free text, poll choices and application answers.

For moderation, use `report`, `claim`, `investigate`, `resolve`, `appeal` and `reviewAppeal` on `localCommunity`. The current profile determines access. Staff can call `search(actor, { member, type, status })` with any combination of filters and read each result’s chronological `events`. Members use `ownDecisions(actor)`. Each workflow stays in one scoped case row. The original report, private notes, decision, appeal and reversal remain distinct. Earlier warnings and timeouts need no migration. A failed audit insert rolls back the case change and any timeout effect.

The bot uses elapsed wall time for deadlines, including time between runs. Audit timestamps and rule acceptance are Unix milliseconds. The shared case, event and poll logic uses Unix minutes in the database adapter. The preview retains its manual clock. Deadlines are evaluated on access. There is no delivery worker.

## Recovery and limitations

Only `init` and the separate demo can create their respective files. Initialization uses versioned migrations and rejects foreign and newer databases. Before upgrading a V1, V2, V3, V4, V5 or V6 installation, run `npm run db -- backup` with the previous checkout. Then use the new checkout to run `npm run db -- init` followed by `npm run db -- check`. V7 adds immutable scoped update history. The `localCommunity.updates` adapter uses Unix milliseconds. It rechecks current staff and delivery access under the write lock and saves the event with content-free audit metadata. Reopening retains approved revisions and deadlines. Publication always requires an explicit command. Templates and drafts contain private fictional text. V6 adds immutable `self_role_history`. The `localCommunity.selfRoles` adapter checks current membership and permissions inside the transaction. Each change and audit entry commit together. Per-member revisions reject stale confirmations. Tighter limits and groups allow corrective removals. If a role becomes unsafe or disappears, the adapter blocks selection replay and retains personal history for review. V5 adds immutable scoped giveaway history. `localCommunity.giveaways` uses Unix milliseconds and rechecks current roles, verification grants and timeouts under the writer lock. Each event and its audit metadata commit together. Stored draw pools, results and reroll reasons are private. Restarting restores the original results without sampling again. V4 adds immutable scoped suggestion events. The `localCommunity.suggestions` adapter checks current permissions and revisions inside the write transaction, then commits one event and its audit metadata together. Each voter has a separate revision sequence. Replay counts only their latest choice. The V3 migration adds immutable scoped bug history, unique report revisions, publication links and original reporter-safe triage snapshots. The localCommunity bugs API rebuilds current assessments from the event stream and current criteria. A write commits its event and content-free audit row together. The V2 migration adds scoped articles, immutable revisions, publication records and per-member revision feedback. The localCommunity knowledge API checks the current roster on each transaction and records only action metadata in the audit. No browser data is synchronized. Keep backups private. To test recovery, use a separate checkout with an empty data directory, copy a verified backup to `data/community.sqlite`, then run `npm run db -- check` and `npm run db -- status`. Preserve the original and its sidecar files. Configuration and the sample roster must be backed up separately.

Use trusted local files and fictional content. SQLite files and backups contain plaintext activity and are excluded from Git. Integrity checks do not authenticate files. There is no automatic backup, retention schedule, remote access or production authorization. The current adapter loads the affected collections for one small sample roster. Plan indexed reads, retention and authenticated identities before a live rollout.

The browser previews, Mango saves and `simulation.json` remain independent. They cannot write to the database. Existing preview commands such as `npm run practice` and `npm run verify` still use disposable in-memory data. Neither server.json nor community.json stores member activity.
