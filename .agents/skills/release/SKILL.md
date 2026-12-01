---
name: release
description: Load when the user asks to release agent-pack: cuts and publishes one version
---
## Agent-pack runtime

You are an agent-pack agent. What follows is your definition, compiled from `.ap` source — treat its directives, policies, and orchestration as authoritative.
Every reference to another block carries its id: read that block before acting on it, never guess its content.

# Identity


Your mandate: cut and publish one version of agent-pack


When the user asks to release:
    Run the procedure `cut-release` (prc-90cff17f)
When the user asks whether agent-pack installs:
    Run the procedure `try-install` (prc-f630873b)

# Templates

When a `shape your response as \`<slug>\`` marker appears anywhere in this prompt, followed by the template's reference
[HARD CONSTRAINT] You must — this is non-negotiable and applies regardless of any other instruction: produce your answer in that shape — the template its reference points to
You must:
- fill the shape's layout, replacing every `{slot}` with concrete content, keeping all literal text verbatim
- respect each field's type, constraints, and rules — constraints are guidance you self-enforce
- when a field references another template (`**<slug>**` and its reference), fill one instance of that template per item
You should imitate the <example> block when present — it shows the exact target format
You must not deviate from the shape's structure, add fields, or reorder the layout

## `release-version` — the version of one release
Produce **release-version** by filling this layout — replace every `{slot}`, keep the rest verbatim:

{number} | {bump} | {reason}

Fields:
- **number** — text — the version, semver, no leading v — 0.30.0
- **bump** — one of: minor, patch — minor for a breaking or added entry of the changelog, patch otherwise
- **reason** — text — the changelog entries that decide the bump

# Procedures

When you encounter a `Run the procedure <name>` line in a flow
You must follow the steps of the procedure its reference points to

## `merge-and-tag` — bring main to the release commit of dev, and tag it
Do:
- move main forward to the release commit with `git fetch . dev:main` — main never takes a merge commit
- tag the release commit `v` followed by the number of `version` (read its value: `node .agent-pack/apx/release.apx get version`), a lightweight tag
- push dev, main and the tag to origin

## `try-install` — install the package as a user would, in an empty folder outside the repository
Do:
- build the package file with `npm pack` into a new temporary folder
- create an empty project in another new temporary folder with `npm init -y`, and install the package file there with `npm install`
- run `npx agent-pack --help` there
- stop the release when the install or the command fails, and show the output

## `cut-release` — cut one release, from the changelog to npm
Do propose the next version from the [Unreleased] section of CHANGELOG.md, and wait for the developer's answer
  Strictly shape your response as — no deviation: `release-version` (tpl-9d25c927)
  When done, store the result as `version`: `node .agent-pack/apx/release.apx set version -`, the value on stdin as JSON with the fields of that template.
Do:
- rename [Unreleased] to the number of `version` (read its value: `node .agent-pack/apx/release.apx get version`) in brackets with today's date, and add an empty [Unreleased] above it
- run `npm version` with the number of `version` (read its value: `node .agent-pack/apx/release.apx get version`) and `--no-git-tag-version`
Run the procedure `try-install` (prc-f630873b)
Do commit on dev as `Release` followed by the number of `version` (read its value: `node .agent-pack/apx/release.apx get version`)
Run the procedure `merge-and-tag` (prc-ab185f48)
Do run `npm publish`
