# Repository Guidelines

## Project Structure

HarnessBaton is a local TypeScript CLI. Start in `src/cli.ts` for command routing. Keep harness-specific input selection and hook configuration in `src/adapters.ts`. Shared types and privacy checks live in `src/model.ts`. Use `src/store.ts` for SQLite transactions, `src/git.ts` for recovery, `src/bundle.ts` for portable evidence, and `src/mcp.ts` for optional stdio tools.

The portable skill lives in `skills/handoff/`. Keep generated schemas in `schema/` and synthetic bundles in `examples/`. Exclude local databases, user transcripts and build output from commits.

## Development Commands

- Install Node.js 24.12 or newer and Git. Run `npm ci` from the project root.
- Run `npm run build` to compile into `dist/`. Check the CLI with `node dist/cli.js doctor`.
- Run `npm run format` for Prettier and `npm test` for a strict TypeScript build and Node test suite.
- Run `npm run schema` after changing data contracts. Check package contents with `npm pack --dry-run`.

## Coding and Testing

Use two-space indentation, camelCase functions and PascalCase types. Use ESM imports with explicit `.js` extensions. Keep provider parsing allowlisted and avoid logging raw payloads.

Add regression cases in `tests/*.test.mjs` with behavior-focused names. Use disposable Git repositories and isolated storage. Test both successful recovery and refusal paths. Preserve the interruption scenario in `tests/example.mjs`. No numeric coverage threshold is configured.

## Contributions and Safety

Use concise imperative commit subjects. Explain user impact, linked issues, compatibility changes and verification results in pull requests. Flag schema or permission changes explicitly. Never publish packages, install live hooks, upload sessions or mutate a developer workspace during testing.
