# Offline server scenarios

A scenario compares a **server baseline** with the **desired layout**. Start with a simulation, a local snapshot or a Discord observation with reviewed bindings. The target is the current browser draft or the saved `config/server.json` in the CLI. Keep this direction in mind when reading Before and After.

## In the CC preview

1. Run `npm run designer` and open `.local/designer.html`. **Server plan** starts with a server built from the bundled configuration.
2. Rename a channel using the category form. Keep its ID. Open **Server plan** and expand the rename to inspect the old and new names. Moving it to a private category in **Edit JSON** also proposes access changes.
3. Choose **Test changes**. The core rehearses the plan on a copy and compares again. The baseline stays unchanged, so the same differences remain visible for review.
4. Use **Export draft snapshot** to save a simulated server from the current design. **Load snapshot** selects a baseline without replacing the draft. An invalid snapshot clears a simulated plan. While reviewing an observation, a rejected import preserves the active comparison and links. **Use bundled server** restores the original baseline. **Reset draft** affects only the design.

**Draft changes** compares design files, including server metadata and removed entries. **Export JSON** saves a Designer V1 configuration for Mango. **Server plan** covers roles, categories, channels, their order, channel settings and access rules. Removed entries appear as preserved resources. The plan excludes server metadata, messages, member data and history.

## Compare a Discord observation

Try this offline with the bundled layout and [fictional Orchard Club observation](../apps/cc-bot/tests/fixtures/orchard-observation.json). Observations can contain sensitive topics and access rules. Use trusted files and keep them and the downloaded bindings private.

1. Open **Server plan → Import observation** and select `apps/cc-bot/tests/fixtures/orchard-observation.json`. Check the guild ID and capture time. Each new observation starts without links.
2. In **Matches**, select **Choose match** for **Orchard Host** and select **Orchard Guide**. Link **Start Here** to **Start here** and **welcome** to **greetings**. Names can change. Review the ID, resource type and category before linking.
3. Open **Differences** to inspect the blocked **rules** entry. Two observed channels share its name. For this example, return to **Matches** and link **rules** to the ID ending in **675**. The other channel remains unmanaged. With real data, leave uncertain identities unresolved.
4. Review the linked items using the **Linked** filter. Inspect **Differences** again and expand the renames, access changes and preserved resources. An unlinked draft entry can appear as a creation. **Test changes** runs on a copy and reports zero remaining changes for this example.
5. Choose **Export bindings** to download `server.bindings.json`. To repeat the comparison, put a copy of the example at `observations/before.observation.json` and the export at `observations/server.bindings.json`. Use unused filenames and avoid overwriting existing files. Run `npm run compare -- before server` from the repository root. Expect four linked resources and three preserved. The CLI uses saved `config/server.json`. Unsaved browser edits can produce a different plan.
6. In a fresh session, import the observation first and choose **Import bindings**. The V1 file contains a guild ID and pairs of Designer and Discord IDs. Duplicate, missing, integration-managed, incompatible or cross-guild links reject the entire import. Renames and moves retain the link. If a draft edit removes an ID or changes its type, restore the draft entry or explicitly unlink affected resources.

Closing the page discards in-memory links. **Export draft snapshot** saves only the simulated design. Neither captures nor bindings enter the live writer.

## With the CLI and Mango

Before editing the linked design in Mango, save a baseline at the bot repository root.

```sh
npm run snapshot -- before
```

Save the edited design in Mango. Run the following in the bot repository.

```sh
npm run plan -- .local/before.snapshot.json
npm run --silent plan -- .local/before.snapshot.json --json
npm run simulate -- .local/before.snapshot.json
```

Use a new name for each baseline. Names allow 1–64 letters, digits, underscores or hyphens. The default name is `server`. The command creates a new file under the ignored `.local/` directory and refuses to overwrite an existing one. Input paths resolve from the repository root and must point to a JSON file inside it. Keep snapshots local. Use only synthetic data.

For a reproducible empty-server test, compare against `apps/cc-bot/tests/fixtures/empty.snapshot.json`. To test drift without changing the design, edit a copy of a snapshot. Change a name while keeping its IDs, or remove a leaf channel. Removing a category or role requires updating dependent references in the fixture too.

## Reading the plan

Each change lists its resource ID, action, reason, risk, previous and proposed values, and any required parent or role IDs. Order is compared within the role list, category list and each category's children. Only retained siblings participate in order differences.

| Risk | Interpretation |
| --- | --- |
| `low` | Rename a bound object or create a category or channel without access overrides. |
| `review` | Review a role creation, restricted creation, move, settings, order or access change. Inspect private visibility in particular. |
| `blocked` | Investigate an identity collision, incompatible type, integration role or capacity conflict. The entire rehearsal stops. |

The JSON plan exposes `changes`, `unmanaged` and `blocked`. Planning succeeds even when it reports conflicts. Check `blocked` in scripts. Rehearsal fails on conflicts or a nonzero second pass. Without blockers it tests both low-risk and review changes in memory. Risk labels grant no authorization. No command in this workflow reads credentials, contacts Discord, deletes resources, accepts an execution plan or writes back to the input file.

## Snapshot format

The V1 envelope contains `version: 1`, `kind: "offline-snapshot"` and a `state` object with fixed `offline-guild` and `offline-bot` identities, roles and channels. The core validates the envelope, duplicate keys, field types, size (32 MB), unique IDs, parent and role references, supported channel types and settings.

- `resourceId` binds a simulated object to a stable Designer ID. Keep it through renames and moves. An absent key or one outside the desired design marks an object as unmanaged. A matching name alone never establishes a binding.
- `id` is local to the snapshot. Parents and permission overwrites refer to these synthetic IDs. Overwrite order has no effect. A channel type change requires manual resolution.
- The snapshot describes structure only. It cannot restore deleted content, represent an actual guild backup or issue a live confirmation code. The separate [live setup](discord-setup.md) still uses its own create-only comparison.
