# VEK AI Developer — zero-budget architecture

## Operating profile

- Monthly model/API budget: **$0**.
- Mode: **economy**.
- Scheduled cycles: **6 per day** (GitHub Actions cron every four hours; schedule times are UTC and GitHub may delay scheduled runs).
- Model calls: **disabled**. No OpenAI API key or paid model provider is required.
- Execution: GitHub Actions on the repository.
- Scope: read-only repository quality audit; no production access.

## What each cycle does

1. Checks JavaScript syntax for the online Worker, browser client and site Worker.
2. Runs the online API, authoritative combat and PvP unit suites.
3. Runs guardrail tests that assert the $0 policy, six-cycle schedule, read-only permissions and absence of production/model calls.
4. Continues through all checks even if one fails.
5. Publishes a Markdown report in the workflow summary and as a downloadable artifact.
6. Fails the workflow when any check fails, making the issue visible in GitHub Actions.

The workflow can also be started manually with workflow_dispatch.

## Safety boundaries

- Workflow permissions are read-only (contents: read).
- It does not edit files, create commits, open/merge PRs, deploy Workers, run D1 migrations, or alter player data.
- It does not read production secrets or connect to the production D1 database.
- It does not use OPENAI_API_KEY. A saved repository secret is inert unless a workflow explicitly maps it into a process; this workflow does not do that.
- Never put API keys in browser code or commit them to Git.
- No automatic retries that could conceal a deterministic failure.

## What $0 means

This profile is an autonomous **quality-control loop**, not an autonomous AI programmer. GitHub Actions can run deterministic checks without model/API charges, subject to GitHub's included Actions quota and repository plan limits. It cannot independently reason about new features or safely author meaningful game changes without a coding model.

To enable AI code authoring later, add a separately budgeted server-side model provider and explicit spend caps. The agent should still work only on a feature branch, create a PR, and wait for human approval before merge or production operations.

## Current repository checks

- node --check workers/api/index.js
- node --check site/online-client.js
- node --check site/worker.mjs
- node --test tests/unit/online-api.test.cjs
- node --test tests/unit/server-combat.test.cjs
- node --test tests/unit/pvp-duel.test.cjs
- node --test tests/unit/vek-ai-developer.test.cjs

The existing browser/E2E workflow remains responsible for Playwright coverage. This scheduled audit deliberately does not claim to perform visual browser testing.
