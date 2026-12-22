// Driver of features/drive-tty.md: `aletha drive tty` on a prompt and a scratch full-screen
// program. Contract: ../SKILL.md. The terminal is the system's own `script`; the screen is read
// with the `@xterm/headless` of the root install.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DriveFailure, FIXTURES, aletha, makeTempDir } from "../scripts/drive.mjs";

export const fixtures = ["drive/tty/screen.mjs"];

/** Runs `aletha drive tty <args>` in `cwd`, prints it, checks exit code and texts. */
function caller(cwd) {
  return (args, { exit = 0, includes = [] } = {}) => {
    const { code, out } = aletha(["drive", "tty", ...args], cwd);
    const call = `aletha drive tty ${args.join(" ")}`;
    console.log(`$ ${call}\n${out}exit ${code}`);
    if (code !== exit) throw new DriveFailure(`${call}: expected exit ${exit}, got ${code}`);
    for (const text of includes) {
      if (!out.includes(text)) throw new DriveFailure(`${call}: missing ${JSON.stringify(text)}`);
    }
    return out;
  };
}

function prompt(tty) {
  console.log("## a prompt is answered, and output and exit code are read");
  tty(["start", "--", "sh", "-c", 'printf "name? "; read name; echo "hello $name"; exit 3']);
  tty(["wait", "^name\\?"]);
  tty(["screen"], { includes: ["| name?\ncursor: row 1, column 7 of 80x24\n"] });
  tty(["send", "Ada"]);
  tty(["press", "Enter"]);
  tty(["exit-code", "--expect", "3"], { includes: ["exit: 3\n"] });
  tty(["screen", "--expect", "^hello Ada$"], { includes: ["ended: with exit 3\n"] });
  tty(["screen", "--expect", "^hello Bob$"], {
    exit: 1,
    includes: ["drive tty: the screen above does not match /^hello Bob$/\n"],
  });
  tty(["send", "more"], {
    exit: 1,
    includes: ['drive tty: send "more": the command has ended with exit 3\n'],
  });
}

function fullScreen(tty) {
  console.log("## a full-screen program is read as its visible screen, also after a resize");
  const program = [process.execPath, join(FIXTURES, fixtures[0])];
  const start = ["start", "--cols", "40", "--rows", "10", "--", ...program];
  tty(start, { includes: ['drive tty: closed stale session "aletha" before starting\n'] });
  tty(["wait", "^size 40x10$"]);
  tty(["press", "ArrowUp"]);
  tty(["wait", "^key up$"]);
  tty(["resize", "50", "12"]);
  tty(["wait", "^size 50x12$"]);
  tty(["screen"], {
    includes: ["| size 50x12\n| key up\ncursor: row 2, column 7 of 50x12, full-screen view\n"],
  });
  tty(["wait", "^never$", "--timeout", "1"], {
    exit: 1,
    includes: ["drive tty: 1 s went by and the screen above does not match /^never$/\n"],
  });
  tty(["press", "q"]);
  tty(["exit-code", "--expect", "4"]);
}

function closing(tty, cwd) {
  console.log("## close ends every process of the terminal");
  tty(["start", "--", "sh", "-c", "trap '' HUP; echo pid $$; while :; do sleep 1; done"]);
  tty(["wait", "^pid \\d+$"]);
  const pid = /pid (\d+)/.exec(tty(["screen"]))?.[1];
  const state = join(cwd, ".aletha/.cache/drive/aletha/tty-state.json");
  const holder = JSON.parse(readFileSync(state, "utf8")).pid;
  tty(["close"], { includes: ["closed: session aletha\n"] });
  const left = spawnSync("ps", ["-o", "pid=,command=", "-p", `${pid},${holder}`], {
    encoding: "utf8",
  });
  if (left.stdout.trim() !== "") throw new DriveFailure(`close left ${left.stdout.trim()}`);
  tty(["screen"], { exit: 1, includes: ['drive tty: session "aletha" is not open; run'] });
}

export default function drive() {
  const cwd = makeTempDir();
  const tty = caller(cwd);
  try {
    prompt(tty);
    fullScreen(tty);
    closing(tty, cwd);
  } finally {
    aletha(["drive", "tty", "close"], cwd);
  }
}
