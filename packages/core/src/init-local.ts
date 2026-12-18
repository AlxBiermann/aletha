import {
  RATCHET_ESLINT_CONFIG_PATH,
  RATCHET_IGNORED_FOLDERS,
  initialGateConfig,
} from "./init-gate.ts";
import type { InitialGateCheck, InitialGateConfig, InitialGateInput } from "./init-gate.ts";
import { initialPolicy } from "./init-policy.ts";
import { parsePolicy } from "./policy.ts";
import type { Policy } from "./policy.ts";

/** What `localPolicy` cannot know by itself. */
export interface LocalPolicyAnswers {
  /** The full ref a task branch starts from and is measured against (`refs/…`). */
  readonly base: string;
}

/**
 * Plans the `.aletha/policy.json` of a repository's local folder (`aletha init --local`, local
 * mode): the tracker `local`, no `board`, `base`, and from `initialPolicy` the branch prefix, one
 * task in progress, the protected paths and auto-merge off. Of `initialPolicy` only those
 * defaults are taken, never its `board`. The result went through `parsePolicy`: a `base` that is
 * no full ref name throws its `PolicyError` (`base: …`).
 */
export function localPolicy({ base }: LocalPolicyAnswers): Policy {
  const { branchPrefix, wip, protectedPaths, autoMerge } = initialPolicy({ repo: "local/local" });
  return parsePolicy({
    schema: 1,
    tracker: { adapter: "local" },
    base,
    branchPrefix,
    wip,
    protectedPaths,
    autoMerge,
  });
}

/** Local mode installs the linter beside the config, not with the repository's package manager. */
export type LocalGateInput = Pick<InitialGateInput, "cli" | "scripts"> & {
  /** Null when the repository has no ESLint inputs, so there is no baseline to create. */
  readonly typescript?: boolean | null;
};

const CACHE = "$ALETHA_GATE_JUDGE/.aletha/.cache";
const BASELINE = "$ALETHA_GATE_JUDGE/.aletha/baseline.json";

/**
 * Linked work trees share the judge. Give each run its own report, including full runs and
 * baseline updates. Supply an empty suppressions file so the work tree's eslint-suppressions.json
 * cannot hide a violation. ESLint's 1 means findings; any other failure stops before the ratchet.
 */
function ratchetRun(cli: string, action: "check" | "edit" | "update --init"): string {
  const report = `mkdir -p "${CACHE}" && d=$(mktemp -d "${CACHE}/ratchet-eslint.XXXXXX") && trap 'rm -f "$d/empty.json" "$d/report.json"; rmdir "$d"' EXIT && printf '{}' > "$d/empty.json"`;
  const eslint = `"$ALETHA_GATE_JUDGE/node_modules/.bin/eslint" --config "$ALETHA_GATE_JUDGE/${RATCHET_ESLINT_CONFIG_PATH}"`;
  const targets = action === "edit" ? '--no-warn-ignored "$@"' : ".";
  const lint = `{ ${eslint} --suppressions-location "$d/empty.json" --format json --output-file "$d/report.json" ${targets} || [ "$?" -eq 1 ]; }`;
  const command = action === "edit" ? 'check --files "$@"' : action;
  return `${report} && ${lint} && ${cli} ratchet ${command} --eslint-json "$d/report.json" --baseline "${BASELINE}"`;
}

/** Keep only files the generated config judges: --files refuses a file absent from the report. */
function ratchetEdit(cli: string, typescript: boolean): string {
  const ignored = [
    ...RATCHET_IGNORED_FOLDERS.flatMap((dir) => [`${dir}/*`, `*/${dir}/*`]),
    ".aletha/*",
  ];
  const sources = "*.js|*.mjs|*.cjs|*.jsx" + (typescript ? "|*.ts|*.mts|*.cts|*.tsx" : "");
  const select = `set -- && for f in {files}; do [ -f "$f" ] || continue; case "$f" in ${ignored.join("|")}) ;; ${sources}) set -- "$@" "$f" ;; esac; done`;
  return `${select} && if [ "$#" -gt 0 ]; then ${ratchetRun(cli, "edit")}; fi`;
}

/** Copyable outside a gate: resolve the local folder before running either command. */
function ratchetSetup(cli: string, typescript: boolean, folder?: string) {
  const prefix =
    folder === undefined ? `$(${cli} local path)` : folder.replaceAll(/["\\$`]/g, "\\$&");
  const packages = `eslint eslint-plugin-aletha${typescript ? " typescript-eslint" : ""}`;
  const install =
    folder === undefined
      ? `(d="${prefix}" && npm install --prefix "$d" ${packages})`
      : `npm install --prefix "${prefix}" ${packages}`;
  const init = `(ALETHA_GATE_JUDGE="${prefix}" && ${ratchetRun(cli, "update --init")})`;
  return { install, init };
}

function localRatchet(cli: string, typescript: boolean): InitialGateCheck {
  const { install, init } = ratchetSetup(cli, typescript);
  return {
    id: "ratchet",
    phase: "static",
    run: ratchetRun(cli, "check"),
    edit: ratchetEdit(cli, typescript),
    fix: `install the local linter with \`${install}\`; if the baseline is missing, create it from the work tree with \`${init}\`; fix each new violation at its cause, then run the same command without --init to lower counts`,
  };
}

/**
 * The `.aletha/gate.json` of a repository's local folder: one row per script among `lint`,
 * `typecheck` and `test` it has (`initialGateConfig`'s commands), the local ratchet, then the
 * built-ins `skills`, `corrections`, `feature-map`, `evidence` and `review`. No build tool rows, `--base`
 * or `map-drift`: neither the baseline nor the maps are in git. Throws
 * `initialGateConfig`'s `InitGateError` for a blank or multi-line `cli` or `scripts.run`.
 */
export function localGateConfig({
  cli,
  scripts,
  typescript = false,
}: LocalGateInput): InitialGateConfig & {
  readonly stop: { readonly next: string; readonly handoff: string };
} {
  const { checks } = initialGateConfig({
    cli,
    ...(scripts === undefined ? {} : { scripts }),
    typescript: typescript ?? false,
  });
  return {
    schema: 1,
    checks: [
      ...checks.filter(({ use }) => use === undefined),
      ...(typescript === null ? [] : [localRatchet(cli.trim(), typescript)]),
      ...checks.filter(({ use, id }) => use !== undefined && id !== "map-drift"),
      { id: "evidence", use: "aletha/evidence" },
      { id: "review", use: "aletha/review" },
    ],
    stop: {
      next: `Fix the cause. If blocked on a human decision, run \`${cli} task block {issue} "<question, options, your recommendation>"\`.`,
      handoff: `Round {rounds} is still red. Stop fixing and run \`${cli} task block {issue} "<what each round tried and what is still red>"\`.`,
    },
  };
}

/** The same instructions as the row's fix, with a known local folder for `init --local`. */
localGateConfig.ratchetSetup = ratchetSetup;
