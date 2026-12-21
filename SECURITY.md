# Security and data handling

## Report a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/ReaperDxni/CC-Discord-Bot/security/advisories/new). Include the affected version, potential impact and minimal steps with fictional data. Keep credentials, member data, server exports and raw logs out of the report.

## Before sharing source or screenshots

- Use a clean source snapshot with a fictional server layout, permission profiles, threads, message drafts and project role references. Check the exported files together. Never include a working directory, its Git metadata, local data or generated previews.
- Check every screenshot visually. A role filter can hide information on screen while the HTML still contains it. Share only redacted findings and fictional reproductions.
- Review reachable history, author details, issues, pull requests, comments, attachments, workflow logs, caches and releases **before** changing repository visibility. A new commit cannot remove older disclosures. For a separate publication, start a new repository from the reviewed snapshot without importing history or discussions.
- Run a secret scanner on the exact source to distribute and review every match. Inspect the configuration separately for resource names, identifiers and access relationships. A clean scan cannot establish that the data is fictional.
- The [offline workflow](.github/workflows/check.yml) rejects tracked paths covered by project ignore rules and suppresses install and check output. Reproduce failures locally. This guard only covers matching paths and does not inspect the contents of allowed files.

## Offline configuration review

Run `npm run security` before reviewing access changes. The [audit guide](docs/security-audit.md) describes the checks, severity levels, exit codes and limitations. The local command reports findings without automatically changing permissions. Keep reports private because they identify internal resources and access relationships.

## Current boundaries

- Treat [message previews](docs/messages.md) and JSON reports as private. The HTML embeds the entire catalog and input fixtures, including drafts hidden by the selected profile. The content security policy blocks network connections. Buttons only simulate actions in memory. Keep generated files out of version control.
- Plan, simulate, permissions, messages, designer, test and check require no credentials. Keep permission profiles synthetic. Offline capability reports never authorize live actions. Keep secrets out of configuration, UI drafts, screenshots, issue reports and fixtures. Use synthetic names in welcome previews. The generated HTML contains the sample permission profiles, welcome template and server layout, including private names. Use only fictional tickets, applications, votes, signups and moderation examples. Profile switching simulates access and provides no authentication. Keep ticket transcripts and simulation files private. A manual save includes all profiles’ exercise activity in plain text, including private messages, reports, staff notes, appeals and votes. Removing the browser save leaves downloaded copies on disk.
- Keep `data/`, SQLite sidecars and backups outside version control. The local database contains plaintext fictional conversations, reporter identities, investigation notes, moderation and appeal reasons, votes and application details. Only open trusted files. Restrict access to the data directory. Offline audit entries contain sample IDs and activity metadata. They are editable by the machine owner and do not authorize actions.
- Only observe, readiness, inspect and apply need a Discord bot token and guild ID. Use local environment variables or an untracked .env with restricted file permissions. Never request tokens in chat. Keep test and production credentials separate. Rotate exposed credentials immediately in the Discord Developer Portal and review access.
- Grant only the permissions needed for the reviewed scope. Avoid Administrator. Verify bot role position and existing role holders manually, especially for private areas. See [Discord permissions](https://docs.discord.com/developers/topics/permissions).
- Observe and readiness use only GET requests. Readiness also reads the bot’s own guild membership. Reports identify the bot, guild, configured targets and permission gaps. Review trusted files privately and discard old copies. A report is an unsigned snapshot and grants no authority. Keep the observations folder and downloaded bindings private. Captures contain resource IDs, names, topics, access rules and an approximate member count where available. Aliasing member overwrite IDs does not remove free text from topics. Treat files as sensitive and verify their provenance.
- Inspection reads the current user, roles and channels. Apply rechecks the reviewed plan and creates missing objects with an audit reason. A review code has no expiry and is reproducible. Control access to the token and operator machine. Live operations have no authenticated admin interface or durable audit log. The local database audit only covers offline community actions.
- An existing name can conceal a different purpose or group of members. A renamed resource may appear missing. Stop on uncertainty. Do not retry partial writes blindly. Never delete or replace resources, messages or member data without explicit approval and a preview. No deletion path exists today.
- Keep CI read-only with no Discord credentials. Inspect proposed code and dependencies before running them in an environment containing secrets. Report vulnerabilities privately to the repository owner with redacted reproduction steps.

## Requirements for future live features

Authorize every privileged command and dashboard action server-side against the actor, guild and operation. Require separate approval for sensitive and destructive actions. Keep a redacted audit trail, use explicit resource ownership, validate incoming payloads and store only necessary member data with restricted access and retention periods. Respect [Discord rate limits](https://docs.discord.com/developers/topics/rate-limits). Test failure and recovery in a dedicated test guild before any production rollout.
