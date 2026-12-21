# ![Crop Chop Discord Bot](docs/assets/readme/harvest.svg)

<div align="center">

[![Node.js 24+](docs/assets/readme/node.svg)](package.json)
[![TypeScript strict](docs/assets/readme/typescript.svg)](tsconfig.json)
[![SQLite local](docs/assets/readme/sqlite.svg)](docs/database.md)
[![6 offline modules](docs/assets/readme/modules.svg)](config/bot.json)

**Design a Discord server and try it as a player, moderator or organizer.**<br>
Crop Chop Discord Bot is an offline designer and simulator. A continuously connected bot is [planned](ROADMAP.md).

[Quickstart](#quickstart) · [Modules](#modules) · [Extensions](#optional-extensions) · [Mango](#optional-mango-integration) · [Guides](#guides) · [Contributing](CONTRIBUTING.md) · [License](#license)

</div>

[![Offline dashboard showing six enabled modules and a warning that the simulated bot cannot post a welcome message.](docs/assets/readme/dashboard.png)](docs/assets/readme/dashboard.png)

*The screenshots use fictional Orchard Club data. The welcome warning shows what happens when the bot can see a channel but cannot post there.*

## Quickstart

Run these commands at the repository root with **Node.js 24+** and npm. The previews work without Mango, Discord credentials or hosting.

```sh
npm ci --ignore-scripts
npm run bot
npm run designer
npm run messages
```

- **Check the switches.** Run `npm run bot` to see each module’s switch, readiness and recommended fixes. A project can pass validation while simulated delivery is blocked.
- **Open the dashboard.** Open `.local/designer.html` in a browser. **Overview** shows six active modules, offline diagnostics and changes to your server draft. Select a module to try it. On a narrow screen, choose **Open menu** for all views.
- **Explore the server.** Choose **Access matrix**, select a role under **View as** and compare the channel tree with the matrix. Use **Edit JSON** to import a layout and **Export JSON** to keep your draft before closing.
- **Try a message.** Open `.local/messages.html`, select a sample profile and try a button. Responses and role changes stay in that session.

The CLI reads the latest files on each run. Rebuild and reopen the HTML previews after changing settings. Keep the generated pages private because they embed the full input files.

## Modules

The six core modules run offline. Run `npm run bot` to see which ones are enabled and whether their simulated actions can succeed. Use **Act as** to switch participants. **View as** only filters the channel tree.

| Module | What to try |
| --- | --- |
| [Welcome](docs/community.md#preview-and-edit) | Edit the greeting in **Onboarding** and preview a new arrival with `npm run welcome -- Alex`. |
| [Verification](docs/community.md#test-rule-confirmation) | Accept the rules twice and check that the member gets the role once. |
| [Tickets](docs/practice.md#ticket-walkthrough) | Open a request as a player, assign it as staff and export the transcript. |
| [Moderation](docs/practice.md#moderation-walkthrough) | Preview spam and raid rules, open review cases, investigate reports and review appeals. |
| [Events](docs/practice.md#events-and-polls) | Fill an event and see who moves off the waitlist when a spot opens. |
| [Polls](docs/practice.md#events-and-polls) | Change a vote and advance the clock past the deadline. |

**Try the [Staff workspace](docs/practice.md#staff-workspace).** As **player**, open a ticket. In **Community simulator → Staff workspace**, switch to **moderator** and filter by **Unassigned tickets**. Open the ticket, claim it and enter a resolution. Return to the workspace to see the updated count. Switching to **tester** removes staff queues and activity totals. Optional extensions add urgent and review bugs, suggestions, giveaways, scheduled updates and article drafts to the same workspace. Press Enter on a task to focus its details.

**Try a case in the standalone Designer.** Open **Moderation** and use **Act as** to switch profiles. As **tester**, report **player**. As **moderator**, claim the report, add a staff note and resolve it with a warning. As **player**, appeal under **My decisions**. As **team**, filter by **Appealed** and record an outcome. Use fictional details only.

**Test [spam and raid protection](docs/practice.md#spam-and-raid-protection).** As **moderator**, run the **Message flood** preview in **Moderation**. Raise the threshold from 5 to 6 and run it again to see the fifth message change from detected to permitted. The preview runs offline and applies no penalties.

Run `npm run practice` for a scripted walkthrough. Disabled modules block new actions. Staff can still read records they have permission to see. Run `npm run permissions` to [check access](docs/permissions.md) or `npm run security` to [review audit findings](docs/security-audit.md).

## Optional extensions

All six extensions start disabled. Set the corresponding switch to `true` in [config/extensions.json](config/extensions.json), run `npm run designer` and reopen the dashboard.

| Switch | What to try |
| --- | --- |
| [`knowledgeBase`](docs/practice.md#knowledge-base) | Publish an article and suggest it in a ticket. |
| [`bugs`](docs/practice.md#bug-reports) | Submit a private report and check for duplicates as staff. |
| [`suggestions`](docs/practice.md#suggestions) | Review a proposal, publish it and change a vote. |
| [`giveaways`](docs/practice.md#giveaways) | Check eligibility, draw a winner and record a reason for a redraw. |
| [`selfRoles`](docs/practice.md#notification-roles) | Preview and confirm notification roles. |
| [`updates`](docs/practice.md#updates) | Review an announcement and simulate scheduled delivery. |

## Standalone previews

[![Community rules in the offline message preview with sample actions and a delivery check.](docs/assets/readme/messages.png)](docs/assets/readme/messages.png)

**Try the rules.** In [Message preview](docs/messages.md), select **Welcome**, click **Read the rules** and accept twice as **Newcomer**. The first click assigns a role in memory. The second leaves the profile unchanged. Check **Delivery check** to see whether the simulated bot could post the message.

**Rehearse a layout change.** In **Server plan**, compare a draft with a simulated server and review the risks. From the CLI, `npm run plan` previews an empty server and `npm run simulate` checks that the second pass has zero pending creations. For before-and-after comparisons, [save a snapshot and rehearse on a copy](docs/scenarios.md).

**Review Discord readiness offline.** Open **Overview → Discord readiness → Import report** and choose the [fictional Orchard Club report](apps/cc-bot/tests/fixtures/orchard-readiness.json). Expand Verification to see why the bot cannot assign the player role. The report stays in memory until cleared or reloaded. It describes the captured guild and bot independently of the bundled simulation. See [authorized read-only checks](docs/discord-setup.md#read-only-connection-readiness) for generating a report.

**Compare an observation.** Choose **Server plan → Import observation** and open the [fictional Orchard Club capture](apps/cc-bot/tests/fixtures/orchard-observation.json). Check each Discord ID under **Matches**. Use **Differences** to review conflicts, then **Test changes** to rehearse on a copy. [Export the reviewed bindings for the CLI](docs/scenarios.md#compare-a-discord-observation). No Discord connection is needed.

**Keep a session.** Staff can [save and resume exercises](docs/practice.md#save-and-resume) in the Designer. For persistent bot records, run `npm run db -- demo` twice to create and reopen a separate fictional SQLite session. The database never imports browser activity automatically.

## Optional Mango integration

To edit the project in Mango, follow the [linking guide](docs/configuration.md#edit-with-mango) and open **Discord Server Designer → Community → Bot Management**. The original V1 file retains a seventh switch for compatibility. Playtesting is retired.

Try disabling **Verification**, then choose **Review changes**. Inspect the blocked action before saving. To test a saved change, run `npm run verify` and check that no role is assigned. Restore the switch and rebuild the previews. [Resolve external edits](docs/configuration.md#external-edits-and-conflicts) before retrying a save.

## Architecture

Mango and the bot exchange **reviewed JSON files**. The [CC application](apps/cc-bot) loads them for each command and embeds validated settings in the standalone builds. Mango can close after saving.

| Input | What it controls |
| --- | --- |
| [Project marker](discord-designer.json) | Automatic linking, Bot Management opt-in and staff and tester role IDs |
| [Server layout](config/server.json) | Designer V1 roles, categories and channels with stable IDs across moves and renames |
| [Module switches](config/bot.json) | Six active module switches and a legacy compatibility flag |
| [Extension switches](config/extensions.json) | Six optional offline features |
| [Onboarding](config/community.json) and [messages](config/messages.json) | Welcome destination, verification rule and independent message drafts |
| [Permissions](config/permissions.json) and [threads](config/threads.json) | Sample members, grants, overrides and thread scenarios |

The CC app uses four reusable npm workspaces. [Core](packages/discord-core) validates and simulates layouts, compares snapshots and evaluates access. [Community](packages/discord-community) handles onboarding, messages, events, polls and legacy application history. [Tickets](packages/discord-tickets) and [Moderation](packages/discord-moderation) handle support conversations and case history. The [SQLite adapter](apps/cc-bot/src/database) belongs to the CC app.

### What reaches Discord?

**All six active modules, the previews, audit and rehearsals run offline.** Saving a file never deploys it. Try **Compare server → Try an example** in Mango to explore differences without credentials.

Separate [authorized live tools](docs/discord-setup.md) support read-only capture, connection readiness, inspection and confirmed creation of missing roles, categories and basic text or voice channels. Matching by name can produce duplicates after renames. There is no live update or deletion command.

The [offline rollout checklist](docs/deployment.md#offline-rollout-checklist) covers configuration review, readiness and staff exercises. Profile switching simulates access without authentication. Browser queues stay separate from SQLite and Discord. A continuously connected bot, live community actions, automatic repairs and game integration are [planned](ROADMAP.md). No production deployment has been approved.

## Guides

| I want to… | Start here |
| --- | --- |
| Edit a project | [Configuration](docs/configuration.md) · [Switch dependencies](docs/configuration.md#files-and-dependencies) · [Onboarding](docs/community.md) |
| Check a change | [Server comparison](docs/scenarios.md) · [Permissions](docs/permissions.md) · [Audit findings](docs/security-audit.md) |
| Protect local data | [Security policy](SECURITY.md) · [SQLite and backups](docs/database.md) |
| Develop and test | [Architecture](ARCHITECTURE.md) · [Development](docs/development.md) · [Issue and PR workflow](docs/development.md#issue-and-pull-request-workflow) · [Mango browser check](docs/development.md#cross-tool-browser-check) · [Agent instructions](AGENTS.md) |
| Explore the roadmap | [Vision](docs/vision.md) · [Milestones](ROADMAP.md) · [Deployment status](docs/deployment.md) |

Run `npm run check` for the [offline CI checks](.github/workflows/check.yml), including type checking, tests, simulations and both preview builds.

## License

The source code and documentation are available under the [MIT License](LICENSE). Keep the copyright and permission notice with copies or substantial portions of the software.

The Crop Chop logo and [banner artwork](docs/assets/readme/harvest.svg) are excluded from the MIT license. All rights reserved.

[Back to quickstart ↑](#quickstart)
