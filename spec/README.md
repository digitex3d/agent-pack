# spec — agent-pack's conformance suite

The cases here say what agent-pack does, seen from outside. Each case is data:
an input, and the output the developer approved. No case holds test code.

## Layout

```
spec/
  cases/<level>/<case>/   one case per folder
  runner/                 the only code: conformance.spec.ts, levels.ts
```

## A case

A folder named after what it proves, in kebab-case (`every-force-level-is-recorded-in-the-document`):

- `case.json` — `proves`: one line, what the case proves; `source`: the paragraph
  of SPECIFICATION.md or the contract of src/config/blocks.json it rests on.
- the input — `project/`, a small agent-pack project, for the `core` level.
- `expected.txt` — the approved output: a vitest file snapshot, never written by hand.

## Levels

| Level | Input | Output |
|---|---|---|
| `core` | `project/` | the document (ApDocument, as its canonical JSON) of every agent, then of every team and of the main, compiled with no adapter; a document that does not read back from its JSON fails the case |

## The bundle writes the core's document

For every `core` case and every built-in adapter, `agent-pack bundle all --adapter <name>`
runs on the case's project: each `.ap.json` it writes must equal the core's document,
but for the meta fields a bundle may add (`BUNDLE_META_FIELDS` in
`runner/conformance.spec.ts`): the adapter's `forceLevels`, `enums`, `flowRun`,
`phrases`, `sessionEnv`, and the project's `dashboard`. The blocks never differ.

## Running and approving

- `npm run spec` — builds, checks the runner's types, runs every case. A case
  whose output differs from its `expected.txt` fails with the diff; a case with
  no `expected.txt` fails too.
- `npm run spec -- -u` — writes every `expected.txt` from the current output.
  The developer reads the diff in git before committing it: that review is the approval.

## Rules

- A case proves one thing, and cites the rule it rests on.
- An `expected.txt` comes from a run the developer reviewed — never written by
  hand, never copied from the old `test/` suite.
- `cases/` and `runner/` change only with the developer's approval.
