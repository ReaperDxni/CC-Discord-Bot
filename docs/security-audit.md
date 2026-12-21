# Offline security audit

Run the audit from the repository root with Node.js 24 or later.

```sh
npm run security
npm run --silent security -- --json
npm run security -- --fail-on high
npm run --silent security -- --fail-on medium --json
```

The audit reads the layout, permission assumptions, community settings, message catalog and thread scenarios under `config/`. In [opted-in projects](configuration.md#bot-management), missing optional catalogs or thread scenarios contribute zero items to coverage. Malformed files still fail validation. Module switches do not suppress findings. It never loads credentials, inspects Discord, applies repairs or issues confirmation codes. Keep IDs synthetic. Reports include internal IDs and access relationships, so store exported reports privately.

## Review a finding

Start with the severity, rule code and affected resource ID. Check the listed subjects against [permission assumptions](permissions.md) and the corresponding entry in the layout. Use the recommendation to review the smallest relevant permission change. Re-run the audit and inspect the configuration diff before accepting a change.

For example, `WELCOME_SEND_BLOCKED` means the simulated bot cannot post in the configured destination. Run `npm run permissions -- bot channel-welcome` to see the deciding rule. A bot-only exception in the permission fixture tests the proposed change locally. It grants no real access. A low-severity `BOT_THREAD_REOPENS` finding describes the effect of a hypothetical reply in a thread with `checkBotReply` enabled.

## Severity and automation

Severity describes this project's review priorities. A finding may be intentional. Assess the actual scope before deciding how to address it.

| Level | Examples |
| --- | --- |
| Critical | Server-wide Administrator or Manage Roles, private channel visible to an unassigned member, verification granting management powers |
| High | Administrator role, bot can assign an elevated role, private channel exposure, restricted posting bypass, broad thread management, unsafe or unavailable onboarding and verification |
| Medium | Delegated role management, private thread access through moderation rights, blocked message delivery or requested thread reply |
| Low | A requested bot reply would reopen an archived thread |

`npm run check` includes the audit, so the existing validation workflow prints the report on pushes and pull requests. The default is advisory. Use `--fail-on` with `critical`, `high`, `medium` or `low` to fail on that level and above. An exit code of 0 means the audit ran and no selected threshold was met. Exit code 2 means the threshold was met. Invalid input or an unsuccessful command returns 1. Treat any nonzero code as a failure in automation.

The version 1 JSON report contains `offline`, `coverage`, `counts`, `findings`, `threshold` and `failed`. A null threshold means report only. Check counts independently of `failed`. Each finding includes a stable rule code, severity, target, affected subjects, explanation and suggested action. The CLI orders results by severity, code and target. The output excludes rendered messages, free-form channel descriptions, case history and ticket contents.

## Coverage and limits

- The core evaluates an unassigned newcomer, each role in isolation, the bot and configured member combinations. It uses the same [permission model](permissions.md) as the CLI. This catches grants to roles with no example members. Coverage counts layout roles, child channels, configured sample members, simulated threads and message drafts.
- The private category role list defines intended visibility. The restricted posting preset allows listed roles to post and suppresses thread posting and creation. Bot visibility in private areas and owner access are expected. Administrator grants are reported at their source. A moderator reading a private thread without an invitation is reported for review.
- The app checks whether a newcomer can read the welcome destination, channel references in the original template and the rules destination. It compares a fresh account before and after the hypothetical verification grant and separately checks the bot hierarchy.
- The [message catalog](messages.md) adds `MESSAGE_TARGET_INVALID` for missing or incompatible destinations (medium), `MESSAGE_SEND_BLOCKED` for medium-severity delivery failures and `MESSAGE_REOPENS_THREAD` for low-severity archive changes. Existing welcome and requested thread checks cover overlapping findings. A missing embed grant still triggers a draft finding.
- Delivery checks use the simulated bot's permissions without rendering any drafts. Run `npm run messages` to validate placeholders and rendered lengths across the sample profiles. Invalid JSON or a malformed catalog schema prevents both commands from running. A stale delivery target in an otherwise valid catalog leaves the other audit findings available.
- The report does not enumerate every role combination, inspect real accounts, discover unmanaged resources or certify the safety of a live guild. It does not evaluate arbitrary Discord permissions outside the supported model. Use a dedicated test guild and explicit authorization for future live verification.

## Interpreting the bundled synthetic denials

The two announcement categories restrict posting. The sample bot can see the destinations but lacks effective SendMessages for welcome, announcement, development, patch-notes and rules. These five medium findings demonstrate expected denials. Inspect the category and channel overwrites before considering any access change.

The low finding for older-question records an allowed reply that would reopen an unlocked archived thread. A locked thread can instead block replies. The tester role ranks above the bot, so generic role comparisons still explain that denial. It no longer affects active module readiness. These fixture results say nothing about a live guild.
