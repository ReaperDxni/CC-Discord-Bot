# Development

Use Node.js 24+ and npm in the repository root. Run `npm ci --ignore-scripts` to install the lockfile. Installation needs registry access or cached packages including the platform-specific esbuild binary. Subsequent checks run locally.

| Command | Result |
| --- | --- |
| `npm run bot` | Validate [Bot Management](configuration.md#bot-management) settings and review offline warnings. Append `-- --json` for structured output. |
| `npm run plan` | Validate configuration and print the empty-server plan. |
| `npm run simulate` | Create synthetic resources, compare again and print a role access matrix. |
| `npm run snapshot -- before` | Save a simulated server to a new `.local/before.snapshot.json`. |
| `npm run plan -- .local/before.snapshot.json` | Review structured differences. Append `--json` for JSON output and use `npm run --silent` to suppress the npm header. |
| `npm run simulate -- .local/before.snapshot.json` | Rehearse on a copy and verify a clean second pass. |
| `npm run security` | Run the [offline security audit](security-audit.md) and review findings by severity. Use `npm run --silent security -- --json` for JSON output. |
| `npm run permissions` | Check [offline permissions](permissions.md), private visibility and the simulated bot hierarchy. Append `-- tester channel-feedback` to inspect thread access or `-- --compare-role player role-orchard-tester` to preview a role change. |
| `npm run messages` | Build and test the [standalone message preview](messages.md#try-a-session) at `.local/messages.html`. Run `npm run messages -- rules newcomer` for a terminal preview. |
| `npm run welcome -- Alex` | Preview a [synthetic join](community.md) using the saved server and community settings. |
| `npm run verify` | Simulate a new member before, during and after rule confirmation. |
| `npm run practice` | Rehearse tickets, warnings, timeout expiry, events and polls using sample profiles. |
| `npm run db -- demo` | Open the separate [offline SQLite demo](database.md). Database tests use fresh temporary files and a separate Node process. |
| `npm run designer` | Build a standalone file at `.local/designer.html`. Open it directly in a modern browser. |
| `npm test` | Run Node tests with simulated state and mock writes. |
| `npm run check` | Run strict type checking, tests, the advisory security audit, preview, simulation, message preview and designer build. This is also the CI entry point. |

## Issue and pull request workflow

1. Open a GitHub issue **before the first commit** of each change, including follow-up fixes. Describe the outcome and how to verify it.
2. Start a dedicated branch from current `main`, for example `fix/123-module-health`. Include `Refs #123` in the body of each Conventional Commit. When using Mango, select the review branch before starting work so its automatic push goes to that branch.
3. Run `npm run check` from the root. Exercise affected failure paths and UI flows offline with synthetic data. Follow [SECURITY.md](../SECURITY.md) and keep generated files, private reports and credentials out of commits and review evidence.
4. Push the branch and open a pull request against `main`. Use the [PR template](../.github/pull_request_template.md) to link the issue, describe the diff and record results. Use `Refs #123` when Mango manages closure. For earlier work already on `main`, list its issues separately and link a comparison between fixed commits.
5. Review **Files changed** and resolve feedback. After each revision, confirm that [Offline checks](../.github/workflows/check.yml) succeeded for the latest commit on the `pull_request` event. Open the **preview** job and verify both `npm ci --ignore-scripts` and `npm run check`. A successful `push` run alone is insufficient. Resolve outstanding review findings and respect any requested hold.
6. Use **Squash and merge** for each completed bot PR. Merge prerequisites first. If the branch changes, review the new diff and wait for its checks again. Verify the target is `main` and pin the reviewed head, for example with `gh pr merge <number> --squash --match-head-commit <reviewed-sha>`. Never override branch protections or review requirements.
7. Confirm the merge on GitHub and check the delivered changes on `main`. Close only tasks fulfilled by that work. A `Refs #123` reference leaves the issue open. Keep tracking issues open until all dependent work is complete.

When the Orchestrator owns publication, let it perform the GitHub operations. If the run only submits PRs, the lead handling final delivery completes the remaining steps with repository access. Report a blocked merge or missing access explicitly. GitHub Actions only runs validation and tests.

## Workspace development

The root scripts forward bot commands to `apps/cc-bot`. The repository root remains the location of `config/server.json`, the optional live-only `.env` and the generated `.local/designer.html`. Run focused checks from the root with

```sh
npm run typecheck
npm test --workspace=packages/discord-core
npm test --workspace=packages/discord-community
npm test --workspace=apps/cc-bot
npm run simulate --workspace=apps/cc-bot
```

Add dependencies to the consuming workspace and commit the root lockfile. Each workspace with executable code should define a test script. The root test command runs all defined workspace test scripts. The source uses Node's TypeScript support directly through local workspace links.

Use `parseConfig(text)` for JSON files to detect duplicate keys and enforce byte limits. Use `serialize(config)` for canonical V1 output. The public `schema` also accepts already decoded objects and normalizes legacy input. For example, the following code runs in a TypeScript module in a consuming workspace.

```ts
import { schema, simulate } from '@reaperdxni/discord-core'

const config = schema.parse({
  roles: ['Host'],
  categories: [{ name: 'Events', access: 'announcements', roles: ['Host'], text: ['updates'] }],
})
const { created, remaining } = await simulate(config)
```

The legacy example produces a V1 configuration. The simulation creates three resources in memory and finds zero pending changes on the second pass. Keep application-specific file loading and messages outside the library. Test live behavior with a fake `DiscordApi` from the separate `@reaperdxni/discord-core/live` entry point.

## Standalone CC designer workflow

1. Run `npm run designer` and open `.local/designer.html`. **Overview** shows the [module report](configuration.md#module-readiness) for the bundled configuration, with shortcuts to the affected views. Projects without Bot Management show **Unchecked**. Rebuild after changing repository files. A failed build leaves any previous preview out of date.
2. Choose **Access matrix** under **Server design**. On a narrow screen use **Open menu**, then press Escape to dismiss the menu or select a view. Select a role in **View as** to filter the channel tree. **All channels** shows the whole draft. The matrix always shows all roles. On narrow screens the tree appears above the matrix.
3. Select a category or use **+**. Edit each channel row and choose the policy. Existing channel IDs and settings survive name edits. **Edit JSON** supports the full schema, including roles, ordering and removing draft entries.
4. Choose **Update draft** to validate and simulate. Inspect **Draft changes** against the embedded baseline. Matching IDs reveal renames and moves. Changing an ID appears as a removal and an addition. These are configuration differences only.
5. In **Server plan**, compare against a simulated server, inspect risks and test the proposed changes. See [offline scenarios](scenarios.md) for snapshots and Discord observation imports.
6. **Export JSON** downloads server.json. Closing or refreshing loses in-memory changes. Reopen an export by pasting its contents in **Edit JSON**. Review the export before replacing the repository file. Inspect the Git diff and run `npm run check` again.

## Cross-tool browser check

From the bot repository root, supply the directory of a trusted Discord Server Designer 0.2.0 or newer checkout with its built files and development dependencies installed. The check uses Vue and Playwright from that checkout. Install Chromium with Playwright there or set `CHROMIUM` to an existing browser executable.

```sh
npm run check:mango -- "/path/to/mango-plugins/plugins/discord-server-designer"
```

The Updates exercise checks review invalidation, blocked destinations, template reuse, scheduled publication and disabled replay at 1366px and 375px. The giveaway exercise checks scheduling, role restrictions, entry and withdrawal, draws, rerolls and disabled history at 1366px and 375px. The suggestion exercise checks private review, clarification, publication, search, vote changes and disabled replay at 1366px and 375px. The bug exercise covers urgent review, revision, private duplicate confirmation, article links and disabled replay at 1366px and 375px. The knowledge exercise builds separate enabled and disabled fixtures and checks publishing, recovery, ratings and ticket submission at desktop and mobile widths. The other dashboard workflows share one CC preview built in a temporary synthetic project with all modules enabled. Each opens a fresh offline browser. The check leaves the repository configuration and `.local/designer.html` untouched. Use `npm run designer` separately to refresh your own preview.

A minimal Mango host exposes one synthetic file in memory. The first test renames and reorders roles, uses undo and redo, moves a channel into a private category, reviews the file and checks that the bot interprets its access correctly. It also checks malformed input, role name reuse, category creation, export, reset, reimport and a file change event back in Mango. It verifies that a missing welcome target blocks export, a synthetic welcome message exports without the sample name and private references block the preview. When a replacement layout no longer matches the permission samples, the test checks that verification stays unavailable.

Dashboard tests check status cards, diagnostic links, pending changes, blocked onboarding exports and reset at desktop and 375-pixel widths. They follow keyboard focus through menu resizing, category edits, channel removal and simulator actions. Unsent form entries must survive unrelated changes and remain separate by profile and record.

The [Staff workspace](practice.md#staff-workspace) test opens each kind of record by keyboard, including a case hidden by a previous filter. It checks queue counts before returning from a decision, confirms updated activity totals and verifies that switching profiles removes restricted content. The mixed workspace exercise builds enabled and disabled fixtures at 1366 and 375 pixels. It checks all ten queues, event and poll deadlines, confirmation cancellation, error recovery, private drafts and unchanged read-only history. The separate [offline rollout tests](../apps/cc-bot/tests/rollout.test.ts) run in `npm run check` without Chromium.

The observation test imports a fictional capture, resolves duplicate names by ID, checks the exported bindings in the CLI and rejects stale or cross-guild matches. Another test compares the rendered Overview and CLI after saved switch and permission changes and checks correction focus in Welcome. The snapshot test checks export, loading, rehearsal, conflicts, narrow viewports and invalid input recovery. The ticket test uses the bundled fictional player, tester and moderator to check ticket visibility, assignment, transcript export, warnings, timeouts and clearing state on reload. The activities test exercises the event queue, vote changes and deadlines, retired application controls and narrow screens. The simulation history test checks staff controls, saving and resuming after reload, file transfer, failed imports and local save removal.

When the trusted checkout includes the Bot Management source adapter, a separate compatibility test runs that adapter and the bot command against the same temporary synthetic project. It compares all seven states, module values and delivery warnings, including a stale message destination. Older checkouts skip this test. Another test builds both standalone pages from a temporary synthetic project with all modules disabled and then re-enabled. It checks keyboard navigation at 375 pixels, disabled actions and a successful confirmation after rebuilding.

The verification test checks both community exports with the rule required and optional, including a project without an opt-in. It removes and restores `ManageRoles` in a temporary permission fixture and checks the disabled and successful confirmation states.

With Designer 0.9.0 or later, the final test opens an opted-in synthetic workspace in the built plugin. It disables verification, reviews the change, saves and reloads. The host accepts writes only to the module file. The test copies the exact saved text into the temporary project and reopens it in a fresh browser context. It checks the switch, the JSON summary and the offline verification command. It repeats the workflow to re-enable verification and confirm the simulated role assignment.

This covers the built plugin and the bot's offline paths. Native Mango filesystem permissions, live Discord state and permanent bot processes are outside the check. The standard `npm run check` remains independent of any plugin checkout.

## Verification

For UI changes, open the generated file with the network disabled. Check a player and tester view, invalid names and duplicate IDs, malformed JSON, adding a private category, draft comparison, export, reimport and reset. Verify that only the local file loads and test a narrow viewport. CI currently builds the page and tests core behavior. Browser checks run separately from CI.

Use synthetic data for new scenarios. `simulate(config, initial)` accepts a trusted in-memory snapshot, clones it and fails on conflicts. Use the existing mock adapter tests for confirmation behavior. Do not connect a test to Discord. Keep project text and commit messages in English.
