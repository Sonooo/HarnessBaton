# HarnessBaton exchange format v1

A snapshot is a single self-contained ZIP plus a required Git base supplied separately. The database stores ordered event increments and content-addressed blobs locally. Export materializes one checkpoint, including its event prefix. Earlier checkpoints are referenced by ID only.

| Member | Contract |
| --- | --- |
| manifest.json | [Manifest schema](manifest.v1.json). UUID checkpoint, origin session and optional parent, UTC creation time, incomplete flag, count, compatibility and SHA-256 hex digests of every other member. |
| conversation.jsonl | [Event schema](event.v1.json). UTF-8, LF after each record. One-based line number defines order and evidence reference. Time denotes local capture. Optional provider session and model identify the source. |
| workspace.json | [Workspace schema](workspace.v1.json). Full commit, branch or empty detached name, separate path lists for both patches, approved files and instructions. |
| staged.patch, unstaged.patch | Git full-index binary diffs from base to index and index to working tree. Empty patches have zero bytes. |
| artifacts/ | Optional approved files relative to root and reference copies under instructions/. Only approved untracked artifacts are written during recovery. |
| tasks.json, tests.json | Ordered subsets of event objects with integer ref. A later done event closes a task or plan of identical text. Test reports remain unverified. |
| decisions.md, HANDOFF.md | Deterministic views of cited evidence and status. Recomputed on import. |

V1 uses the byte representation emitted by `src/bundle.ts` with stored entries, fixed local timestamp 2000-01-01, no extras, canonical member order and JSON serialization. Recompressing or editing a ZIP breaks validation. Unknown versions are rejected. Limits include 512 entries, 10,000 events, 32,768 UTF-16 code units per event text, 8 MiB per patch or artifact, 24 MiB archive and a 512 KiB metadata reserve. Paths use a conservative portable ASCII subset. Binary deltas require operator review.

Run `npm run schema` to regenerate JSON Schemas. Run `node tests/example.mjs` after building to recreate [the synthetic interrupted session](../examples/session.zip). The fixture constructs the matching base in a disposable repository. Its continuation uses real Git and Node tests with simulated provider interactions.
