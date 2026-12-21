# CC development roadmap

[Vision](docs/vision.md) defines the destination. [Architecture](ARCHITECTURE.md) describes the implementation and gaps. Priorities reflect dependencies. No release dates or hosting provider have been selected.

## Community management expansion

Playtesting has been retired. The [knowledge base](docs/practice.md#knowledge-base) supports offline publishing, revision recovery, staff draft queues, ticket recommendations and feedback. Browser sessions and SQLite storage remain separate. [Bug reports](docs/practice.md#bug-reports) support offline triage, revisions, private duplicate matching and urgent staff queues. [Suggestions](docs/practice.md#suggestions) support private review, searchable publication and changeable votes offline. [Giveaways](docs/practice.md#giveaways) support staff activation, role checks, secure draws, reasoned rerolls and persistent SQLite history offline. [Notification roles](docs/practice.md#notification-roles) support offline confirmation, access checks, group restrictions and SQLite history. [Updates](docs/practice.md#updates) support staff templates, revision-bound review, simulated scheduling and SQLite recovery. The [integrated staff workspace](docs/practice.md#staff-workspace) combines ten scoped queues with keyboard navigation, priority ordering and read-only history. Mixed-session browser and SQLite regression tests cover recovery and access boundaries. The universal Designer continues to use the original V1 file.

## P0 · Offline designer and simulator (in progress)

**Working today** — schema validation, empty-server plan, in-memory setup and second pass, role-filtered tree, category access matrix, category and channel forms, full JSON editing, draft comparison, JSON export and offline CI. The initial on-demand create command remains available separately. The CC app now consumes a reusable Discord core through npm workspaces. The community module supports [offline welcome previews and rule confirmation with a simulated role assignment](docs/community.md). The [offline ticket and moderation exercises](docs/practice.md) support individual conversations, staff assignment, transcript downloads, warnings, reversible timeouts and case history. The same exercise now supports events with waitlists and timed single-choice polls. The standalone CC preview and the universal Mango plugin remain separate tools. Designer 0.5.0 offers shared community settings, fixture-based access checks and in-memory exercises. The local 0.6.0 build and standalone preview add manual saves and portable simulation history. Live data storage and authenticated access remain future work.

**Phase 1 · Designer integration completed offline** — CC uses native V1. The core reads legacy files, validates stable IDs and role references, and simulates all five channel types with their settings. The CC preview tracks edits by ID. Live updates and persistent guild bindings remain future work.

**Phase 2 · Offline scenarios and structured plans** — The CLI and standalone preview [save and load simulated servers](docs/scenarios.md). They compare by stable ID, explain changes and risks, preserve unmanaged objects and rehearse non-conflicting plans to a clean second pass. The separate observation importer prepares validated baselines for this planner. Managed updates remain P1 work.

**Phase 3 · Offline permissions and hierarchy** — The [offline CLI](docs/permissions.md) checks configurable server grants, multiple roles, channel and member overrides, privileged profiles, timeouts, bot role assignment, thread replies and voice capabilities. It explains decisions and flags private exposure and missing bot access. The CLI compares access before and after role assignment, checks verification on a fresh profile and simulates thread creation permissions, invitations, locks, archives and bot replies. The standalone ticket and moderation views also use the fixture. Live setup remains independent.

**Offline security audit** — `npm run check` now includes [severity-ranked findings](docs/security-audit.md) for private visibility, restricted posting, privileged roles, onboarding, role assignment and thread replies. The CLI offers JSON output and an optional failure threshold. Live monitoring and repairs remain planned.

**Phase 5 · Offline messages and embeds completed** — The [standalone message preview](docs/messages.md) renders reusable templates for six sample drafts, validates limits and safe mentions, rehearses buttons and checks channel and thread delivery. The security audit flags blocked sends and thread reopening. Live publishing and designer integration remain outside this phase.

| Deferred increment | Acceptance criteria |
| --- | --- |
| 4. Visual editing | The optional [browser check](docs/development.md#cross-tool-browser-check) exercises both editors, role edits, reordering, import and undo. Extend it to more access scenarios. Keep the standalone preview until the plugin covers the required access checks. Cover mobile, keyboard navigation and offline browser flows in CI. |

**Exit test** — from a clean checkout after dependency installation, design the supported server without network access, test member and staff scenarios, review the complete change set, export, reload and reproduce the same results. CI must demonstrate that offline workflows cannot call a live writer. Require a fresh review for changes to private access.

## Bot Management · Offline configuration

Opted-in projects use the [version 1 module contract](docs/configuration.md#bot-management). In the local Mango Designer build, review and save switches to `config/bot.json`, reload the file and verify the result with `npm run --silent bot -- --json`. Designer checks for external edits and verifies the saved file. These steps are [not atomic](docs/configuration.md#external-edits-and-conflicts). The read-only CLI uses a shared [module readiness report](docs/configuration.md#module-readiness) to show dependency errors, simulated delivery warnings and corrective steps for each switch. The standalone dashboard opens on **Overview** with six active module cards, grouped diagnostics and a separate comparison of server draft changes. Its responsive menu links to server design, onboarding and community exercises. Rebuild to refresh readiness after updating the saved files. Six switches control offline actions in the CLI and standalone previews. SQLite rejects disabled actions while keeping authorized records available. Offline tests cover disabling and restoring a module across projects with different staff permissions.

## Local bot storage · Phase 1 completed offline

The [SQLite adapter](docs/database.md) stores sample membership, verification, ticket history, cases, event registrations, votes, historical playtest applications and a metadata audit. Versioned initialization, transaction rollback, cross-process restart, wall-clock expiry, scope isolation and independent backup recovery are tested offline. Browser exercises remain separate. Live identity binding, production access, retention and scheduled backups remain future work.

## Moderation case management · Completed offline

The standalone [Moderation view](docs/practice.md#moderation-walkthrough) supports member reports, exclusive staff claims, private notes, reasoned resolutions, combined case filters and appeals. Original decisions remain visible after review or revocation. Browser saves replay the actions. The [SQLite adapter](docs/database.md) stores the same workflow and audit metadata atomically, with tests for restart, competing claims and rollback. Browser activity stays separate from SQLite. Live reporting, authenticated staff access and Discord enforcement remain planned.

## Spam and raid protection · Completed offline

The standalone [protection simulator](docs/practice.md#spam-and-raid-protection) compares five configurable rules against defaults across eight synthetic scenarios. Staff can inspect detections and open a review case. Rule drafts stay in memory. Persistent policies, Discord event monitoring and automatic enforcement remain outside the simulator.

## Community operations · Completed offline

The standalone [Staff workspace](docs/practice.md#staff-workspace) prioritizes appeals, reports and support tickets. Staff can open the selected record, see counts change after each decision and check event and poll deadlines. Activity totals respect the selected profile and case hierarchy. The [offline rollout checklist](docs/deployment.md#offline-rollout-checklist) covers the full rehearsal. Automated tests cover switch changes, configuration review, readiness imports, simulation replay and staff workflows.

The workspace shows one browser session. Shared live queues still require authenticated guild identities, server-side authorization, persistent storage, retention rules and verified Discord permissions. Live enforcement, notifications and automatic role grants remain planned. Production rollout requires separate approval.

## Server comparison · Offline dashboard integration

The [read-only capture](docs/discord-setup.md#read-only-server-capture) and local Designer 0.7.0 comparison are tested with synthetic Discord responses. An operator reviews guild-scoped identity links and can export them for later comparisons. The standalone dashboard also [imports captures and reviewed bindings](docs/scenarios.md#compare-a-discord-observation), shows differences and rehearses on a copy. Exported links work with `npm run compare`. Verification on a dedicated test guild and any managed writes require separate authorization.

## Discord connection readiness

The [read-only readiness command](docs/discord-setup.md#read-only-connection-readiness) checks the selected bot and guild, configured destinations, reviewed bindings, permission overrides and role hierarchy. The standalone Overview imports the resulting report offline. Synthetic tests cover access failures and GET-only behavior. Tickets, events and polls lack configured destinations. Thread membership and individual moderation targets remain unverified. Testing in an authorized guild is pending.

## P1 · Reviewed on-demand management (in progress)

1. Read a dedicated test guild into a validated, minimized snapshot. Export configuration and backups, review resource bindings explicitly and test recovery.
2. Extend hierarchy and capability checks to proposed writes. Add risk classifications, an audit store and expiring approvals bound to target, actor, observed state and proposed operations. Re-read before writing. Retain the current create-only path until replacements pass equivalent tests.
3. Support carefully scoped managed updates, starting with a reversible setting. Test stale plans, interruptions, partial failures, rate limits and retries. Reconcile again after every run. Do not remove unmanaged resources.
4. Only after owner approval, consider manually triggered protected GitHub workflows. Production needs separate credentials, approvals and recovery practice.

**Exit test** — authorized test-guild runs match offline plans, preserve unrelated resources, reject stale approval, produce audit records and converge on reinspection.

## P2 · Independent runtime (planned)

Choose hosting after a test deployment design review. Package the same application for Linux with Docker Compose, health checks, graceful shutdown, reconnects, monitoring, SQLite migrations, tested backups and rollback. Start drift detection in report-only mode. Exercise maintenance mode, approval queues, bounded repairs and conflict escalation before enabling any automatic writes.

**Exit test** — restart, outage, migration, restore and rollback exercises succeed without Mango or a personal computer. Every repair has a reason and an audit record.

## P3 · Community and game capabilities (planned)

Prioritize onboarding and member safety with staff. Define staff access and data retention before moving simulated tickets and moderation into a live runtime. Add events, tester workflows, game integrations and dashboard operations incrementally. Each module needs its own permissions, privacy rules, offline fixtures and rollout criteria. Branding, optional AI and any Lore integration require separate decisions. See the [feature inventory](docs/vision.md).
