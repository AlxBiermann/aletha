// Driver of features/map-states.md: `aletha map states`. Contract: ../SKILL.md.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, expectExact, withFixtures } from "../scripts/drive.mjs";

const FEATURES = ".agents/skills/verify-shop/features";
const MAP = `${FEATURES}/order.md`;

export const fixtures = [`map-states/repo/${MAP}`];

/** One transition of the fixture, and the same with a refund for an order that was sent. */
const SENT_KEEPS = '{ "from": "shipped", "event": "cancel", "to": "shipped", "outcome": "refuse" }';
const SENT_REFUNDS = '{ "from": "shipped", "event": "cancel", "to": "open", "outcome": "refund" }';
/** Sending an order leaves it open, so no path reaches `shipped`. */
const SEND = '"to": "shipped", "outcome": "send"';
const SEND_NOWHERE = '"to": "open", "outcome": "send"';

const MERMAID = [
  "stateDiagram-v2",
  '  state "open" as s0',
  '  state "paid" as s1',
  '  state "shipped" as s2',
  "  [*] --> s0",
  "  s0 --> s1: pay / charge",
  "  s0 --> s0: ship / refuse",
  "  s0 --> s0: cancel / ignore",
  "  s1 --> s1: pay / refuse",
  "  s1 --> s2: ship / send",
  "  s1 --> s0: cancel / refund",
  "  s2 --> s2: pay / refuse",
  "  s2 --> s2: ship / refuse",
  "  s2 --> s2: cancel / refuse",
  "",
].join("\n");

const BROKEN =
  'aletha-states: breaks rule "refund-only-unsent-orders": "cancel" gives "refund" in "shipped", allowed only in "paid"; shortest trace pay → ship → cancel: open -[pay / charge]-> paid -[ship / send]-> shipped -[cancel / refund]-> open';

/** Replaces `from`, which `text` holds exactly once. */
function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new DriveFailure(`the fixture lacks ${from}`);
  return text.replace(from, () => to);
}

/** The 1-based line of the one line of `text` that holds `part`. */
const lineOf = (text, part) => text.split("\n").findIndex((line) => line.includes(part)) + 1;

/** Runs `aletha map states` in `cwd` on its map, now `text`, and checks that the file stays so. */
function expectStates({ label, cwd, text, args = [], exit, out }) {
  writeFileSync(join(cwd, MAP), text);
  expectExact({ label, args: ["map", "states", MAP, ...args], cwd, exit, out });
  if (readFileSync(join(cwd, MAP), "utf8") !== text) {
    throw new DriveFailure(`${label}: the map changed`);
  }
}

export default function drive() {
  withFixtures(["map-states/repo"], (repo) => {
    const good = readFileSync(join(repo, MAP), "utf8");
    expectStates({
      label: "a safe machine: its counts",
      cwd: repo,
      text: good,
      exit: 0,
      out: `map states ok: ${MAP}: 3 state(s), 9 transition(s), 2 rule(s)\n`,
    });
    expectStates({
      label: "--mermaid: the diagram with the initial state and every event / outcome",
      cwd: repo,
      text: good,
      args: ["--mermaid"],
      exit: 0,
      out: MERMAID,
    });

    const unsafe = replaceOnce(good, SENT_KEEPS, SENT_REFUNDS);
    const broken = `${MAP}:${lineOf(unsafe, SENT_REFUNDS)} ${BROKEN}\n`;
    expectStates({
      label: "a broken rule: the rule, its line and the shortest trace",
      cwd: repo,
      text: unsafe,
      exit: 1,
      out: `${broken}map states: 1 finding(s) in ${MAP}\n`,
    });
    expectStates({
      label: "--mermaid prints no diagram of an unsafe machine",
      cwd: repo,
      text: unsafe,
      args: ["--mermaid"],
      exit: 1,
      out: `${broken}map states: 1 finding(s) in ${MAP}\n`,
    });
    expectExact({
      label: "map lint reports the same finding",
      args: ["map", "lint"],
      cwd: repo,
      exit: 1,
      out: `${broken}map lint: 1 finding(s) in 1 file(s)\n`,
    });

    const unreached = replaceOnce(unsafe, SEND, SEND_NOWHERE);
    expectStates({
      label: "an unreachable state is named; the broken rule behind it is not reachable",
      cwd: repo,
      text: unreached,
      exit: 1,
      out: `${MAP}:${lineOf(unreached, '"states"')} aletha-states: state "shipped" cannot be reached from "open"\nmap states: 1 finding(s) in ${MAP}\n`,
    });

    const plain = good.replace(/```aletha-states\n[^`]*```\n\n/, "");
    expectStates({
      label: "a map without a machine is refused here",
      cwd: repo,
      text: plain,
      exit: 1,
      out: `map states: no state machine in ${MAP}\nfix: add one \`\`\`aletha-states JSON block under \`## Sub-features\`\n`,
    });
    expectExact({
      label: "map lint accepts the map without a machine",
      args: ["map", "lint"],
      cwd: repo,
      exit: 0,
      out: "map lint ok: 1 file(s)\n",
    });
  });
}
