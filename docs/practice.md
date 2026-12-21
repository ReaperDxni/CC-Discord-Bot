# Community simulator

Run `npm run designer` and open `.local/designer.html`. Open **Tickets**, **Moderation**, **Events** or **Polls**. Append `#tickets`, `#moderation`, `#events` or `#polls` to the file URL to open a view directly. The separate Mango Designer also offers these exercises in the simulation section of the sidebar.

Only use fictional examples. **Act as** switches the synthetic account across all exercises and the staff workspace. **View as** in the server preview independently filters the server tree. The example uses [permission profiles](../config/permissions.json) and the current layout. A draft with incompatible role IDs or channel overrides blocks these views until you restore matching IDs. Rebuild the preview after editing the fixture on disk.

Unsent form entries stay in memory for the current exercise and sample profile. Switching views or updating the same server layout keeps them available. Ticket replies and review notes belong to individual records. Successful submissions clear the submitted fields. Reloading, replacing the simulation or starting an exercise for a different server clears unfinished entries. Simulation saves and exports include only recorded actions.

## Staff workspace

Open **Community simulator → Staff workspace** in the standalone Designer or append `#workload` to the file URL. A new simulation starts empty. Use **Act as** to choose **moderator** or **team**. Only active staff can see queues, deadlines and activity totals. The workspace uses the same session as the community exercises.

1. As **player**, [open a ticket](#ticket-walkthrough). As **tester**, [report a member](#moderation-walkthrough).
2. Switch to **moderator**. Open the **Staff workspace** shortcut. Select a record number to focus its details. Opening a case clears filters that would hide it. Claimed reports stay pending through investigation. Claiming a ticket moves it to **Assigned tickets** until it is closed or released.
3. Resolve the report with a warning and submit an appeal as the affected member. Return as staff. Urgent bugs come first when enabled or retained in history. Open appeals, pending reports, unassigned tickets and assigned tickets follow. Use **Filter by queue** to narrow the list. The filter resets when changing profiles or replacing the session. Use **Clear filter** to return to all populated queues. Selecting an empty queue shows its empty state. Disabled queues with saved tasks remain read-only and count toward the total. A decision updates the counts immediately. Use the shortcut to return without reloading.
4. [Schedule an event and create a poll](#events-and-polls). Their deadlines appear in chronological order, separately from the task total. Opening a deadline takes you to the matching card. Advancing the shared clock removes elapsed deadlines.
5. Switch to **tester**. The report and queues disappear. Individual exercises still show records that profile can access. Anyone with the file can select a staff profile, so keep the page and saves private.

With the optional [extensions](configuration.md) enabled, the same workspace also shows bugs awaiting review, giveaways, scheduled updates, pending suggestions and article drafts. Each urgent bug counts once. Both bug queues sort by staff priority and then oldest submission. Giveaways sort by activation time while scheduled and by end time when active, expired or awaiting a draw. The queue shows the start or end minute and the time remaining. **Activation due** means staff must still open entries. A closed entry window still needs a staff decision. Scheduled updates show the earliest due time first and use the simulation clock. Other queues start with the oldest request or open revision. Press Enter on a record to move focus to its details. Returning keeps the filter for the same profile.

**Activity report** summarizes records visible to the selected profile, including only eligible cases. Reopened tickets leave the closed count. Registrations and waitlists exclude cancelled events. Vote totals count current selections across open and closed polls. The report omits identities, individual choices, messages and reasons. It is a snapshot of the simulation. The [simulation save](#save-and-resume) includes private details.

## Knowledge base

Set `modules.knowledgeBase` to `true` in `config/extensions.json` in an opted-in project. Rebuild with `npm run designer` and open `.local/designer.html#knowledge`. Use fictional content only. This workflow is local to the CC preview.

1. Choose **moderator** and **New article**. Choose FAQ, Known bug, Troubleshooting guide, Workaround or Resolved issue. Add a title, category and body. Optionally enter comma-separated tags and affected versions.
2. **Save draft** adds an item to **Staff workspace → Article drafts**. Open the item and confirm **Publish article**. Later edits remain private until published. Recovering a previous revision creates another private draft and preserves the entire history.
3. Choose **player** and search by keyword with an optional version. In **Tickets**, type a subject and message. Up to three published matches appear before submission. The local search favors title and tag matches over body text, accounts for category and version, and breaks ties by article ID. An explicit version takes precedence. Measurements such as “2.5 weeks ago” and ambiguous release ranges do not select a single version. It uses the current form without searching ticket history.
4. Choose **Helpful** or **Unhelpful** to rate the visible revision. Changing a vote replaces that profile’s rating. Staff can inspect totals by revision. **Open ticket** remains available regardless of matches or ratings when ticket submission is allowed.

Disabling the extension stops edits, publication, ratings and automatic recommendations. Existing authorized reads and simulation replay remain available. Treat saved exercises as private because they contain staff drafts and individual feedback. Browser exercises never load SQLite records.

## Module switches

In a project with [Bot Management](configuration.md#bot-management), the saved switches in `config/bot.json` control tickets, moderation, events and polls independently. Rebuild the standalone preview after changing the file. The command line reloads it on each run. Projects without the opt-in keep the original exercises.

A disabled module blocks new actions, including replies, reversals, withdrawals and cancellations. Blocked commands leave the action history untouched. Existing visibility rules still apply to lists, transcripts and case history. Staff can advance the shared clock even with moderation disabled. Active timeouts still restrict members until expiry.

## Events and polls

1. Choose **moderator** under **Act as**. In **Events**, enter a title, number of places (1–500) and time to start (1–1,440 simulated minutes). Choose **Create event**.
2. Switch profiles to register. When the event fills up, the next member joins a waitlist. Leaving frees a spot for the first waiting member. Only staff see the full roster. Cancelling or reaching the start time freezes registration.
3. In **Polls**, staff can create a question with 2–8 distinct answers, one per line. Each member can change or withdraw a single vote before closing. Results show counts, percentages and the current profile's selection. Staff can close voting early.
4. **Advance clock** shows the current and target minutes before you confirm. Advancing cannot be undone. Events may start, polls and giveaway entries may close, timeouts may expire and scheduled updates may become due. **Cancel event** and **Close poll** ask you to verify the number and title. Dismissing a confirmation keeps your draft and keyboard focus on the action. Nothing advances in the background. A timed-out profile cannot register, leave or vote. Existing registrations and votes stay in place.

## Historical applications

Playtesting is retired. Valid application actions in old saves replay in their original order with the original profile checks, even when the legacy switch is off. New submissions, reviews and withdrawals are blocked. Existing roles, channels and IDs remain in the layout.

## Ticket walkthrough

1. Act as **player**. Choose Support, Bug report or Application. Enter a subject and message and select **Open ticket**.
2. Switch to **tester**. The conversation disappears. Switch to **moderator** and choose **Claim ticket**.
3. Reply or release the ticket for another operator. Only the assigned operator can resolve the ticket. Enter a resolution and select **Close ticket**.
4. Switch back to **player** to read the resolution. A staff account other than the requester can reopen a closed ticket for a fresh assignment.
5. **Export transcript** downloads the selected ticket as JSON including its history. The requester and sample staff can do this. Ticket text is plain text and may contain private information. Keep downloads private.

The preview does not create Discord channels. Switching profiles demonstrates filtering in one browser session. Anyone using the page can choose any sample account.

## Moderation walkthrough

Use fictional details in the standalone Designer. Each explanation takes 1–500 characters on one line.

1. Act as **tester**. Choose **player** under **Reported member**, enter **Report details** and select **Submit report**. Members can report someone eligible for moderation by active staff. A timed-out profile cannot send a report.
2. Switch to **moderator**. In **Case queue**, filter by **player**, **Open** and **Report**. Select **Claim report**, enter an **Investigation note** and choose **Add note**. Only the assigned operator can add notes or resolve the report. Eligible staff can inspect its history. When an action would hide the updated case, the filters reset.
3. Choose **Timeout**, set a duration, enter a **Decision reason** and select **Resolve report**. Check the case number, member and duration before confirming. If you have a pending investigation note, resolving saves it privately with the decision. A warning also creates an appealable decision. A dismissal closes the report without imposing a penalty. Keep reporter details out of member-visible explanations.
4. Act as **player**. Under **My decisions**, enter an appeal reason and select **Submit appeal for case** with the matching number. Members see their own warnings, timeouts, reviews and reversals. Reporter identity and investigation notes stay out of this view. One appeal is available per active decision, including during a timeout.
5. Switch to **team**. Filter by **Appealed**. Choose **Overturned**, give a **Review reason** and select **Review appeal**. Confirm the case, member and final decision. Filter by **player**, **Revoked** and **Timeout** to see the full sequence under the original case number. Overturning ends that timeout immediately. Upholding preserves the original decision. Pending appeals remain reviewable after expiry and never extend a timeout.

### Spam and raid protection

Open **Moderation** in the standalone Designer. Act as **moderator** with the moderation module enabled. The simulator uses fictional events and a separate timeline in seconds. Running it leaves the exercise clock, case queue and member access unchanged.

1. Select **Message flood** and choose **Run preview**. At +4 seconds the fifth message triggers a finding. Each row compares your rules with the defaults.
2. Open **Edit rules and exemptions**. Change the message flood threshold to 6 and run again. All five messages now pass. **Reset to defaults** restores every rule and clears your exemptions.
3. Run **Sudden joins**. Choose an eligible participant in the detected window before selecting **Create review case**. A join burst is a server-wide signal. Joining alone establishes no fault. This sample uses up to five other profiles. For smaller rosters, reduce the threshold to test a detection.
4. Inspect the selected open report in **Case queue**. It starts unassigned and follows the ordinary claim and investigation workflow. A finding never issues a warning, times anyone out or deletes anything.

Each open protection report identifies its scenario, rule and event number. For example, `[Protection links/flood/1]` marks a flood detection on the first event in **Suspicious link**. A member can have a separate report for the first event in **Normal conversation**. Repeating the same finding for that member is blocked while its report remains open, even after changing settings or resuming a saved exercise.

| Rule | Default threshold | Rolling window | Counted activity |
| --- | ---: | ---: | --- |
| Message flood | 5 | 10 s | Messages from one member |
| Repeated content | 3 | 30 s | Matching messages from one member after Unicode, case and whitespace normalization |
| Excessive mentions | 5 | 10 s | User, role, `@here` and `@everyone` mentions from one member |
| Suspicious links | 1 | 60 s | HTTP or HTTPS links from one member to a listed host or subdomain, initially `blocked.example` |
| Distinct joins | 5 | 30 s | Different members joining across the server |

Rules trigger when the count reaches or exceeds the threshold. An event expires exactly one window after its timestamp. **Expired repeat window** demonstrates this at 30 seconds. **Normal conversation** stays below the defaults. Exempt members are excluded from all counts. **Exempt member activity** automatically exempts the sender in both comparisons. To test your own exemption, select the sender shown in **Message flood** under **Exempt members**.

Toggle rules individually and use whole numbers from 1 to 1,000 for thresholds and 1 to 86,400 for windows in seconds. The host list accepts up to 100 unique comma-separated hostnames. The simulator never visits links. Rule edits stay in memory per staff profile. Only explicitly created reports enter simulation history. Detection summaries omit message text, URLs and credentials.

### Direct staff actions

1. Act as **moderator**. Select a member, choose **Warning** or **Timeout**, enter a reason and select **Simulate action**. Warnings take effect immediately without an automatic penalty. In the standalone preview, check the member and duration (1–1,440 minutes) before confirming a timeout.
2. Check the member's posting and voice counts. During a timeout the profile can still read its own tickets but cannot submit or reply. Try switching profiles.
3. Return to staff. **Advance clock** moves the shared exercise clock forward for every case. The clock stays fixed between clicks. Alternatively, enter a reason and choose **Revoke**. In the standalone preview, verify the member and case number before confirming. Revoking a timeout ends it immediately. The original decision and reversal both remain in case history. Cancelling either dialog keeps your entries and returns focus to the button.

The project marker identifies operators through `administration.staffRoleIds`. The Orchard Club example uses `role-orchard-moderator` and `role-orchard-team`. Operators can review cases only for eligible lower-ranked profiles. Staff, owners, administrators, equal and higher ranks are excluded as targets. These assumptions are for testing and authorize no live operation. The calculation uses the fixture hierarchy and permission engine, independently of the simpler sidebar and matrix. It leaves server roles, fixture data and community settings unchanged.

## Save and resume

Select an active staff profile such as **moderator** under **Act as**. Open **Simulation progress** in the standalone preview or **Progress** in the local Mango Designer 0.6.0 build.

- Changing the server name through **Edit JSON** or **Reset draft** starts a fresh exercise. The standalone preview asks for confirmation if the exercise has actions or unfinished drafts. Cancel to keep working. If the JSON editor is still open, copy any proposed changes before closing it. Copy unfinished fields separately and use **Export simulation** as staff for completed actions. Switching servers keeps existing browser saves. Return to the original server name and choose **Resume saved** to recover the last local save.
- Choose **Save locally** before reloading, changing server or closing the page. Return to the same project and choose **Resume saved** to check the action count and clock before confirming. Unfinished forms are discarded on restore. **Remove local save** leaves the open exercise intact.
- In the standalone preview, **Save locally** replays the exercise against both the current draft and the layout bundled in the HTML file. A different server name or failed replay leaves the previous save and active exercise intact. For example, an update reviewed for a draft-only channel may fail after reload. Before reloading, export the simulation privately and keep a copy of the compatible layout. Restore that layout before importing the simulation. To recover the previous local save, reload the original preview and choose **Resume saved**.
- Use **Export simulation** and **Import simulation** to move an exercise between compatible versions. Open saves containing new moderation commands in this standalone Designer. Older tools, including plugin builds without these commands, may reject them. Each stores its own local copy. The browser uses local storage for this page path and server name. Browsers may restrict storage for local files or clear it later. Keep a file backup.
- The version 1 file records successful actions for tickets, cases, signups, polls, applications and time advances. It accepts up to 2,000 actions and 800,000 UTF-8 bytes. The server name and ordered profile setup must match. The standalone preview replays actions in order in a separate session, checking each actor, input, timeout and state transition. The standalone preview brings size and encoding errors into view without moving focus away from **Import simulation**. A failed import or cancelled confirmation leaves the current exercise and its drafts intact.
- You can resume an exercise after disabling a module. Its history stays available to authorized profiles. For example, with **Polls** off, players can see the results and their own previous selection. They cannot change their vote. Staff can still work on tickets if **Tickets** is enabled. Historical applications remain read-only regardless of the legacy switch.
- Use fictional examples. The unencrypted backup includes every participant's activity, including private ticket text, reporter identities, investigation notes, appeal reasons and votes. Save layout and community changes separately. Neither server.json nor community.json exports include practice activity.

Live identity checks, private channel provisioning, retention, durable audit storage and delivery require separate design and approval.

## Command line

`npm run practice` rehearses a ticket, warning reversal, timeout expiry, event registration and vote. It lists disabled exercises and skips their actions and checks. Running an exercise needs one active example operator and an eligible member in the fixture. With a second active non-staff profile, the warning starts with a report and includes staff investigation and appeal review. The command does not read credentials, create files or contact Discord.

## Bug reports

Enable [bug reporting](configuration.md#bug-triage-settings), run `npm run designer` and open `.local/designer.html`. Enable `knowledgeBase` for pre-submission article suggestions and feedback. Browser progress remains separate from SQLite. Backups contain every profile's reports and private staff notes.

1. As a player open **Bug reports** and enter “Orchard save vanished after harvest”. Add version, platform, steps, expected and actual behavior, frequency and up to five evidence references as available. References are plain text. You can proceed even when a solution matches.
2. Submit and switch to an active staff profile. Open **Staff workspace** and select the urgent item. Urgent items count once even when awaiting review. Compare quality, severity, confidence and the specific requests. Assign a reviewer, set priority and add a private note. Request **Needs Information** with a reporter-safe explanation.
3. Switch back to the player, read the simulated notification and resubmit with additional details under the same ID. Staff can confirm, investigate, link a published article, explain a fix and close the report. Closed history stays readable. Disabling the extension blocks new changes.
4. Only staff can see similar reports. Mark a second player's report as a duplicate with a public-safe explanation. Clearing the selection or choosing another original clears the duplicate explanation. If the original changes before confirmation, review it again, reselect it and enter a fresh explanation. Older exercises resolve the original at the time of the recorded decision during import. That player can confirm from their own copy without opening the original. Never copy private details into an explanation.

Quality counts supplied fields, specificity and reproduction details. Conflicts reduce confidence and prevent a ready recommendation. Local English impact rules flag possible crashes and save damage independently of quality. For example, “Click [No] crashes” flags a crash while “No crash or data loss” denies both incidents. “No crash and lost all progress” still flags the lost progress. Earlier urgent signals survive edits on unresolved reports. Matching is heuristic and may miss unfamiliar wording. Staff decide the status. No score rejects or discards a report, and no notification contacts Discord.

## Suggestions

Set `modules.suggestions` to true in `config/extensions.json`. Run `npm run practice` for a scripted vote change or rebuild with `npm run designer` and open `.local/designer.html`. Use fictional details only. Local saves and exports include all private decisions, notes and votes.

1. In **Community simulator → Suggestions**, select **player** and **New suggestion**. Describe the problem and proposed improvement. Find the stable ID under **My suggestions**. Switch to **tester** and verify that the submission is absent from public search.
2. As **moderator**, open **Pending suggestions** in **Staff workspace**. Request clarification to return the task to its author. Revise as **player** to return the same ID to review. Staff can also mark duplicates or decline with an explanation.
3. Review all fields before publishing. The author sees decision explanations. Only staff see private notes. Use **Public response** to address everyone. Related IDs become visible to readers only for published targets.
4. As **tester**, search **Published** by text, status or category. Change an upvote to a downvote. Each eligible profile has one active vote per open suggestion. Votes never change the development status. Final decisions close voting and retain the history.

Disabling suggestions leaves authorized records readable after restore. Browser exercises and SQLite records remain independent.

## Giveaways

Set `modules.giveaways` to `true` in `config/extensions.json` and run `npm run designer`. Open `.local/designer.html` offline. Run `npm run practice` for a terminal rehearsal.

1. Open **Community simulator → Giveaways** as **moderator**. Choose **New giveaway** and describe a fictional prize. Never enter real keys. Try a start at minute 5, end at minute 10 and one winner. Save the draft and schedule it.
2. Open the scheduled record in **Staff workspace**. Advance the shared clock to the start and activate it. Staff explicitly activate and end giveaways. The clock also affects other exercises.
3. Enter as **player** and **tester**. All required roles must be present and any excluded role blocks entry. Withdraw and re-enter before the end. At the end minute both actions close even if staff have not ended the giveaway.
4. As **moderator**, end the giveaway and confirm the draw. Eligibility is checked again, including current timeouts. An insufficient pool leaves results unchanged. Web Crypto supplies unbiased random indices for sampling without replacement. Switch profiles to see personal simulated announcements.
5. Give a reason and confirm a reroll to replace the entire winning set. All previous winners are excluded. Only staff see participant lists and the full history. Cancellation is available before a draw.

Disabling the extension preserves authorized history and blocks new actions. Browser saves include private participation data and recorded results. Replay checks consistency without drawing again. Editable exercises provide no proof of authenticity and never write to SQLite. There is no background scheduler or Discord delivery.

## Notification roles

To try the exercise without changing saved files, run this from the workspace root. It builds a temporary Orchard Club preview with fictional roles and no network access.

```sh
node --input-type=module <<'JS'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfRoleFixture } from './apps/cc-bot/tests/dashboard-self-roles.mjs'
import { offlineCommand } from './apps/cc-bot/tests/offline-project.ts'
const dir = mkdtempSync(join(tmpdir(), 'orchard-'))
await selfRoleFixture(dir, true)
offlineCommand(dir, 'designer/build', 0)
console.log(join(dir, '.local/designer.html'))
JS
```

Open the printed file and choose **Notification roles** as **player**. Preview **Add Patch notes**, then confirm. Monthly digest becomes unavailable across panels. Add New releases to reach the limit. Remove Patch notes to free a slot. Switch to newcomer to see an externally assigned choice that counts toward the limit and cannot be removed here.

For a [configured project](configuration.md#notification-panels), rebuild with `npm run designer` and open `.local/designer.html`. The CLI exercises one eligible choice with `npm run practice`. The permission model rejects staff, tester, verification, managed, privileged, restricted and hierarchy-blocked roles even if other grants mask the effect. Each action checks membership and effective server, channel and thread access. Notification choices are isolated preferences and do not provide giveaway eligibility or other privileges.

Staff can save and restore the exercise. Imports recheck each command against current rules. Revert incompatible draft edits to review prior selections. Turning the switch off preserves read-only selections with the same panel configuration. Browser saves are separate from [SQLite](database.md).

## Updates

Enable `modules.updates` in `config/extensions.json`, run `npm run designer` and open `.local/designer.html`. Use fictional content only. The saved exercise contains all staff drafts and templates in plain text. The standalone `.local/messages.html` reads its own catalog and has no access to the exercise.

1. Choose **Updates** and act as **moderator**. Start a new announcement, patch notes, development update or maintenance notice. Enter a title and message. Optionally add a version and sections with headings and changes.
2. Select a public text or announcement destination by its stable ID. A new member needs channel visibility and message history. The bot needs SendMessages and EmbedLinks. Overview summarizes the saved layout. **Preview message** checks the current draft layout. A blocked channel can hold a draft for diagnosis. Avoid raw mentions. Only eligible roles from the notification panels can appear as optional references. They never ping anyone.
3. Save a named template for reuse or save a draft. Check the preview and choose **Mark reviewed**. Editing a reviewed or scheduled record clears approval and any deadline. Published and cancelled records retain their history. If another staff profile finalizes an update while you edit it, use **Recover as new update** to keep your changes in a separate draft. Saving only a template leaves approval intact.
4. Publish immediately in the simulation or enter a future minute measured from the start of the exercise and choose **Schedule update**. Open the record from **Staff workspace**. Advance the shared clock, then confirm **Simulate due publication**. Reaching the deadline alone sends nothing. No background process runs.
5. Export the exercise to resume it later with compatible profiles and permissions. Disabling updates preserves staff access to validated history and blocks new actions. Browser exercises never write to SQLite.
