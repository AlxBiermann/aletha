// The report of a skill evaluation (#1090): which sessions loaded the skill, and, apart from that,
// which left a result that the operator's own checks accept. A load proves no result and a result
// proves no load, so the two are never one number. Pressure packs (#1092) go to pressure.mjs. Pure.
import { ARMS, checkResult, pairRuns, parsePack, parseRuns, trialKey } from "./cases.mjs";
import { pressureReport } from "./pressure.mjs";

const RIGHT = new Set(["hit", "correct-rejection"]);
const WRONG = new Set(["miss", "false-activation"]);

/**
 * Whether the session loaded the skill when it should. Unknown when the harness does not show
 * loads, and when a session without a load was cut short: it might still have loaded it.
 */
function routingOf(run, expected, skill) {
  const loaded = run.events.some((event) => event.type === "skill-load" && event.skill === skill);
  if (loaded) return expected ? "hit" : "false-activation";
  if (!run.visible.includes("skill-load") || run.completion === "interrupted") return "unknown";
  return expected ? "miss" : "correct-rejection";
}

/** What the operator's checks say of the session's result, and which of them failed. */
function outcomeOf(run, checks) {
  const results = checks.map((check) => [check, checkResult(run, check)]);
  const failed = results.filter(([, result]) => result === "failed").map(([check]) => check);
  if (run.completion === "interrupted") return { outcome: "incomplete", failed };
  if (failed.length > 0) return { outcome: "failed", failed };
  const unseen = results.some(([, result]) => result === "unknown");
  return { outcome: unseen ? "unknown" : "passed", failed };
}

function scoreRun(run, pack) {
  const { load, checks } = pack.cases.find((item) => item.id === run.case);
  return { run, load, routing: routingOf(run, load, pack.skill), ...outcomeOf(run, checks) };
}

/** `<value>=<n>/<total>` for each of `values` of `field` over `scores`. */
function counts(scores, field, values) {
  return values
    .map((value) => `${value}=${scores.filter((s) => s[field] === value).length}/${scores.length}`)
    .join(" ");
}

function armLines(arm, scores) {
  const mine = scores.filter(({ run }) => run.arm === arm);
  const wanted = mine.filter(({ load }) => load);
  const unwanted = mine.filter(({ load }) => !load);
  const broken = mine.filter(({ routing, outcome }) => routing === "hit" && outcome === "failed");
  return [
    `${arm}: ${mine.length} runs`,
    `  routing, skill wanted: ${counts(wanted, "routing", ["hit", "miss", "unknown"])}`,
    `  routing, skill not wanted: ${counts(unwanted, "routing", ["correct-rejection", "false-activation", "unknown"])}`,
    `  outcome: ${counts(mine, "outcome", ["passed", "failed", "unknown", "incomplete"])}`,
    `  loaded-but-failed=${broken.length}`,
  ];
}

/** 1 right, 0 wrong, null when it cannot be told. */
const routingPoint = ({ routing }) => (RIGHT.has(routing) ? 1 : WRONG.has(routing) ? 0 : null);
const outcomePoint = ({ outcome }) => ({ passed: 1, failed: 0 })[outcome] ?? null;

/** How the pairs changed from the first arm to the second, counting only pairs known on both sides. */
function deltaLine(what, pairs, pointOf) {
  const known = pairs
    .map((pair) => pair.map(pointOf))
    .filter(([base, other]) => base !== null && other !== null);
  const share = (sign) => known.filter(([base, other]) => Math.sign(other - base) === sign).length;
  return `  ${what}: better=${share(1)} worse=${share(-1)} same=${share(0)} not known on both sides=${pairs.length - known.length}`;
}

function routingReport(pack, runs) {
  const scores = runs.map((run) => scoreRun(run, pack));
  const byKey = new Map(scores.map((score) => [trialKey(score.run), score]));
  const { pairs, unpaired } = pairRuns(pack, runs);
  const scored = pairs.map(({ base, other }) => [base, other].map((r) => byKey.get(trialKey(r))));
  const [baseArm, otherArm] = ARMS.routing;
  const delta =
    pairs.length === 0
      ? ["no comparable pair, so no difference is reported"]
      : [
          `${pairs.length} comparable pairs, ${baseArm} to ${otherArm}:`,
          deltaLine("routing", scored, routingPoint),
          deltaLine("outcome", scored, outcomePoint),
        ];
  return [
    ...ARMS.routing.flatMap((arm) => armLines(arm, scores)),
    ...delta,
    ...unpaired.map((line) => `not compared: ${line}`),
    "runs:",
    ...scores.map(({ run, routing, outcome, failed }) => {
      const why = failed.length > 0 ? ` (failed: ${failed.join(", ")})` : "";
      return `  ${trialKey(run)}: ${routing}, ${outcome}${why}`;
    }),
  ];
}

/** The report on the texts of a case pack and its observations; throws when either is invalid. */
export function report(casesText, runsText) {
  const pack = parsePack(casesText);
  const { source, runs } = parseRuns(runsText, pack);
  const label =
    source === "synthetic"
      ? "SYNTHETIC observations, written by hand to show the scoring; no session was run"
      : "recorded observations of real sessions";
  const body = pack.kind === "pressure" ? pressureReport(pack, runs) : routingReport(pack, runs);
  const head = `${pack.pack}: ${pack.cases.length} cases, ${runs.length} runs; ${label}`;
  return [head, ...body].join("\n");
}
