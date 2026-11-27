// The shell parser of the command guard (`tools/hooks/command-guard.mjs`), split off with #134:
// it splits a command line into simple-command word lists the guard's rules judge. Quotes,
// escapes, comments, redirections (`>`, `<`, `&>`, `&>>`, `2>&1`) and heredoc bodies are handled
// well enough for a guard; this is not a full shell parser. Separators (`;`, `&`, `|`, `(`, `)`,
// newline) end a simple command, so a subshell `( … )` reads like a group `{ …; }`. Command
// substitutions (`$(…)`, `` `…` ``) are returned separately in `nested` and leave `SUBSTITUTION`
// in their word, so a word built at run time stays visible.
//
// Words lose their quotes, so the parser also keeps a copy of each word in which every quoted or
// escaped character is masked (`masked`): a rule that asks what the shell still expands (a brace,
// a glob, a variable) tests that copy and tells `'{a,b}'` from `{a,b}`. Inside double quotes `$`
// and substitutions stay unmasked, as the shell expands them there. The copies are kept per word
// text for the command being checked (`forgetMasks` starts a new one); a word that occurs quoted
// and unquoted keeps every character unmasked that any occurrence leaves unmasked.

const SUBSTITUTION = "$(…)";
const QUOTED = "\0";
const MASKS = new Map();
// A file descriptor before `>` or `<`: a number, or a variable that bash 4.1+ and zsh assign one.
const DESCRIPTOR = /^(\d+|\{[A-Za-z_][A-Za-z0-9_]*\})$/;

/** The copy of `word` with its quoted characters masked; the word itself when it is unknown. */
export function masked(word) {
  return MASKS.get(word) ?? word;
}

/** Forgets the masked copies of the words parsed so far: a new command is being checked. */
export function forgetMasks() {
  MASKS.clear();
}

function remember(word, mask) {
  const known = MASKS.get(word);
  if (known === undefined) MASKS.set(word, mask);
  else MASKS.set(word, Array.from(known, (c, k) => (c === QUOTED ? mask[k] : c)).join(""));
}

// Adds `text` to the word; `quoted` marks it as quoted text, also when it is empty (`''`, `""`).
function add(s, text, quoted) {
  s.word += text;
  s.mask += quoted ? QUOTED.repeat(text.length) : text;
  s.quoted ||= quoted;
  s.inWord = true;
}

function endWord(s) {
  if (s.inWord && s.skipWord) s.skipWord = false;
  else if (s.inWord) {
    s.segment.push(s.word);
    remember(s.word, s.mask);
  }
  s.word = "";
  s.mask = "";
  s.inWord = false;
  s.quoted = false;
}

function endSegment(s) {
  endWord(s);
  if (s.segment.length > 0) s.segments.push(s.segment);
  s.segment = [];
}

// `$(…)` or `` `…` `` at `s.i`: its text goes to `nested`, the word gets `SUBSTITUTION`.
function substitution(s) {
  const { cmd } = s;
  let end;
  if (cmd[s.i] === "`") {
    const close = cmd.indexOf("`", s.i + 1);
    end = close === -1 ? cmd.length : close;
    s.nested.push(cmd.slice(s.i + 1, end));
  } else end = captureParen(s, s.i + 2);
  s.i = end;
  add(s, SUBSTITUTION, false);
}

function captureParen(s, start) {
  let depth = 1;
  let i = start;
  for (; i < s.cmd.length; i++) {
    if (s.cmd[i] === "(") depth++;
    else if (s.cmd[i] === ")" && --depth === 0) break;
  }
  s.nested.push(s.cmd.slice(start, i));
  return i;
}

function escaped(s) {
  if (s.cmd[s.i + 1] !== "\n") add(s, s.cmd[s.i + 1] ?? "", true);
  s.i++;
}

function singleQuoted(s) {
  const end = s.cmd.indexOf("'", s.i + 1);
  const stop = end === -1 ? s.cmd.length : end;
  add(s, s.cmd.slice(s.i + 1, stop), true);
  s.i = stop;
}

function doubleQuoted(s) {
  add(s, "", true);
  for (s.i++; s.i < s.cmd.length && s.cmd[s.i] !== '"'; s.i++) {
    const c = s.cmd[s.i];
    if (c === "\\" && s.i + 1 < s.cmd.length) add(s, s.cmd[++s.i], true);
    else if (opensSubstitution(c, s)) substitution(s);
    else add(s, c, c !== "$");
  }
}

function comment(s) {
  const end = s.cmd.indexOf("\n", s.i);
  s.i = end === -1 ? s.cmd.length : end - 1;
}

function heredoc(s) {
  endWord(s);
  let i = s.i + 2;
  const stripTabs = s.cmd[i] === "-";
  if (stripTabs) i++;
  while (s.cmd[i] === " " || s.cmd[i] === "\t") i++;
  let delimiter = "";
  for (; i < s.cmd.length && !/[\s;&|<>()]/.test(s.cmd[i]); i++) {
    if (!`'"\\`.includes(s.cmd[i])) delimiter += s.cmd[i];
  }
  if (delimiter) s.heredocs.push({ delimiter, stripTabs });
  s.i = i - 1;
}

// A redirection operator (`>`, `>>`, `<`, `2>&1`, `&>`, `&>>`): an unquoted number or `{name}`
// right before `>` or `<` is its file descriptor, no word (`&>` takes none), and its target word
// is skipped.
function redirection(s) {
  const descriptor = s.cmd[s.i] !== "&" && DESCRIPTOR.test(s.word) && !s.quoted;
  if (descriptor) s.inWord = false;
  endWord(s);
  while (/[<>&|]/.test(s.cmd[s.i + 1] ?? "")) s.i++;
  s.skipWord = true;
}

// The index after the body of the heredoc `doc` that starts at `start`: after its delimiter line.
function bodyEnd(cmd, start, { delimiter, stripTabs }) {
  let i = start;
  while (i < cmd.length) {
    const end = cmd.indexOf("\n", i);
    const stop = end === -1 ? cmd.length : end;
    const line = cmd.slice(i, stop);
    i = stop + 1;
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
  }
  return i;
}

// After a newline, the bodies of the heredocs opened on the line before.
function newline(s) {
  endSegment(s);
  if (s.heredocs.length === 0) return;
  let i = s.i + 1;
  for (const doc of s.heredocs) i = bodyEnd(s.cmd, i, doc);
  s.i = i - 1;
  s.heredocs = [];
}

function opensSubstitution(c, s) {
  return c === "`" || (c === "$" && s.cmd[s.i + 1] === "(");
}

function opensHeredoc(c, s) {
  return c === "<" && s.cmd[s.i + 1] === "<" && s.cmd[s.i + 2] !== "<";
}

function opensRedirection(c, s) {
  return c === ">" || c === "<" || (c === "&" && s.cmd[s.i + 1] === ">");
}

// The first matching entry handles the character at `s.i`; any other character joins the word.
const HANDLERS = [
  [(c) => c === "\\", escaped],
  [(c) => c === "'", singleQuoted],
  [(c) => c === '"', doubleQuoted],
  [opensSubstitution, substitution],
  [(c, s) => c === "#" && !s.inWord, comment],
  [opensHeredoc, heredoc],
  [opensRedirection, redirection],
  [(c) => c === "\n", newline],
  [(c) => ";&|()".includes(c), endSegment],
  [(c) => /\s/.test(c), endWord],
];

/** The simple commands of `cmd` as word lists, and the command substitutions in it. */
export function parse(cmd) {
  const s = { cmd, i: 0, segments: [], nested: [], heredocs: [], segment: [], word: "", mask: "" };
  s.inWord = false;
  s.skipWord = false;
  s.quoted = false;
  for (; s.i < cmd.length; s.i++) {
    const c = cmd[s.i];
    const handler = HANDLERS.find(([opens]) => opens(c, s));
    if (handler === undefined) add(s, c, false);
    else handler[1](s);
  }
  endSegment(s);
  return { segments: s.segments, nested: s.nested };
}
