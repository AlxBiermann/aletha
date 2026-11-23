# Feature playbook

1. Name the data shape first: types and zod schema in `packages/core`, parsed once at the boundary.
2. Put pure logic in `core`, IO in the calling package.
3. Test behavior through the public entry (CLI command or exported function), never internals.
4. Run the real user path and capture it with `node tools/evidence.mjs run`. Include one rejecting
   case for every validator (`--expect-exit 1`). An `--expect-output` pattern matches the measured
   value or verdict the claim is about, never a header, label or usage line the command prints
   anyway; `run` warns when it also matches a table header or the usage text.
5. When a proof drives a UI, give every screenshot, video and trace a fixed `--name`
   (`trellis drive web screenshot|video start|trace start --name <name>`) and keep the default
   output directory inside the repository. After capturing the proof, register its files with
   `node packages/cli/src/bin.ts evidence artifacts P<n>`, then build the page with
   `node packages/cli/src/bin.ts evidence page` and open the file it prints: what you see there is
   what the reviewer sees. Which moments deserve a chapter or a screenshot is your call.
