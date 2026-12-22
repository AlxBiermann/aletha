// Driver of features/reference-cli-tui.md: the reference command line in a temp copy, driven in a
// terminal with `aletha drive tty`. Contract: ../SKILL.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, aletha, copyFixture } from "../scripts/drive.mjs";

const APP = "reference/cli-tui";
export const fixtures = ["package.json", "todo.mjs", "store.mjs", "ui.mjs", "smoke.mjs"].map(
  (file) => `${APP}/${file}`,
);

const FILE = "todos.json";
const COMMAND = ["env", `TODO_FILE=${FILE}`, "node", "todo.mjs"];

function caller(cwd) {
  const tty = (args, { exit = 0, includes = [] } = {}) => {
    const { code, out } = aletha(["drive", "tty", ...args], cwd);
    const call = `aletha drive tty ${args.join(" ")}`;
    console.log(`$ ${call}\n${out}exit ${code}`);
    if (code !== exit) throw new DriveFailure(`${call}: expected exit ${exit}, got ${code}`);
    for (const text of includes) {
      if (!out.includes(text)) throw new DriveFailure(`${call}: missing ${JSON.stringify(text)}`);
    }
  };
  /** Runs `todo <args>` to its end and checks exit code and screen. */
  const todo = (args, exit, screen) => {
    tty(["start", "--", ...COMMAND, ...args]);
    tty(["exit-code", "--expect", String(exit)]);
    tty(["screen"], { includes: [`${screen.map((line) => `| ${line}\n`).join("")}cursor: `] });
  };
  return { tty, todo };
}

const titles = (cwd) =>
  JSON.parse(readFileSync(join(cwd, FILE), "utf8"))
    .map(({ title, done }) => `${title}${done ? " (done)" : ""}`)
    .join(", ");

function expectTodos(cwd, expected) {
  const got = titles(cwd);
  if (got !== expected) throw new DriveFailure(`${FILE}: expected ${expected}, got ${got}`);
  console.log(`${FILE}: ${got}\n`);
}

function lines({ todo }, cwd) {
  console.log("## todos are added, an empty text is refused");
  todo(["add", "Buy oat milk from the farm shop"], 0, ["added 1: Buy oat milk from the farm shop"]);
  todo(["add", "Walk dog"], 0, ["added 2: Walk dog"]);
  todo(["add", "Call Ada"], 0, ["added 3: Call Ada"]);
  todo(["add", " "], 2, ["the text of a todo must not be empty"]);
  expectTodos(cwd, "Buy oat milk from the farm shop, Walk dog, Call Ada");
}

function prompt({ tty }, cwd) {
  console.log("## the prompt is answered both ways");
  const answer = (text, exit, says) => {
    tty(["start", "--", ...COMMAND, "rm", "3"]);
    tty(["wait", '^remove "Call Ada"\\? \\[y/N\\]']);
    tty(["send", text]);
    tty(["press", "Enter"]);
    tty(["exit-code", "--expect", String(exit)]);
    tty(["screen", "--expect", `^${says}$`]);
  };
  answer("n", 1, "kept");
  expectTodos(cwd, "Buy oat milk from the farm shop, Walk dog, Call Ada");
  answer("y", 0, "removed 3: Call Ada");
  expectTodos(cwd, "Buy oat milk from the farm shop, Walk dog");
}

function view({ tty, todo }, cwd) {
  console.log("## the full-screen list is moved, toggled, resized and left");
  tty(["start", "--cols", "50", "--rows", "10", "--", ...COMMAND, "ui"]);
  tty(["wait", "^> \\[ \\] Buy oat milk from the farm shop$"]);
  tty(["press", "ArrowDown"]);
  tty(["wait", "^> \\[ \\] Walk dog$"]);
  tty(["press", "Space"]);
  tty(["wait", "^> \\[x\\] Walk dog$"]);
  tty(["resize", "20", "8"]);
  tty(["wait", "^ {2}\\[ \\] Buy oat milk …$"]);
  tty(["screen"], {
    includes: [
      "| Aletha reference CLI\n|\n|   [ ] Buy oat milk …\n| > [x] Walk dog\n|\n",
      "of 20x8, full-screen view\n",
    ],
  });
  tty(["press", "q"]);
  tty(["exit-code", "--expect", "0"]);
  expectTodos(cwd, "Buy oat milk from the farm shop, Walk dog (done)");
  console.log("## a new start still shows the toggled todo");
  todo(["list"], 0, ["1. [ ] Buy oat milk from the farm shop", "2. [x] Walk dog"]);
}

function interrupt({ tty }) {
  console.log("## Ctrl-C leaves a terminal that still echoes and reads lines");
  const script = [
    `TODO_FILE=${FILE} node todo.mjs ui`,
    'echo "left with $?"',
    "stty -a | grep -qw -- -icanon || read line",
    'echo "read $line"',
  ].join("; ");
  tty(["start", "--", "sh", "-c", script]);
  tty(["wait", "^> \\[ \\] Buy oat milk"]);
  tty(["press", "Ctrl-C"]);
  tty(["wait", "^left with 130$"]);
  tty(["send", "still here"]);
  tty(["press", "Enter"]);
  tty(["exit-code", "--expect", "0"]);
  tty(["screen"], { includes: ["| left with 130\n| still here\n| read still here\n"] });
}

export default function drive() {
  const cwd = copyFixture(APP);
  const run = caller(cwd);
  try {
    lines(run, cwd);
    prompt(run, cwd);
    view(run, cwd);
    interrupt(run);
  } finally {
    aletha(["drive", "tty", "close"], cwd);
  }
}
