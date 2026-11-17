# Feature playbook

1. Name the data shape first: types and zod schema in `packages/core`, parsed once at the boundary.
2. Put pure logic in `core`, IO in the calling package.
3. Test behavior through the public entry (CLI command or exported function), never internals.
4. Run the real user path and capture it with `node tools/evidence.mjs run`. Include one rejecting
   case for every validator (`--expect-exit 1`).
