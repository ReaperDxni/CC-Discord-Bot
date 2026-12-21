# Offline messages and embeds

Run `npm run messages` from the repository root. Open `.local/messages.html` directly in a browser. The page contains a snapshot of the configuration. Rebuild and reload after editing the files. Keep this file private because it includes all drafts, the server layout, permission profiles and thread scenarios.

## Try a session

Select **Welcome** and choose **Read the rules**. Under **Community rules**, try **Accept rules** twice as the newcomer. The first click simulates assigning Orchard Member and the second leaves the profile unchanged. Switch **View as** to compare a different account. **Reset session** or reloading clears every simulated change. **JSON** shows the rendered payload for the selected draft.

The preview lets a reader rehearse buttons even when the simulated bot cannot post the draft. Check **Delivery check** separately. Drafts are examples for review. No interaction sends a message, opens a remote URL or changes a real account.

[Bot Management](configuration.md#bot-management) switches apply to actions independently of delivery permissions. When `welcome` is off, a draft using `{welcome}` still displays the template without simulating a join. When `verification` is off, a configured **Accept rules** button remains visible but disabled. The session rejects direct attempts to confirm the rules. Other buttons, delivery checks and the security audit remain available. **Reset session** and profile changes keep the same switches. Rebuild and reopen the page to use new settings.

## Command line

```sh
npm run messages -- rules newcomer
npm run messages -- reply tester
npm run --silent messages -- patch-notes player --json
npm run security
```

With no arguments, the command renders each draft for every sample profile, prints the bot's delivery status and builds the page. A message ID selects a single preview. The optional second argument is a profile ID. The CLI uses that ID as the sample display name. The browser starts with Alex. Without a selected profile, the first one is used. With no configured profiles, a synthetic guest is available.

A blocked delivery is a valid simulation. The single-draft CLI rejects unknown IDs and unreadable destinations. Its JSON includes the draft payload, simulated actions, visibility, delivery checks and archive effect. Keep that output local. The [security audit](security-audit.md) reports permission failures without the draft text.

## Add a draft

Edit [config/messages.json](../config/messages.json). The version 1 catalog contains up to 100 templates and 100 messages within 256 KiB. Each list needs at least one entry. Use unique IDs of 1–64 ASCII letters, digits, hyphens or underscores. Reference existing channel IDs from the layout. To reuse the bundled update template, append this object to the `messages` array and run `npm run messages -- play-night newcomer`.

```json
{
  "id": "play-night",
  "label": "Play night invitation",
  "templateId": "update",
  "channelId": "channel-announcements",
  "values": {
    "section": "Community",
    "heading": "Bring a teammate",
    "body": "Example invitation for a community play night."
  }
}
```

Use a text or announcement channel for a direct draft. For an existing thread, add `threadId` from [config/threads.json](../config/threads.json) and use its parent as `channelId`. Forum drafts require a thread. Voice, stage, new forum posts, files and external media are outside this preview.

A template needs an `id` and at least one of `content` or `embeds`. Optional `buttons` form one row. Substitution applies to message text, embed text, button labels and responses.

| Placeholder | Source |
| --- | --- |
| `{member}` | Sample display name |
| `{server}` | Saved server name |
| `{channel:channel-questions}` | Channel name from the layout, excluding private categories and age-restricted channels |
| `{welcome}` | Existing [welcome template](community.md), only in its configured channel outside a thread |
| `{value:heading}` | Literal text from this draft's `values.heading` |

Values are inserted once. A value cannot introduce another placeholder. Missing and unused values fail validation. The renderer replaces mention delimiters with full-width characters and disables mention parsing and reply pings. The page displays text without interpreting HTML or Markdown.

The preview enforces these limits after substitution.

| Part | Limit |
| --- | --- |
| Content or simulated response | 2,000 characters each |
| Embeds | 10 with 6,000 total text characters |
| Author, title or field name | 256 characters each |
| Description and footer | 4,096 and 2,048 characters respectively |
| Fields | 25 per embed, each value up to 1,024 characters |
| Buttons | 5 with single-line labels up to 80 characters and a combined `messageId:buttonId` up to 100 characters |

Use `#RRGGBB` for an optional embed color and `inline: true` to place fields side by side where space permits. Buttons need an ID unique within their template, a label, a style of `primary`, `secondary` or `success` and one action.

- `respond` displays the configured `response` locally.
- `open` navigates to another readable draft by `messageId`.
- `verify` simulates rule confirmation in the configured rules channel. It checks role hierarchy and sensitive access changes. The button is omitted when `community.json` has no verification rule. With a saved rule and the module switched off, the JSON preview marks the action and button component with `"disabled": true`.

Reading requires view and history access. Timed-out samples cannot use buttons. Posting requires the simulated bot's channel or thread posting permission, plus `EmbedLinks` for embeds. The [permission model](permissions.md) also checks thread membership, locks and whether a reply would reopen an archive. The simulation makes no live access checks.
