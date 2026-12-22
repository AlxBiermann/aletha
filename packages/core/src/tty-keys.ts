/**
 * The bytes a terminal sends for a key: `normal`, and `application` while the program has switched
 * the cursor keys to application mode (DECCKM), which most full-screen programs do.
 */
export interface KeyBytes {
  readonly normal: string;
  readonly application: string;
}

const same = (bytes: string): KeyBytes => ({ normal: bytes, application: bytes });
const cursor = (final: string): KeyBytes => ({
  normal: `\u001b[${final}`,
  application: `\u001bO${final}`,
});

const KEYS: Readonly<Record<string, KeyBytes>> = {
  Enter: same("\r"),
  Tab: same("\t"),
  "Shift-Tab": same("\u001b[Z"),
  Escape: same("\u001b"),
  Space: same(" "),
  Backspace: same("\u007f"),
  Delete: same("\u001b[3~"),
  Insert: same("\u001b[2~"),
  ArrowUp: cursor("A"),
  ArrowDown: cursor("B"),
  ArrowRight: cursor("C"),
  ArrowLeft: cursor("D"),
  Home: cursor("H"),
  End: cursor("F"),
  PageUp: same("\u001b[5~"),
  PageDown: same("\u001b[6~"),
  F1: same("\u001bOP"),
  F2: same("\u001bOQ"),
  F3: same("\u001bOR"),
  F4: same("\u001bOS"),
  F5: same("\u001b[15~"),
  F6: same("\u001b[17~"),
  F7: same("\u001b[18~"),
  F8: same("\u001b[19~"),
  F9: same("\u001b[20~"),
  F10: same("\u001b[21~"),
  F11: same("\u001b[23~"),
  F12: same("\u001b[24~"),
};

/** The key names `aletha drive tty press` takes, for its help and its refusal. */
export const TTY_KEY_NAMES = [...Object.keys(KEYS), "Ctrl-A to Ctrl-Z", "one character"].join(", ");

/** The bytes of key `name`: a named key, `Ctrl-<letter>` or a single character; null for none. */
export function ttyKeyBytes(name: string): KeyBytes | null {
  if (Object.hasOwn(KEYS, name)) return KEYS[name] ?? null;
  const letter = /^Ctrl-([A-Za-z])$/.exec(name)?.[1];
  if (letter !== undefined)
    return same(String.fromCharCode(letter.toUpperCase().charCodeAt(0) - 64));
  return /^\P{Cc}$/u.test(name) ? same(name) : null;
}
