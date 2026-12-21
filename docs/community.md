# Welcome messages and rule confirmation

This module simulates a new member joining and confirming the rules. Bot accounts are skipped. The preview has no Discord connection, delivery queue or account storage. Role changes exist only in the simulation.

## Module switches

For projects using [Bot Management](configuration.md#bot-management), `config/bot.json` controls the two actions independently. Run `npm run bot` to check the saved configuration. Rebuild and reopen the standalone pages after changing a switch.

- With `welcome` off, `npm run welcome` skips the join. **Welcome** and the [message library](messages.md) still render the template for review. You can edit, validate and export the settings.
- With `verification` off, `npm run verify` reports that no role was assigned. **Accept rules** is unavailable in both standalone pages. Editing or exporting the rule leaves the switch unchanged. Turn verification back on with a valid rule to resume the simulation.

Disabled modules still participate in configuration validation, permission checks and the security audit. Projects without the opt-in keep the original behavior.

## Preview and edit

1. Run `npm run welcome -- Alex` from the repository root to preview the saved message. Use a fictional name. Omit the argument for the default sample.
2. Run `npm run designer` and open `.local/designer.html` in a browser. Select **Welcome**. Appending `#welcome` to the file URL opens this view directly.
3. Choose a destination and edit the template. The insertion buttons and channel list add placeholders at the cursor. Edit **Sample member** to test a different name. The preview assumes a new member with no assigned roles, independent of the server preview role filter.
4. Choose **Export community.json** to download a validated settings file. Review the diff before replacing [config/community.json](../config/community.json). The export omits the sample member. **Reset message** restores the bundled destination and template after confirmation.
5. The server layout is a separate export. If the message uses channels created in a draft, save and review [server.json](configuration.md) as well. Run `npm run check` with both files in place. Rebuild the page to reload settings. Closing it discards in-memory edits.

## Test rule confirmation

Run `npm run verify` for the saved settings or open **Verification** in the standalone page (`#verification`). Pick a public rules channel and a member role. The bundled example uses #rules and Orchard Member. In the current layout this adds a role label without changing which categories the member can see.

1. Choose **New member**. Managed projects check the rules channel and role against the offline permission and thread samples. If the bot lacks `ManageRoles`, the role is above the bot or the assignment would grant restricted access, the preview explains the block and disables **Accept rules**. The CLI reports the same block. When the check passes, **Accept rules** adds the role to the sample account only. **Confirm again** leaves the role list unchanged.
2. Try **Member with this role** and **Bot account**. Neither receives a new role. **Start over** resets the selected sample. Changing the server layout or verification settings also restarts the simulation.
3. **Export community.json** in either onboarding view saves both settings together. With verification enabled in `bot.json`, clearing **Include verification** blocks both exports until you restore the rule. **Reset settings** restores the bundled rule. Projects without the opt-in or with the switch off may still omit the rule.

An assignment warning alone does not block export of a valid rule. If the draft no longer matches the permission samples, confirmation stays unavailable. Review the saved files with `npm run bot` and rebuild the preview after correcting the samples.

Only public, unrestricted text or announcement channels are eligible. Roles referenced by a private category or a restricted posting rule cannot be self-assigned here. Opted-in projects also exclude staff and tester roles from the project marker. References follow IDs across renames. A missing or unsuitable target blocks verification and export until you fix or remove the rule. Turn off `verification` in `config/bot.json` before removing a saved rule from an opted-in project.

This tests an acknowledgement, without verifying identity, reading actual messages or enforcing a server gate. A future live implementation must independently check the guild, user interaction, role bindings, hierarchy and effective privileges.

## Settings version 1

The root object requires `version` (1) and `welcome` with `channelId` and `template`. An optional `verification` object contains `rulesChannelId` and `roleId`. Omitting it disables verification. The ID refers to a server configuration resource. Settings are limited to 32 KB. Unknown keys and duplicate JSON keys are rejected.

| Placeholder | Result |
| --- | --- |
| `{member}` | Sample display name, up to 80 characters |
| `{server}` | Current draft server name |
| `{channel:channel-rules}` | Current name of the channel with ID `channel-rules`, prefixed with # |

Braces are reserved for these placeholders. Template and rendered preview each have a 2,000 UTF-16 code unit budget. The planner substitutes values once and replaces ASCII at signs and angle brackets with full-width characters in preview text. The original template stays intact. The UI displays plain text. No clickable links or actual mentions are generated.

Only public text and announcement channels without an age restriction can be selected or referenced. A missing, ambiguous or unsuitable target blocks the preview and export. Renames follow stable IDs. A restricted posting preset triggers a warning. The preview cannot determine the bot's effective permission to send. Before any future delivery, verify guild bindings, recipient visibility, posting access and mention suppression against the actual target.
