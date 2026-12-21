# Deployment status

## Available today

The designer is an offline artifact built by `npm run designer`. It can run from a file on a local computer. Rebuild it after changing the configuration. Do not publish the private layout.

On-demand setup runs from a reviewed local checkout and exits. Keep the root manifest, lockfile, configuration and workspace directories together. The core is a linked library within the bot process. Run `npm ci --ignore-scripts` and `npm run check` before following [Discord setup](discord-setup.md) for an explicitly authorized test. GitHub Actions only runs offline checks. There is no production deployment or permanent service.

Reverting a configuration commit changes future plans. It cannot undo completed Discord writes. Inspect the actual state after a failure and review any remediation separately.

## Offline rollout checklist

Use synthetic accounts and a local checkout. These steps require no Discord credentials.

1. Review the [configuration](configuration.md) diff, including staff role IDs and module switches. Run `npm run check`. Review the module diagnostics and [security findings](security-audit.md) even when the command succeeds.
2. Open the regenerated `.local/designer.html`. Check **Overview**, **Access matrix** and **Draft changes**. In **Server plan**, [compare a fictional observation](scenarios.md#compare-a-discord-observation), check each binding and rehearse on a copy. Investigate conflicts and confirm a clean second pass.
3. In **Overview → Discord readiness**, import the [fictional report](../apps/cc-bot/tests/fixtures/orchard-readiness.json). Inspect the verification hierarchy blocker. A saved report describes its captured server and time. It cannot authorize changes or verify the current draft.
4. Follow the [staff walkthrough](practice.md#staff-workspace). Check an appeal, a ticket closure and a deadline. Confirm that non-staff profiles lose access to the report. In a disposable checkout, disable a module, rebuild and verify that new actions are blocked. Restore the reviewed settings and rebuild.
5. Export any exercise you need to keep and verify [restore](practice.md#save-and-resume) with the same profiles and enabled modules. Keep private files out of Git. If a rehearsal fails, return to the last reviewed local configuration, rebuild and repeat the checks. The optional [browser suite](development.md#cross-tool-browser-check) tests the generated views with a local plugin checkout.

Completion ends the offline rehearsal. Any live test requires explicit authorization for the target guild and scope. No community workflow here publishes messages, enforces decisions or assigns Discord roles.

## Planned operations

Use a versioned container on Linux with Docker Compose, automatic restarts, health checks, bounded reconnects and graceful shutdown. Persist SQLite data and migrations on a dedicated volume. Maintain encrypted backups off the host and test restoration before upgrades. Capture redacted structured logs and use external uptime monitoring.

After test-guild acceptance and owner approval, consider protected GitHub Actions deployments with isolated secrets, review gates, immutable versions and post-deploy health checks. Keep the previous image and a compatible database backup. Rehearse rollback and reconcile Discord separately. Hosting and recovery targets are undecided.
