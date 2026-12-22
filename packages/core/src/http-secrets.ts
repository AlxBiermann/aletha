/** What stands in the output where a secret would. */
export const MASK = "***";

/** Headers whose value `aletha drive http` never prints, whatever the call names. */
const ALWAYS_SECRET = ["authorization", "cookie", "proxy-authorization", "set-cookie"];

/** A header given as `<name>: <value>`; the name in lower case. Null when it is none. */
export function parseHeader(text: string): { name: string; value: string } | null {
  const match = /^([!#$%&'*+.^_`|~\w-]+):[ \t]*(.*)$/.exec(text);
  if (match === null) return null;
  const [, name = "", value = ""] = match;
  return { name: name.toLowerCase(), value: value.trimEnd() };
}

/** Whether the value of header `name` (lower case) must stay out of the output. */
export function isSecretHeader(name: string, secretHeaders: readonly string[]): boolean {
  return (
    ALWAYS_SECRET.includes(name) || secretHeaders.some((secret) => secret.toLowerCase() === name)
  );
}

/**
 * The shortest cookie value hidden outside its own header: a shorter one (`theme=1`) would blank
 * digits all over an answer.
 */
const COOKIE_SECRET_CHARS = 8;

/** The cookie values an output must not repeat. */
export function cookieSecrets(values: readonly string[]): string[] {
  return values.filter((value) => value.length >= COOKIE_SECRET_CHARS);
}

/**
 * The texts of a secret header an output could repeat: its value, the credentials after an
 * authorization scheme (`Bearer <token>`), and the values of a cookie header (`cookieSecrets`).
 */
export function headerSecrets(name: string, value: string): string[] {
  const parts = [value];
  if (name.endsWith("authorization")) parts.push(value.replace(/^\S+[ \t]+/, ""));
  if (name === "cookie") {
    const values = value.split(";").map((pair) => pair.slice(pair.indexOf("=") + 1).trim());
    parts.push(...cookieSecrets(values));
  }
  return parts.filter((part) => part !== "");
}

/**
 * `text` with every secret replaced by `MASK`, the longest first, so a secret that contains
 * another one leaves no rest of it. A secret is also replaced as JSON and as a URL would show it.
 */
export function maskSecrets(text: string, secrets: Iterable<string>): string {
  const spellings = [...secrets].flatMap((secret) => [
    secret,
    JSON.stringify(secret).slice(1, -1),
    encodeURIComponent(secret),
  ]);
  const longest = [...new Set(spellings)]
    .filter((spelling) => spelling !== "")
    .sort((a, b) => b.length - a.length);
  if (longest.length === 0) return text;
  return text.replace(
    new RegExp(longest.map((s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")).join("|"), "g"),
    MASK,
  );
}

/** The values of option `name` in `args`, as `--name value` or `--name=value`, with their index. */
function optionValues(args: readonly string[], name: string): { at: number; value: string }[] {
  return args.flatMap((arg, at) => {
    if (arg === name) return [{ at: at + 1, value: args[at + 1] ?? "" }];
    return arg.startsWith(`${name}=`) ? [{ at, value: arg.slice(name.length + 1) }] : [];
  });
}

/**
 * The arguments of `aletha <args>` as a transcript may show them: in a `drive http` call the value
 * of each secret header is `MASK`, in every other call nothing changes.
 */
export function maskHttpArgs(args: readonly string[]): string[] {
  const shown = [...args];
  if (args[0] !== "drive" || args[1] !== "http") return shown;
  const named = optionValues(args, "--secret-header").map(({ value }) => value);
  for (const option of ["--header", "--expect-header"]) {
    for (const { at, value } of optionValues(args, option)) {
      const header = parseHeader(value);
      if (header === null || !isSecretHeader(header.name, named)) continue;
      const prefix = args[at]?.startsWith(`${option}=`) === true ? `${option}=` : "";
      shown[at] = `${prefix}${header.name}: ${MASK}`;
    }
  }
  return shown;
}
