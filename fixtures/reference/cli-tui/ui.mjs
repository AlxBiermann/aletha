// `todo ui`: the todos as a full-screen list. The state shows in characters (`>` for the selected
// row, `[x]` for done), never in colour alone.
import { readTodos, writeTodos } from "./store.mjs";

const ESC = "\x1b";
/** A cursor key, or any other character. */
const KEY = new RegExp(`${ESC}[[O][A-Z]|[^]`, "g");
const ENTER_VIEW = "\x1b[?1049h\x1b[?25l";
const LEAVE_VIEW = "\x1b[?25h\x1b[?1049l";
const CLEAR = "\x1b[H\x1b[2J";
const TITLE = "Aletha reference CLI";
const HELP = "up/down move, space toggles, q leaves";
/** The rows around the list: the title, the help and an empty one after and before them. */
const FRAME_ROWS = 4;

const KEYS = {
  "\x1b[A": "up",
  "\x1bOA": "up",
  "\x1b[B": "down",
  "\x1bOB": "down",
  " ": "toggle",
  q: "leave",
  "\x03": "interrupt",
};

/** `text` cut to `width` characters, the last one `…` when something is missing. */
const fit = (text, width) => (text.length <= width ? text : `${text.slice(0, width - 1)}…`);

function render(todos, selected, { columns = 80, rows = 24 }) {
  const height = Math.max(rows - FRAME_ROWS, 1);
  const first = Math.max(0, selected - height + 1);
  const lines = todos.map(
    ({ title, done }, index) => `${index === selected ? ">" : " "} [${done ? "x" : " "}] ${title}`,
  );
  const list = lines.length === 0 ? ["No todos yet"] : lines.slice(first, first + height);
  return CLEAR + [TITLE, "", ...list, "", HELP].map((line) => fit(line, columns)).join("\r\n");
}

/** Shows the list until the user leaves; resolves to the exit code. */
export function showList({ stdin, stdout }) {
  const todos = readTodos();
  let selected = 0;
  const draw = () => stdout.write(render(todos, selected, stdout));

  return new Promise((resolve) => {
    const leave = (code) => {
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      stdout.write(LEAVE_VIEW);
      resolve(code);
    };
    const actions = {
      up: () => (selected = Math.max(selected - 1, 0)),
      down: () => (selected = Math.min(selected + 1, Math.max(todos.length - 1, 0))),
      toggle: () => {
        if (todos.length === 0) return;
        todos[selected].done = !todos[selected].done;
        writeTodos(todos);
      },
    };
    const onKey = (key) => {
      const action = KEYS[key];
      if (action === "leave") return leave(0);
      if (action === "interrupt") return leave(130);
      if (action === undefined) return;
      actions[action]();
      draw();
    };
    if (stdin.isTTY) stdin.setRawMode(true);
    stdout.write(ENTER_VIEW);
    draw();
    stdout.on("resize", draw);
    // Several keys can arrive in one chunk, when they are typed fast or piped in.
    stdin.setEncoding("utf8").on("data", (text) => {
      for (const [key] of text.matchAll(KEY)) {
        if (stdin.isPaused()) return;
        onKey(key);
      }
    });
    stdin.on("end", () => leave(0));
  });
}
