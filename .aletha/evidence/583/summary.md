## Summary

This PR re-promotes the vendored CLI bundle from `main` at `95dcd86` with `pnpm promote`: the gate, the stop hook and every other caller of `tools/vendor/aletha.mjs` now run the `metrics fetch` of #576, which tries a call that gets a 5xx or no answer three times and keeps a run without `jobs` when its jobs call still fails, instead of ending the whole fetch with exit 1. The plugin bundle `tools/vendor/eslint-plugin.mjs` is byte-identical to a fresh build and does not change.

## Changes

- `tools/vendor/aletha.mjs` (CLI bundle): 1063174 → 1069029 bytes, sha256 `a300ebbfb7af7a65c2d164f46dda9702b4581969e12aed3c62b3b4db18dd5cae` → `d4ae13ef76c392de36ccbee9a927325737f877013e046d06b20a6806a6ada1de`.
- The bundle gains the only commit to `packages/` since the last promote (`afac95b1`, #570): `ecc5ffa8` (#576, PR #579), which changes `packages/cli/src/github/client.ts`, `packages/cli/src/metrics/fetch.ts` and `packages/cli/src/metrics/jobs.ts`, and reaches the CLI bundle only; the plugin bundle imports none of them.
- `tools/vendor/eslint-plugin.mjs`: unchanged, 49011 bytes, sha256 `4a4b91bf58709036f9b51a54db8ab29585adb1913ae81d7d09f9e3c00fcf1d7b` before and after.
- No feature map changes: `pnpm gate --only map-drift,feature-map` is green with the new bundle, no map's `covers` matches `tools/vendor/aletha.mjs`.

## After merge

none

## Risks and deviations

- P2 was written into the ticket before `start` and tried first: with the old bundle of `main` at `95dcd86` it exits 1, asks for the jobs of run 500 once and prints `metrics fetch: GET /repos/acme/widgets/actions/runs/500/jobs?filter=all&per_page=100: 502 Server Error`; with the sources (`packages/cli/src/bin.ts` in place of the bundle) and with the new bundle it exits 0, asks three times and ends with `1 jobs calls failed: 1 runs without jobs; fetch again for their jobs`.
- P2 is a self-contained stub in the proof command rather than the `metrics-fetch` driver, because the driver always runs the sources (`BIN` in `drive.mjs` is fixed to `packages/cli/src/bin.ts`). The ticket shows the command indented by two spaces inside a Markdown list; the captured command is the same text without that indentation.
- The promote guard accepted the bundle without a re-pin and `tools/lib/bundle-callers.test.mjs` passed unchanged (P3: 63 tests).

### Check runs on the first pushed commit (the first real result of #470)

The first `ship` pushed `d3a253c8`; the `gate` workflow (run 46742630892) put these check runs on it. The three `aletha/*` runs come from the `publish` job, whose step "Publish the check runs" printed `published aletha/guardrails: success`, `published aletha/evidence: success` and `published aletha/feature-map: success`. Their rows are the ones `.aletha/gate.json` assigns to each group, judged by the step "Check-run results" of the `gate` job (`node base/tools/gate/launch.mjs --phase static --only lint,boundaries,feature-map,map-drift,ratchet,evidence --root pr`, every row `✔`, `gate: GREEN`); the `evidence` row, judged by the base's launcher with `--root pr`, printed `✔ evidence`.

| Check run | Conclusion | App | Title | Rows in its summary |
| --- | --- | --- | --- | --- |
| `aletha/guardrails` | success | github-actions | 3 checks passed | `lint`: passed, `boundaries`: passed, `ratchet`: passed |
| `aletha/evidence` | success | github-actions | 1 check passed | `evidence`: passed |
| `aletha/feature-map` | success | github-actions | 2 checks passed | `feature-map`: passed, `map-drift`: passed |
| `publish` | success | github-actions | none | none |
| `gate` | success | github-actions | none | none |
| `gate-exec` | success | github-actions | none | none |
| `workflow-lint` | success | github-actions | none | none |
| `evidence-link` | success | github-actions | none | none |
| `protected-paths` | failure | github-actions | none | none (expected: `tools/vendor/aletha.mjs` is protected) |
| `main-red` | skipped | github-actions | none | none |

## Untested until merge

- The proofs on the Linux runner (`gate-exec`); P2 starts a local HTTP stub on 127.0.0.1 and runs the vendored CLI offline with a dummy token.
