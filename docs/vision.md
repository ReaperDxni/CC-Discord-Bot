# Long-term vision

CC should feel like an official extension of the game. One custom bot should manage the community with consistent writing, recognizable design and clear accountability for administrative actions. The game and its Epic Games Lore CLI workflow remain independent.

## Operating model

An owner describes a change in natural language. A contributor or coding agent edits the versioned desired state. Reviewers inspect the Git diff, simulated layout, role views and tests. An authorized operator compares the approved revision with the selected guild, reviews a fresh plan, approves the intended changes and verifies the result. Live state, private records and secrets stay outside Git.

- **Offline first.** Design, validate and test the server using synthetic members, messages, API responses and saved states. The current prototype covers the core layout and category rules. The milestone includes realistic previews, permissions, change plans and reusable scenarios.
- **On demand.** Run locally, read a guild, generate a scoped plan, apply approved operations and exit. Extend the existing create-only setup with exports, backups, reviewed updates and eventually a protected GitHub workflow.
- **Persistent.** Run continuously on Linux independently of Mango and the owner's computer. A Mango environment could host the service if suitable. No provider is selected. Event features, monitoring and incident response belong here.

## Planned capabilities

| Area | Scope |
| --- | --- |
| Server design | Manage categories, text, voice, forum and announcement channels, private areas, role hierarchy, colors and icons, permissions, guild settings, emojis, stickers, branding, templates and backups. |
| Onboarding | Welcome and goodbye messages, rules, verification, guided onboarding, self-service roles through reactions and buttons. |
| Community | Events, giveaways, polls, suggestions, feedback, group finding, temporary voice rooms, development updates, patch notes, announcements and community statistics. |
| Feedback | Structured bug reports, moderated suggestions and a searchable knowledge base. |
| Game services | Build announcements, automated changelogs, server status, account linking, player statistics and in-game features. Evaluate Lore only when a specific integration requires it. |
| Moderation | Configurable policies, Discord AutoMod, anti-spam and raid protection, scam and malicious link detection, warnings, timeouts, kicks, bans, reports, appeals, moderation logs and case history. |
| Support | Ticket categories, private channels, staff assignments, transcripts, ticket history, FAQ and bug report forms. Define access, retention and deletion policies before collecting member data. |
| Dashboard | Local Discord-style preview, drag-and-drop organization, channel and role editors, permission matrix, configuration and embed editing. Hosted additions include change and deployment history, status, moderation, tickets, backups, live logs and statistics. |
| Identity | Choose an in-universe name, avatar, banner, activity, status, embed styling, colors and custom emojis with the owner. Current CC styling is provisional. |
| Optional AI | Consider support suggestions, FAQ responses, feedback summaries, bug classification and a character from the game. Isolate providers, costs and data access. Core operation must work without AI. |

## Drift and recovery policy (planned)

Observe managed roles, settings, channels, overwrites and managed messages. Record missing, renamed, moved and changed resources using stable bindings. Classify each difference before taking action.

| Policy | Behavior |
| --- | --- |
| Monitor only | Record and notify. This is the initial default. |
| Approval required | Queue sensitive differences such as access changes. Require authorized review of a fresh plan. |
| Automatic repair | Allow only individually approved, low-risk, reversible changes within an explicit scope. |
| Maintenance | Temporarily suspend automatic writes across affected resources while retaining observations. Replan before resuming. |

Log every attempted repair with timestamp, guild, resource, reason, actor or policy, revision and outcome. Serialize work per guild, coalesce events, recognize self-generated updates and verify the result. Respect rate limits, cap retries, add cooldowns and escalate recurring conflicts with other bots. Stop automatic writes on uncertain identity or repeated failure. Never infer permission to delete or overwrite unmanaged content. A replacement channel cannot restore lost history.

See [deployment](deployment.md) for operational goals and [the roadmap](../ROADMAP.md) for sequencing.
