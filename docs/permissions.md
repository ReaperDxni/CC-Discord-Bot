# Offline permission checks

Run these commands from the repository root. They use the saved layout, community settings, [synthetic permission fixture](../config/permissions.json) and [thread scenarios](../config/threads.json). No credentials or running bot are required.

```sh
npm run permissions
npm run permissions -- tester channel-shed
npm run permissions -- bot channel-welcome
npm run permissions -- player
npm run --silent permissions -- --json
```

The first command lists sample IDs, visible channel counts, bot capability checks and private access warnings. Specify a sample and optionally a channel ID to see each decision and its decisive rule. Use the JSON report for the full hierarchy, assignment checks, member results and warnings. A blocked capability is a successful simulation of a denial. Invalid input fails the command. An automated consumer should inspect `checks[].allowed` and `warnings` separately.

## Compare a role assignment

```sh
npm run permissions -- --compare-role newcomer role-orchard-player
npm run permissions -- --compare-role player role-orchard-tester
npm run --silent permissions -- --compare-role player role-orchard-tester --json
```

The comparison holds the profile, existing roles, exceptions and thread invitations constant. It evaluates a second copy with the extra role. The report lists gains and losses with their reasons. Repeating an existing role produces no changes. The bot's ability to grant the role is reported separately so a blocked assignment can still be evaluated hypothetically.

The JSON result contains `assignment.allowed`, `alreadyAssigned` and `changes`. Each change identifies the scope, target ID, permission, before and after decisions and a `review` flag. Review covers new administrative powers, thread management and gains in restricted categories or private threads. No role is assigned or written to disk.

When verification is enabled, the regular report also checks the configured role on a new account without roles, individual exceptions or invitations. Its JSON field `verificationImpact` uses `memberId: null`. A warning can expose a risky channel exception even when an existing test profile has an individual denial that masks the problem.

## Test individual threads

```sh
npm run permissions -- player channel-feedback
npm run permissions -- tester channel-feedback
npm run permissions -- bot channel-questions
```

The first two profiles share access to #feedback. Only the tester is invited to the sample private thread. The bot example shows how an allowed reply would reopen an archived thread. The CLI reports this side effect without sending anything.

The CLI reads `config/threads.json` independently of the layout. Use version 1 and a `threads` array of up to 250 synthetic threads, within 128 KiB. Each row needs a unique `id`, a `channelId`, a `visibility` of `public` or `private` and a list of distinct sample `memberIds`. The optional booleans `archived`, `locked` and `checkBotReply` default to false. Set `checkBotReply` to include a reply check in the summary. Use an empty array of threads to disable individual examples. Update references when removing channels or sample members.

The model follows [Discord thread permissions and lifecycle](https://docs.discord.com/developers/topics/threads). Parent visibility is required even for invited members. Private threads in text channels require membership or Manage Threads. Locked threads require Manage Threads for replies, in addition to thread posting access. An allowed reply in an archive would reopen it. The JSON report includes `wouldUnarchive` for each thread.

## Reading the CC example

- The fixture places the simulated bot between Orchard Scout and Orchard Member and gives it Manage Roles. It can assign the example verification role, Orchard Member. Try moving the bot below that role or removing Manage Roles to see why assignment would fail.
- The tester has both player and tester roles. The tester can see scouting channels while the shed stays hidden.
- The bot can view #welcome. The restricted posting preset denies Send Messages to everyone, and the sample bot lacks an exception. To try a narrower change, put the following row inside the fixture's `overwrites` array. Compare the bot and player again. The checked-in sample intentionally leaves this exception out.

```json
{
  "channelId": "channel-welcome",
  "memberId": "bot",
  "allow": ["SendMessages"],
  "deny": []
}
```

The check reports whether the bot could assign a role under the simulated hierarchy. Review role privileges independently. A verification role used by a restricted category or granting Manage Roles, Manage Threads or Administrator triggers a warning. A sample member who sees a private child without a listed category role also triggers a warning, including owner and administrator bypasses. The bot has an explicit private visibility exception in the setup presets.

## Fixture format

Keep fictional identifiers in this file. The CLI and the standalone [ticket and moderation exercises](practice.md) use these profiles. Setup, snapshots, the simple access matrix and the welcome preview remain independent.

| Field | Meaning |
| --- | --- |
| `version` | Use `1`. The file limit is 128 KiB. |
| `everyone` | Server-wide baseline flags for all samples including the bot. |
| `roles` | Highest first. Include each layout role ID and the synthetic `@bot` role exactly once. Update this list when adding or removing layout roles. Each row has `id`, `permissions` and optional `managed` for integration roles. |
| `members` | Up to 50 profiles with unique `id`, distinct `roleIds`, optional `owner` and optional `timedOut`. Only one owner is allowed. The reserved member `bot` automatically holds `@bot`. |
| `overwrites` | Up to 500 child channel exceptions. Each row supplies `channelId`, exactly one of `roleId` or `memberId`, and disjoint `allow` and `deny` arrays. A role target may also be `@everyone` or `@bot`. |

A row replaces one target's entire overwrite on one child. Other targets and siblings keep the setup preset. Use two empty arrays to clear that target's preset in the simulation. Duplicate targets and missing references fail validation.

## Decisions and limits

The model follows [Discord's permission hierarchy and overwrite order](https://docs.discord.com/developers/topics/permissions). Server grants combine across roles. Channel rules apply first to everyone, then to the combined roles, then to the individual. At the role step an allow wins a conflicting deny regardless of role position. Owners and administrators bypass channel rules. A timeout limits ordinary members to existing view and history access. Bot role assignment requires Manage Roles and an unmanaged target below the bot, even for an administrator.

| Scope | Modeled flags |
| --- | --- |
| Server grants only | `Administrator`, `ManageRoles` for assignment |
| All channels | `ViewChannel`, `ReadMessageHistory` |
| Text, announcement, forum | `SendMessages`, `SendMessagesInThreads`, `EmbedLinks`, `ManageThreads` |
| Text and announcement | `CreatePublicThreads` |
| Text only | `CreatePrivateThreads` |
| Voice | `Connect`, `Speak` |
| Stage | `Connect`, `RequestToSpeak` |

The [message preview](messages.md) checks `EmbedLinks` alongside the applicable send permission for drafts with embeds. The fixture models the embed grant independently because a thread reply can be allowed while direct posting in its parent is blocked. The sample grants it to the synthetic `@bot` role only.

Hidden channels suppress dependent capabilities. Voice speaking and stage requests also require connection permission. A [forum post](https://docs.discord.com/developers/resources/channel#start-thread-in-forum-or-media-channel) uses Send Messages. Thread replies use a separate permission. Creation checks cover permission flags only. Message availability, required forum tags, thread capacity, voice text chat, stage speaker status, existing voice sessions, live role positions and Discord delivery are outside this model.

The bundled profiles cover selected combinations only. A clean report cannot establish that all real members have the intended access. Never use an offline report as authorization for a privileged action.
