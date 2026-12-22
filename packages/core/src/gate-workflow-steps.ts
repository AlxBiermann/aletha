// The steps the jobs of the pull-request workflow share (gate-workflow.ts, gate-workflow-evidence.ts):
// checkouts, installs and the YAML of a command. Pure text.

// The pins of this repository's own workflows; a test compares them.
const CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
const SETUP_NODE = "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0";
export const UPLOAD = "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2";
const PLAIN_START = /^(?:[A-Za-z_/$]|\.\.?\/)/;

/**
 * `text` (printable ASCII) as a one-line YAML scalar: plain when YAML reads it back unchanged,
 * else single-quoted, so no part of a command becomes a comment, a mapping or another type.
 */
export function yamlScalar(text: string): string {
  const plain =
    PLAIN_START.test(text) && !text.includes(": ") && !text.includes(" #") && !/[: ]$/.test(text);
  return plain ? text : `'${text.replaceAll("'", "''")}'`;
}

export function checkout(name: string, lines: readonly string[]): string[] {
  return [`      - name: ${name}`, `        uses: ${CHECKOUT}`, "        with:", ...lines];
}

/** The step that installs the checkout in `directory`, or none. */
export function installStep(install: string | undefined, directory: string): string[] {
  if (install === undefined) return [];
  return [
    `      - name: Install ${directory}/`,
    `        working-directory: ${directory}`,
    `        run: ${yamlScalar(install)}`,
  ];
}

/**
 * Node 24, without the npm cache the action turns on by itself for a `packageManager` field: every
 * job of the run can write a cache that a later job, one with a token too, would restore.
 */
export const NODE_STEP = [
  `      - uses: ${SETUP_NODE}`,
  "        with:",
  "          package-manager-cache: false",
  "          node-version: 24",
];

export const BASE_CHECKOUT = [
  "          ref: ${{ github.event.repository.default_branch }}",
  "          path: base",
  "          persist-credentials: false",
] as const;

/** A step's `env:` block of `lines`; none for none. */
export function envBlock(lines: readonly string[] = []): string[] {
  return lines.length === 0 ? [] : ["        env:", ...lines.map((line) => `          ${line}`)];
}

/** The toolchain steps of `judge`: setups after Node 24, installs in `pr/` before the gate. */
export interface ToolchainSteps {
  readonly setups: readonly string[];
  readonly installs: readonly string[];
  /** The gate step's `env:` lines; empty: no `env:` block. */
  readonly gateEnv: readonly string[];
}

/**
 * `pr/` at the pull request's head commit, on a local branch of the head branch's name: detached,
 * git would name no ticket branch to `evidence check`. The name is the author's text, so it
 * reaches the script as an environment variable only. A checkout of another commit is refused.
 */
export const PR_CHECKOUT = [
  ...checkout("Check out the pull request into pr/", [
    "          ref: ${{ github.event.pull_request.head.sha }}",
    "          path: pr",
    "          fetch-depth: 0",
    "          persist-credentials: false",
  ]),
  "      # The evidence check finds the ticket by the branch; its name is only ever a variable here.",
  "      - name: Name the head branch in pr/",
  "        working-directory: pr",
  "        env:",
  "          HEAD_REF: ${{ github.event.pull_request.head.ref }}",
  "          HEAD_SHA: ${{ github.event.pull_request.head.sha }}",
  '        run: test "$(git rev-parse HEAD)" = "$HEAD_SHA" && git switch --quiet --force-create "$HEAD_REF"',
];
