# Contributing to Crop Chop Discord Bot

Start with the [offline quickstart](README.md#quickstart). The bundled Orchard Club server and members are fictional. You can reproduce a bug, test a fix and submit a pull request without a Discord token or a live server.

## Report a problem or suggest a feature

Search the [existing issues](https://github.com/ReaperDxni/CC-Discord-Bot/issues) first. Use the [issue forms](https://github.com/ReaperDxni/CC-Discord-Bot/issues/new/choose) for a new report. For a vulnerability, follow the [private reporting instructions](SECURITY.md#report-a-vulnerability).

A useful report names the command or screen, the sample profile and the steps that produce the result. For example, try accepting the rules twice as a newcomer and describe what changes on the second click. Use fictional examples and keep generated pages, logs and server exports private.

## Submit a change

1. Open or identify the issue before committing. Fork the repository if you need write access, then create a branch from the latest `main`.
2. From the repository root with Node.js 24 or newer, run `npm ci --ignore-scripts`. Use the shared lockfile. See [Architecture](ARCHITECTURE.md) for workspace boundaries.
3. Add focused tests for the expected result and failure cases. Keep tests offline. Update the relevant guides when behavior changes.
4. Run `npm run check`. For UI changes, rebuild and exercise the [standalone preview](docs/development.md#standalone-cc-designer-workflow). Check the staged diff for local files and private data.
5. Use a Conventional Commit with `Refs #123` in the body, replacing 123 with the issue number. Open a pull request against `main`, link the issue and summarize the results without pasting raw reports.

The [review workflow](docs/development.md#issue-and-pull-request-workflow) requires the latest pull request check to pass. Maintainers review changes, resolve feedback and squash-merge. They verify the result on `main` before closing completed issues.
