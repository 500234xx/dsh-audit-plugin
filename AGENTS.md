# Agent notes

This repository is the independent DSH audit plugin. Product constraints live in
`README.md`, `docs/MAINTENANCE.md`, and the ADRs under `docs/adr/`; this file only
points agents at the process and where its artifacts live.

## Tracker

- Issues: GitHub, repository `500234xx/dsh-audit-plugin` (private).
- Labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`,
  `wontfix`, plus the category `bug` or `enhancement`.
- Use the `gh` CLI. Network access on this machine needs the proxy
  `http://192.168.122.1:7890` in `HTTPS_PROXY`/`HTTP_PROXY`.

## Process skills

Editable copies of Matt Pocock's engineering/productivity skills live in
`.zcode/skills/mattpocock/` (git-ignored, not part of the product). Load the
relevant `SKILL.md` before triage, spec, ticket, implementation, and review work.
The workflow is: setup -> triage -> spec -> tickets -> implement (TDD) ->
code-review -> PR -> retro.

## Domain docs

- `GLOSSARY.md` holds the exact vocabulary used in tickets and tests.
- `docs/adr/` holds durable decisions. Create files lazily; do not scaffold.
- Never put real audit inputs, sessions, results, credentials, or gold answers in
  the repository.

## Verification

- Per change: the owning `scripts/*-check.mjs` plus `tsc -p tsconfig.json --noEmit`
  and `tsc -p tsconfig.client.json --noEmit`.
- Wave end: `node scripts/verify.mjs`.
- CI runs only the source checks in `.github/workflows/source-checks.yml`; green CI
  is necessary, not sufficient.
