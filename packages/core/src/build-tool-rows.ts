/**
 * The row each build tool of `BUILD_TOOLS` (`init-detect.ts`) gets in the first
 * `.aletha/gate.json`, phase `exec`, chosen from the names of the root's entries: a wrapper at the
 * root (`mvnw`, `gradlew`) pins the tool's version, and `Cargo.lock` the crates. `init-detect.ts`
 * fails to compile when a tool has no row here, not on an extra row; this module imports nothing
 * from it, so the check cannot live here.
 */
import type { InitialBuildCheck } from "./init-gate.ts";

/** A tool's row: `id` and `run`, or the run of `instead` when the root has its entry. */
export interface DefaultRow extends InitialBuildCheck {
  readonly instead?: readonly [entry: string, run: string];
}

export const BUILD_TOOL_ROWS = {
  maven: { id: "maven-verify", run: "mvn -B verify", instead: ["mvnw", "./mvnw -B verify"] },
  gradle: { id: "gradle-check", run: "gradle check", instead: ["gradlew", "./gradlew check"] },
  cargo: { id: "cargo-test", run: "cargo test", instead: ["Cargo.lock", "cargo test --locked"] },
  uv: { id: "pytest", run: "uv run pytest" },
  poetry: { id: "pytest", run: "poetry run pytest" },
  pip: { id: "pytest", run: "python -m pytest" },
  composer: { id: "phpunit", run: "vendor/bin/phpunit" },
  go: { id: "go-test", run: "go test ./..." },
} as const satisfies Readonly<Record<string, DefaultRow>>;

/** `row` at a root whose entries are `entries`. */
export function buildToolRow(row: DefaultRow, entries: ReadonlySet<string>): InitialBuildCheck {
  const { id, run, instead } = row;
  return { id, run: instead !== undefined && entries.has(instead[0]) ? instead[1] : run };
}
