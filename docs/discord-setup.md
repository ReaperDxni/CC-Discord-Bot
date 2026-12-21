# On-demand Discord setup

These commands contact Discord. Run them only for an explicitly authorized guild and scope. Use a dedicated test bot and test guild first. Follow [security guidance](../SECURITY.md). No token is needed for offline work. First run `npm run plan` and check for [offline-only features](configuration.md). V1 resource IDs do not authorize any live updates.

## Read-only server capture

In Mango Designer 0.7.0 choose **Compare server → Try an example** for an offline walkthrough. The following capture command is for an authorized test guild only.

1. Install the test bot in the intended guild and configure the bot token and guild ID locally as described in `.env.example`. Never enter credentials in the plugin or a chat. The capture command does not create resources or require the create-only setup workflow.
2. Run `npm run observe -- <authorized-guild-id> before` from the repository root. Replace the ID placeholder with the approved decimal guild ID. It must match `DISCORD_GUILD_ID`. Choose an unused label of up to 64 ASCII letters, digits, underscores or hyphens.
3. In the linked Designer, open **Compare server → Project captures → before.observation.json**. Alternatively select `observations/before.observation.json` through **Load capture**. Check the ID and time. Review role and category links before channels. Confirm each ID manually. A name match alone never establishes identity.
4. Choose **Show comparison**. **Export links** downloads a separate file. Keep it private. To compare in the CLI, put it at `observations/server.bindings.json` and run `npm run compare -- before server`. Omitting the second argument treats all objects as unlinked. Compare runs offline. Neither command issues a write confirmation.

Observe requests the [current bot user](https://docs.discord.com/developers/resources/user#get-current-user), the [guild with counts](https://docs.discord.com/developers/resources/guild#get-guild) and [guild channels](https://docs.discord.com/developers/resources/guild#get-guild-channels). The responses are separate reads. Capture again if the server changes. The export excludes messages, member lists and threads. It retains names, topics, structure, channel overrides, resource IDs, managed flags and the approximate member count. Other member overwrite IDs are replaced by local aliases. Treat files as private. No capture is written for invalid responses, unsupported channel types or settings outside the Designer model.

The comparison covers roles, categories, five channel types, ordering, modeled settings and explicit channel overrides. Position order is an approximation of the Discord client. The report cannot establish effective member permissions or recover messages. The capture and links never feed the live writer.

## Read-only connection readiness

**Offline walkthrough.** Run `npm run designer` and open `.local/designer.html`. In **Overview → Discord readiness**, choose **Import report** and select `apps/cc-bot/tests/fixtures/orchard-readiness.json`. Check the server, bot and UTC timestamp. Blocked modules open automatically. A rejected file leaves the previous report visible. **Clear report** or reload to remove it. Only import trusted files. Reports are historical and unsigned.

The dashboard requires a rules channel assessment before it can show verification as ready. Each verification channel needs results for `ViewChannel`, `ReadMessageHistory` and `SendMessages`. A missing permission can block verification in a valid report.

The dashboard rejects incomplete checks and conflicting bindings across modules and message drafts. A resource ID can identify a role or a channel, never both. For example, the rules channel and the role granted after verification must have distinct IDs even if all permission checks pass. Server-wide permission checks are independent of resource bindings.

**Authorized test guild only.** Review the bindings above and the saved project files. With Bot Management enabled and `observations/server.bindings.json` in place, run `npm run readiness -- <authorized-guild-id> server check`. The ID must match both the bindings and the locally configured guild. The last two arguments are the bindings and output labels, using the same label rules as observe. Choose an unused output label each time.

The command reads the bot account, guild with roles, the bot's own guild membership and guild channels. These four GETs happen separately. It writes a new private `observations/check.readiness.json` for offline import. It excludes message content, topics, other member identities and raw responses. No role, message or server changes are made.

| Scope | Checks |
| --- | --- |
| Welcome | View and send in the welcome channel. View and read history in referenced channels. |
| Verification | Rules channel access, posting, history and embed permissions for embedded confirmation prompts. Manage Roles and a strictly lower unmanaged member role. |
| Tickets, events and polls | Staff role bindings. Viewing and posting, plus ticket history, remain unverified because these modules have no configured Discord destinations. |
| Moderation | Staff role bindings and Moderate Members. Eligibility and rank for an individual timeout target require a separate check at action time. |
| Message drafts | Separate channel checks for sending, embeds and thread replies. A parent channel cannot establish thread membership, locks or archive state. |

Disabled modules skip their checks. The command uses reviewed IDs and observed permissions, including channel overwrites. It never adopts a same-name resource. Exit code 2 means the saved report contains blockers. Code 0 means no blockers were found and may still include unverified checks. Code 1 indicates an input, connection or file error. After a rate limit, wait before retrying. Recheck after changes to the saved files or guild. A report cannot authorize setup or any community action.

## Existing create-only setup

1. Create a bot application in the [Discord Developer Portal](https://discord.com/developers/applications) and install it on the test server using the bot scope. It needs permission to manage roles and channels. Place its role above the roles it will manage.
2. From the repository root, copy `.env.example` to `.env` and set `DISCORD_GUILD_ID` and `DISCORD_BOT_TOKEN` locally. Keep the token out of Git and chat.
3. Run `npm run inspect` to read the server without changing it. Check the server ID and review every entry. A plus sign marks a new item. An equals sign marks an existing item and shows its Discord ID.
4. Only after explicit authorization for the reviewed writes, run the exact `npm run apply -- <code>` command printed by the inspection. The tool reads the server again and verifies the plan before creating anything.
5. Run `npm run inspect` again. A complete setup shows **Items to create: 0**.

The tool matches roles and categories by name and channels by name within a category. Verify who holds any matching roles before granting access to private areas. A renamed item can appear as a new one in the plan. The tool never renames, edits or deletes existing items. It stops on ambiguous matches, incompatible channel types, managed roles or unexpected channel permissions.

If a request fails partway through setup, completed changes remain in Discord. Inspect again and review the remaining items before retrying.
