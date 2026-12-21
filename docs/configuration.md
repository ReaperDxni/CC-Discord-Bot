# Server configuration

[config/server.json](../config/server.json) is a native Discord Server Designer version 1 document. The CC app, core, Mango plugin and standalone CC preview use the same file format. No plugin checkout or Discord connection is required to validate it.

## Edit with Mango

1. Open the repository folder containing [discord-designer.json](../discord-designer.json) in Mango. Open Discord Server Designer 0.3.0 and look for **Orchard Club** and **Linked**. This opt-in reads `config/server.json` on first use and remembers your selected draft on later visits. To reconnect after unlinking, or with 0.2.0 in a local project, use **Workspace** (chain icon) and choose `config/server.json`. Check the project and file path. For a one-time transfer or version 0.1.0, use **Import** and export version 1.
2. Keep the existing IDs when editing, moving or renaming resources. New resources need fresh IDs. A draft saved locally in Mango is separate from the repository file.
3. Use **Review changes** and **Save reviewed changes** for a linked file. If the file and draft both changed, resolve the conflict before writing. Otherwise review the version 1 export before replacing the file.
4. Review the Git diff and run `npm run check`. Inspect the plan for offline-only features. The simulation verifies the structure and access presets. Saving or committing JSON never deploys to Discord.

## Bot Management

In the local Discord Server Designer build, open this linked project and choose **Community → Bot Management**. In narrow tabs use **Menu** or search for `bot management`. Confirm the linked project before editing. A draft belongs to that project only. Save or discard it before switching projects or closing the tab.

Use **Onboarding** to configure welcome and verification separately. **Exercise** opens a simulation using the saved switches. **Check permissions** opens the offline access checks. Delivery warnings describe sample permissions and never indicate a live connection.

### Review and save switches

1. Toggle a module. The pending change affects the draft only. **Cancel changes** discards your edits without writing a file.
2. Choose **Review changes**. Check each previous and proposed value, the effect on offline actions and any delivery warnings. Resolve validation errors before saving. Review again if you change the draft.
3. Choose **Save reviewed changes**. Designer writes only `config/bot.json` and reads it back to verify the result. The layout, onboarding rules, permission profiles, message drafts and SQLite records stay separate.
4. Choose **Reload** to read the saved configuration, or reopen Bot Management in the same project. Review the Git diff and verify the bot's view from that project's root.

```sh
npm run --silent bot -- --json
```

Look for `"offline": true`, `"status": "ready"` and the reviewed values under `modules`. Check `warnings` even when the status is ready. This command only reads project configuration. It never opens a database, loads credentials or contacts Discord.

### External edits and conflicts

If the file changed since you loaded it, Designer blocks the stale save and keeps the draft. Compare your pending changes with the file on disk. **Reload** keeps your draft and refreshes the comparison. Note any edits you want to keep before using **Cancel changes** to accept the latest file. Reapply those edits and review again.

The pre-save check, write and verification read are separate operations. Another editor can still write between them. If verification fails, the file may already have changed. Inspect the file and Git diff before reloading or retrying. Avoid editing the file in two places at once.

### Try a switch offline

1. In Bot Management, disable **Verification**, review and save. Reload and check that the JSON summary shows `"verification": false`. Keep the verification rule in `config/community.json`.
2. Run `npm run verify`. Expect `Offline verification · Disabled in bot.json · No role assigned`. Existing valid SQLite confirmations remain readable. The permission simulator and security audit still evaluate the configured role.
3. Run `npm run designer` and open `.local/designer.html#verification`. **Accept rules** is disabled while the rule stays editable. Run `npm run messages` separately to refresh the standalone message preview if you have a catalog.
4. Re-enable **Verification**, review and save again. Check for `"verification": true` in the summary and rerun `npm run verify`. With the supplied permission profiles, the first confirmation assigns the sample role and the second leaves it unchanged. Rebuild and reopen any generated pages to refresh their embedded settings.

The CLI reads the files on each invocation. Invalid opted-in settings block actions and preview builds. Previously generated files retain their old settings. Disabled exercises reject new writes. Validated history remains available to authorized profiles after import. See [community](community.md), [practice](practice.md) and [database](database.md) for individual effects. All actions are offline.

### Files and dependencies

The [project marker](../discord-designer.json) opts in through `"botManagement": true`. An opted-in marker requires `"autoLink": true` and an `administration` object containing a nonempty `staffRoleIds` array and an optional `testerRoleId`. Use distinct configuration IDs of existing roles in the layout. If the marker or flag is absent or the flag is false, the command skips all other files and existing workflows continue unchanged.

[config/bot.json](../config/bot.json) is the Designer V1 module file. Version 1 requires exactly seven boolean switches. Six affect active workflows. The [synthetic example](../packages/discord-core/tests/fixtures/bot-v1.json) disables only tickets. Both the marker and module file are limited to 8192 UTF-8 bytes each. Duplicate keys, unknown fields in opted-in documents and unsupported versions are rejected.

| Module ID | Existing settings and dependencies |
| --- | --- |
| `welcome` | [Community settings](community.md) supply the destination and template. Use public text or announcement channels. |
| `verification` | Enabling requires a valid `verification` rule in `config/community.json`. Choose an ordinary member role. Staff and tester roles listed in `administration` are ineligible even without elevated permissions. Disable this switch before removing the rule. |
| `tickets`, `moderation`, `events`, `polls` | [Permission profiles](permissions.md) supply sample members and roles. Administration identifies the staff roles and optional tester role. |

Bot Management requires a version 1 layout. Validation checks `config/server.json`, `config/community.json` and `config/permissions.json`. Saved references must resolve even for disabled switches. Optional [message drafts](messages.md) and thread scenarios in `config/messages.json` and `config/threads.json` are checked when present. Drafts that target threads require matching scenarios. Run `npm run security` for the full offline audit.

Each message draft must fit the [rendered message limits](messages.md) for every permission profile. The preview substitutes each profile ID for `{member}` and uses `guest` when the profile list is empty.

### Module readiness

Run `npm run bot` for a text summary or `npm run --silent bot -- --json` to read JSON without npm headers. The report keeps `offline`, `status`, `version`, `modules`, `issues` and `warnings`. It adds `moduleStatuses` for the six active modules in V1 order. Until the module file parses, `version`, `modules` and `moduleStatuses` are null. Both formats identify malformed or duplicate keys in the marker or module file without echoing input.

Each entry contains `id`, `enabled`, `readiness` and `diagnostics`. Readiness follows this order.

| Readiness | Meaning |
| --- | --- |
| `disabled` | The switch is off. Saved references still undergo validation and relevant diagnostics remain visible. |
| `blocked` | An error affects the enabled module. Follow the recommendation and rerun the check. |
| `warning` | A simulated access or delivery check raised a warning. A specific action may be unavailable. |
| `ready` | No module-specific problem was found by the offline checks. |

A diagnostic includes a stable `code`, `severity`, `target`, affected `moduleIds`, a `message` and a `recommendation`. For example, missing verification settings block enabled verification. A simulated `VERIFICATION_ASSIGNMENT_BLOCKED` warning recommends checking the member role position and `ManageRoles`. Draft and thread warnings without a module association stay in the top-level `warnings`. Reports omit message bodies.

The four [practice modules](practice.md) need an active sample staff member and an active non-staff participant. Moderation also checks the first active moderator’s rank and excludes owners and administrators as targets. Missing profiles mark the affected exercises as `blocked` while the project can still be `ready`. Add synthetic profiles in `config/permissions.json` and rerun `npm run practice`.

### Extension switches

An opted-in project may add [config/extensions.json](../config/extensions.json). Version 1 accepts a modules object with optional boolean keys `knowledgeBase`, `bugs`, `suggestions`, `giveaways`, `selfRoles` and `updates`. Missing files and omitted switches default to off. Duplicate keys, unknown switches and files larger than 8192 UTF-8 bytes fail validation. Inspect `extensions` in the CLI JSON. [Updates](practice.md#updates), [notification roles](practice.md#notification-roles), [giveaways](practice.md#giveaways), [suggestions](practice.md#suggestions), [bug reporting](practice.md#bug-reports) and the [knowledge base](practice.md#knowledge-base) are available in the standalone CC preview. The separate Mango plugin does not edit this file.

The V1 `playtesting` value cannot re-enable applications. Old tester IDs remain reserved during verification. A removed tester reference no longer blocks readiness. Legacy seven-row readiness captures are validated in full and displayed with six active rows.

### Project status and exit codes

Check the top-level `status` before using any module. Invalid project files still block all managed actions, even if an individual module has no findings. A ready project can have simulated delivery warnings. These checks do not establish live Discord access.

| Status | Exit | Meaning |
| --- | --- | --- |
| `not-enabled` | 0 | This project has no active opt-in. |
| `ready` | 0 | The configuration and dependencies passed validation. Review any warnings. |
| `invalid-marker` | 2 | Correct the marker syntax, flag or administration fields. |
| `missing-config` | 2 | Add the required module file or remove the opt-in. |
| `invalid-config` | 2 | Correct the version, fields or switch types. |
| `invalid-dependency` | 2 | Check the named dependency and repair stale references. |
| `read-error` | 1 | Check file types and read access. |

Unsupported arguments exit with code 1. When `--json` is present the usage error appears in the `error` field.

## Version 1

A minimal private category with one custom role and two channels looks like this.

```json
{
  "version": 1,
  "server": { "name": "Workshop", "description": "" },
  "roles": [{ "id": "hosts", "name": "Hosts" }],
  "categories": [
    {
      "id": "staff",
      "name": "Staff",
      "access": "private",
      "roles": ["hosts"],
      "channels": [
        { "id": "planning", "name": "planning", "type": "text" },
        { "id": "lounge", "name": "Lounge", "type": "voice" }
      ]
    }
  ]
}
```

All fields in this example are required. Arrays may be empty. Array order represents design order. The [compatibility fixture](../packages/discord-core/tests/fixtures/designer-v1.json) covers all five channel types.

| Field | Constraints |
| --- | --- |
| `version` | Numeric 1. Unknown versions, undeclared properties and duplicate JSON keys are rejected. |
| `server` | Name of 2–100 characters and description up to 1000. Both are design metadata. |
| Resource `id` | Unique across roles, categories and channels. Use 1–64 ASCII letters, digits, hyphens or underscores. These are configuration keys, separate from Discord IDs. |
| Resource `name` | Single-line name of 1–100 characters with nonblank content. Lengths use UTF-16 code units. |
| `roles` | Up to 249 custom roles with distinct trimmed names. The implicit @everyone role is reserved. |
| `categories` | At most 500 categories and channels combined. Each category contains up to 50 channels. |
| Category `roles` | Unique references to existing role IDs. Preserved but inactive under standard access. |
| Channel `type` | `text`, `voice`, `announcement`, `forum` or `stage`. |
| Optional `topic` | Up to 1024 characters for text and announcement channels, 4096 for forums. |
| Optional `userLimit` | Integer 0–99 for voice, 0–10000 for stage. Zero means unlimited. |
| Optional `slowmode`, `nsfw` | Whole seconds 0–21600 and a boolean. Explicit zero and false survive export. |

The JSON reader accepts up to 1,500,000 UTF-8 bytes and the compact version 1 document must fit in 900,000 bytes. Keep credentials, project history and live guild bindings outside this file.

## Access presets

- **standard** uses default server permissions with no explicit overwrites.
- **announcements** restricts sending, thread posting and thread creation for everyone. Selected roles regain ordinary text posting. This preset is independent of the announcement channel type.
- **private** hides the category and its children from everyone and allows the listed roles and the bot to view them.

The simulator assumes ordinary members with default view and send access. Read and Post describe ordinary text posting. Hidden means view denied. Voice and stage visibility does not imply connect or speak. Optional channel settings are preserved in simulated state. Timing, capacity, age checks and feature availability are outside the simulation.

## Migration and live limits

The bot still accepts its original unversioned layout with role names and per-category `text` and `voice` lists. It validates those rules, assigns deterministic keys, resolves role references and places text before voice. The CC app supplies the default name `CC Community`. Exporting the standalone draft writes version 1. Use version 1 for subsequent edits since legacy files cannot preserve IDs across renames and moves.

The existing live setup only creates missing roles, categories and ordinary text or voice channels. It matches by name and parent. It does not update server metadata, reposition resources or bind local IDs to Discord. Review renames and moves carefully to avoid duplicate live objects.

The CLI and live adapter reject richer types and nondefault settings before reading a guild. The original setup also requires at least one category, 1–50 channels per category and case-insensitive uniqueness within each scope. Text channel names use lowercase ASCII letters and digits separated by single hyphens. Other names start with a letter or digit and use letters, digits, spaces, underscores or hyphens without trailing whitespace. Restricted access requires at least one role, and announcement categories must contain only text channels.

## Bug triage settings

Set `modules.bugs` in `config/extensions.json` to true. The optional `config/bug-triage.json` file accepts this object, shown with defaults. Run `npm run bot` and rebuild the standalone preview after changes. The separate Mango plugin does not edit these settings.

```json
{
  "readyQuality": 85,
  "lowQuality": 35,
  "minimumTerms": 2,
  "duplicateSimilarity": 60,
  "urgentTerms": []
}
```

Use whole percentages with 0 ≤ lowQuality < readyQuality ≤ 100 and duplicateSimilarity from 1 to 100. Require 1–10 distinct topic terms. Add up to 20 literal urgent phrases of at most 60 characters each. Built-in critical signals remain active. Duplicate keys, unknown fields and files over 8192 UTF-8 bytes fail validation. These settings apply to the offline runtime and SQLite adapter. Profile switching is a simulation. Use only fictional content.

### Notification panels

Use the optional CC-only file `config/self-roles.json` (maximum 128 KiB). Omission means no choices. This synthetic example assumes two existing permission-neutral roles in the layout and permission fixture.

```json
{
  "version": 1,
  "panels": [{
    "id": "updates",
    "title": "Game updates",
    "maxSelections": 1,
    "roles": [
      { "roleId": "patch", "description": "Every patch", "exclusiveGroup": "frequency" },
      { "roleId": "digest", "description": "Monthly roundup", "exclusiveGroup": "frequency" }
    ]
  }]
}
```

Set `modules.selfRoles` in `config/extensions.json` to true. Use unique panel IDs and list each role ID once across all panels. Limits apply within a panel. Exclusive groups span panels. Titles, descriptions and group IDs are member-facing. Run `npm run bot` for saved eligibility and open [Notification roles](practice.md#notification-roles) for individual reasons. Configure a verification role and staff IDs so the simulator can exclude them. The saved server has no notification roles by default. These settings never create Discord resources or change Designer V1.
