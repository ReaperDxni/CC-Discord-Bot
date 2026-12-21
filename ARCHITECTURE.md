# Architecture and assessment

## One application with reusable packages

The root npm workspace manages a single lockfile, type check and offline CI run. The CC application selects configuration, supplies branding and renders operator messages. Reusable packages never import the application. This separation lets another bot use the core with its own inputs and audit reason. Only the CC bot needs to run.

| Boundary | Responsibility |
| --- | --- |
| `apps/cc-bot/src/config.ts` | Read the repository's `config/server.json` relative to the app module. Report validation issues in English. |
| `packages/discord-core/src/bot.ts` | Parse the project opt-in and version 1 module switches, validate role references, serialize canonical JSON and validate optional extension switches and derive six active module statuses from switches and diagnostics without filesystem access. |
| `packages/discord-community/src/bot.ts` | Check saved dependencies with the community planners, permission model and message renderer. Expose the browser-safe `inspectBotDependencies` report through `@reaperdxni/discord-community/bot`. It combines dependency errors and attributed audit warnings without returning message content. |
| `apps/cc-bot/src/bot.ts` | Validate opted-in project files and supply saved [Bot Management](docs/configuration.md#bot-management) switches and administration role IDs to offline actions and preview builds. |
| `apps/cc-bot/src/cli.ts` | Dispatch offline commands first. Inspect and apply load the existing setup module. Observe and readiness share a separate read-only entry point. These four commands can load local credentials. |
| `apps/cc-bot/src/database/` | Node-only SQLite migrations, scope isolation, transactional community actions and verified backup copies. |
| `packages/discord-core/src/self-roles.ts`, `packages/discord-community/src/self-roles.ts` | Validate notification panels and access neutrality, then authorize member changes against current assignments. Browser actions replay against the active draft. SQLite stores scoped revisions separately. |
| `packages/discord-community/src/suggestions.ts` | Authorize moderation and votes and derive separate author, public and staff views from ordered events. |
| `packages/discord-community/src/updates.ts` | Authorize revisions and simulated publication. The delivery policy uses the independent message renderer and checks the current channel and notification role. |
| `packages/discord-community/src/knowledge.ts` | Authorize revisions, recovery, publication and feedback. The browser and SQLite adapters share these rules. Search consumes only the published member projection. |
| `packages/discord-community/src/bugs.ts`, `bug-triage.ts` | Authorize reporter and staff actions, replay event history and explain risk. Browser imports replay commands against the roster. SQLite loads scoped events in transaction order. Only staff assessments compare private submissions. |
| `apps/cc-bot/src/operations.ts` | Derive the staff queues, deadlines and aggregate activity from the active profile’s authorized session queries. The standalone workspace opens existing detail views and keeps no separate record store. |
| `apps/cc-bot/src/scenarios.ts` | Save new local snapshot files, read repository scenarios and print text or JSON plans. |
| `apps/cc-bot/src/setup.ts` | Provide the CC audit reason and translate structured results into CLI messages and review instructions. |
| `apps/cc-bot/src/designer/` | Build the existing standalone CC preview. Drafts are simulated in isolation. Server plan prepares imported observations with guild-scoped bindings, checks for stale links on every draft edit and rehearses on a copy. The browser bundle excludes live dependencies and blocks outgoing connections. |
| `packages/discord-core/src/index.ts` | Export the browser-safe schema, comparison, error types and simulator. The consumer supplies all configuration and state. |
| `packages/discord-core/src/schema.ts`, `legacy.ts` | Validate Designer V1 and normalize legacy input. Preserve ordered resources, settings and role references on export. |
| `packages/discord-core/src/compatibility.ts` | Check the narrower live creation limits before credential loading in the CLI and before any adapter read in sync. |
| `packages/discord-core/src/compare.ts` | Match synthetic resource keys or scoped names on unbound objects, detect conflicts and derive channel overwrites and missing resources. |
| `packages/discord-core/src/setup.ts` | Create roles before categories and children through an injected writer. Resolve parent and role references with the IDs returned by that writer. |
| `packages/discord-core/src/simulator.ts` | Clone a synthetic fixture or start empty, apply the same creation logic in memory, compare again and calculate ordinary-member access. |
| `packages/discord-core/src/permissions.ts`, `permission-model.ts`, `permission-fixture.ts`, `thread-permissions.ts` | Validate sample roles and members, reuse category overwrites and explain simulated channel access and bot hierarchy through the separate `@reaperdxni/discord-core/permissions` entry point. |
| `packages/discord-core/src/security.ts` | Reuse the validated permission model to check the baseline, every individual role, sample accounts and thread scenarios. Group findings and order them by severity. |
| `apps/cc-bot/src/security.ts` | Render the [offline audit](docs/security-audit.md) and evaluate an optional failure threshold. |
| `apps/cc-bot/src/permissions.ts` | Load independent thread scenarios, check welcome posting, verification and bot replies, and render text or JSON. |
| `packages/discord-core/src/snapshot.ts`, `reconcile.ts` | Validate synthetic snapshots, match by stable key, plan all differences and rehearse on a copy. Shared by the browser and CLI. |
| `packages/discord-core/src/observe.ts`, `observation.ts` | Read through a GET-only adapter. Validate and minimize responses. Keep the portable capture separate from the reviewed identity links consumed by the offline planner. |
| `packages/discord-core/src/readiness.ts`, `readiness-permissions.ts` | Evaluate effective permissions and assignment hierarchy using the captured bot membership and explicit binding review. Validate a minimized report in Node and the browser. |
| `apps/cc-bot/src/readiness.ts` | Map saved CC onboarding and message targets to checks. Validate local inputs before opening the GET-only reader and save a new private report. The Designer imports the report separately. |
| `packages/discord-core/src/discord.ts`, `plan.ts` | Provide a separate Node-only live adapter, check guild identity and issue a plan-specific review code. On confirmation, read and compare again before creating resources. |

The browser and offline CLI use `@reaperdxni/discord-core`. The app imports `@reaperdxni/discord-core/live` only in its live module. The live API accepts a Discord adapter and returns an inspection or completion result. Tests can supply an in-memory adapter. Tokens, repository paths, environment loading, CLI syntax and CC branding belong to the application.

The CC app loads [community settings](docs/community.md) separately from the V1 layout. The browser and CLI pass a validated layout, settings and a synthetic join to `@reaperdxni/discord-community`. Its pure planners render welcome text and simulate accepting rules. The verification planner takes a synthetic account with role IDs and an explicit acceptance flag. It returns a new list of IDs and skips repeated assignments and bot accounts. An optional verification rule can target only a public channel and a role without private or restricted posting grants in the layout. It has no transport, guild bindings or storage.

The [message catalog](docs/messages.md) is independent of the layout schema and designer. The app loads JSON and builds a self-contained preview under `apps/cc-bot/src/messages`. The CLI, browser and audit share `@reaperdxni/discord-community/messages`. Each session clones the permission fixture, reuses the welcome and verification planners and separates reader access from bot delivery. Only the local session records simulated role changes. The audit consumes delivery decisions and omits the payload.

[Ticket and moderation exercises](docs/practice.md) use in-memory services in the tickets and moderation packages. The CC app binds synthetic permission profiles to sample operators by role ID. The casebook exposes timeout state to the ticket desk and the app overlays that state on a copy of the permission fixture. The permission engine recalculates posting and voice counts from the current draft. The community package uses the same timeout check and case clock for signups and polls. Historical application commands replay only into an isolated in-memory collection during validated import. The shared write gate blocks retired actions regardless of the V1 switch. Activity stays out of configuration exports. No service imports a live writer.

`apps/cc-bot/src/practice-session.ts` records successful exercise commands. The browser can store this history locally or export it to a file. Loading validates the server name and ordered profile attributes and replays registered commands against new domain services before the user confirms a swap. The Mango plugin bundles a reviewed copy of this module for offline file exchange.

The [offline database adapter](docs/database.md) supplies transaction-local collections to the same ticket, case, application and activity services. Verification uses the existing planner and current role checks. It reloads the relevant collections after obtaining the write lock and saves the changed records with an audit entry in the same SQLite transaction. Preview sessions have separate clocks, identity sources and storage. The database CLI has no live imports.

The Mango plugin is developed independently. The integration boundary is a reviewed JSON file. The CC browser preview remains available while the plugin and bot formats evolve. No plugin checkout, game repository, gateway connection or database is required for offline development.

## Who owns what

Mango edits desired layout and reviews changes to the linked file. The CC application loads the saved file on each offline run. Its standalone view is a snapshot for testing and export. The plugin and the bot can run separately. Neither starts the other.

Future community, moderation and ticket features should reference configuration IDs for their target roles and channels. Resolve each target against the expected resource kind and an approved guild binding before acting. A missing, ambiguous or mismatched target should disable the affected action. Keep member activity, ticket records and credentials out of designer exports. The bot will handle events independently of Mango once a runtime is implemented.

The [scenario planner](docs/scenarios.md) derives the target with the simulator, aligns synthetic IDs by Designer key and rewrites references before comparing. It never adopts an unbound name match. Rehearsal builds its own plan, rejects blockers, replays changes in memory and checks for remaining differences. The original create-only comparison still permits scoped name matching for unbound objects. The CC role preview follows the selected role ID through renames and falls back to @everyone if that ID disappears.

## What the initial implementation gets right

Strict V1 validation rejects unknown fields, duplicate IDs and unknown access roles. Scoped name conflicts are checked separately for live setup. The planner fails before writes on ambiguous names, integration roles, incompatible types and unexpected overwrites. Each private child is created with explicit restrictions. A second setup run skips matching objects. Credentials are unnecessary for previews.

## Gaps and design direction

- **Identity.** Names are mutable. A same-name role might belong to unrelated members. A renamed channel can lead to a duplicate. Designer IDs drive draft comparisons and identify simulated objects. The dashboard exports reviewed Discord ID bindings per guild for offline comparisons. Keep those files outside Git. Live setup does not consume them. Keep synthetic IDs local to a scenario. Treat unknown matches as adoption proposals.
- **Planning.** The offline plan includes typed actions, dependencies, risk, reasons and before/after values. Live creation still combines matching with text rendering and stops at the first blocker. Keep live observation, planning, approval, execution and verification separate when introducing managed updates.
- **Permissions.** The [offline CLI](docs/permissions.md) models selected channel flags, individual overrides and assignment hierarchy from a separate synthetic fixture. Role comparisons evaluate one profile twice and report effective changes separately from the bot hierarchy check. The CLI supplies optional thread scenarios without changing the saved layout. The existing category matrix still uses basic defaults. Live setup compares configured overwrites and lacks a full capability check. Validate the model against an authorized test guild before relying on live decisions.
- **Live safety.** The older create-only REST adapter still uses type assertions. Validate and minimize responses before storing or exporting them. The review hash covers bot identity, parsed configuration and rendered plan, including the guild. It does not expire or authenticate an operator. Concurrent edits can occur after inspection. Add fresh state checks, exclusive per-guild execution, scoped approvals and durable audit events before automatic updates.
- **Recovery.** Creation can stop partway. Reinspect before retrying. Persist execution outcomes and pre-change snapshots when introducing managed updates. Recreating a channel yields a new identity and cannot recover chat history.
- **Scale.** Linear searches per resource are sufficient for the present layout. Index by key and parent when scenarios grow. Keep configuration and pure policies reusable. The first SQLite adapter targets small offline communities. Introduce bounded reads and indexed lookups before scaling it up. Add discord.js for event handling only when gateway features justify it.
- **UI.** Plain DOM and an offline bundle keep the first prototype small. Coordinate reusable editors and reactive draft state with the separate Vue 3 plugin. Consider Nuxt if hosted routing, authenticated server endpoints or rendering justify the added runtime. Compare offline packaging, accessibility, testability and maintenance cost. Keep Discord credentials server-side in any hosted dashboard.

See [Discord permissions](https://docs.discord.com/developers/topics/permissions) for overwrite precedence and hierarchy. The [roadmap](ROADMAP.md) defines delivery order.
