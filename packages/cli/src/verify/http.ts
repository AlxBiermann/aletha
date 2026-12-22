import { readFileSync } from "node:fs";
import {
  cookieSecrets,
  fillSaved,
  headerSecrets,
  httpProblems,
  isSecretHeader,
  maskSecrets,
  parseHeader,
  parseJson,
  parseJsonExpectation,
  parseJsonPointer,
  parseSave,
  readJsonPointer,
  secretTexts,
  showJson,
  MASK,
} from "@aletha/core";
import type { FillPlace, Hide, HttpExpectations, Parsed, SaveRequest } from "@aletha/core";
import { Command } from "commander";
import { timeoutSeconds } from "./attach-endpoint.ts";
import {
  allowedOrigin,
  collect,
  httpUrl,
  runDrive,
  sessionDir,
  sessionOptions,
  wholeNumber,
} from "./drive-options.ts";
import type { DriveOptions } from "./drive-options.ts";
import { DriveError } from "./failure.ts";
import { checkTarget, sendRequest } from "./http-send.ts";
import type { HttpReply, HttpRequest } from "./http-send.ts";
import { closeSession, readSession, writeSession } from "./http-session.ts";
import type { HttpSession } from "./http-session.ts";
import { isFileError } from "./playwright.ts";

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
/** Answer headers that are always printed; one an expectation names is printed too. */
const SHOWN_HEADERS = ["content-type", "location", "set-cookie"];
const MAX_BODY_LINES = 200;
const MAX_LINE_CHARS = 2000;

/** Options of `aletha drive http <method> <url>`. */
interface HttpOptions extends DriveOptions {
  header: string[];
  secretHeader: string[];
  body?: string;
  bodyFile?: string;
  expectStatus?: string;
  expectHeader: string[];
  expectJson: string[];
  save: string[];
  saveSecret: string[];
  allowOrigin: string[];
  redirect: boolean;
  timeout?: string;
}

/** One call, ready to be sent and judged. */
interface Call {
  readonly request: HttpRequest;
  readonly expected: HttpExpectations;
  readonly saves: readonly (SaveRequest & { readonly secret: boolean })[];
}

/** The value of an option, or a refusal that names it. */
function take<T>(parsed: Parsed<T>, option: string): T {
  if (parsed.ok) return parsed.value;
  throw new DriveError(`${option}: ${parsed.reason}`);
}

type Fill = (text: string, place: FillPlace, option: string) => string;

function headerPair(text: string, option: string, fill: Fill): [string, string] {
  const header = parseHeader(text);
  if (header === null) {
    throw new DriveError(`${option} takes "<name>: <value>"; one has no colon or no name`);
  }
  const value = fill(header.value, "header", option);
  if (/[\0\r\n]/.test(value)) {
    throw new DriveError(`${option} ${header.name}: the value holds a line break`);
  }
  return [header.name, value];
}

/** The text of `--body` or `--body-file`; null without either. */
function givenBody(options: HttpOptions): { text: string; option: string } | null {
  const { body, bodyFile } = options;
  if (body !== undefined && bodyFile !== undefined) {
    throw new DriveError("pass --body or --body-file, not both");
  }
  if (body !== undefined) return { text: body, option: "--body" };
  if (bodyFile === undefined) return null;
  try {
    return { text: readFileSync(bodyFile, "utf8"), option: "--body-file" };
  } catch (error) {
    if (!isFileError(error)) throw error;
    throw new DriveError(`--body-file: ${error instanceof Error ? error.message : bodyFile}`);
  }
}

/**
 * The body with its placeholders filled. Its type is JSON unless a header names one; a body whose
 * type the caller named is sent as it is, so a test can send broken JSON.
 */
function filledBody(
  options: HttpOptions,
  method: string,
  headers: Map<string, string>,
  fill: Fill,
): string | null {
  const given = givenBody(options);
  if (given === null) return null;
  if (method === "GET" || method === "HEAD") throw new DriveError(`${method} takes no body`);
  const named = headers.has("content-type");
  if (!named) headers.set("content-type", "application/json");
  const isJson = /[/+]json\b/i.test(headers.get("content-type") ?? "");
  const text = fill(given.text, isJson ? "json" : "text", given.option);
  if (!named && parseJson(text) === undefined) {
    throw new DriveError(
      `${given.option} is not JSON; to send it as it is, name its type with --header "Content-Type: …"`,
    );
  }
  return text;
}

/** What the options ask of the answer, their placeholders filled. */
function expectations(options: HttpOptions, fill: Fill, hide: Hide): HttpExpectations {
  const { expectStatus: status } = options;
  return {
    status: status === undefined ? undefined : wholeNumber(status, "--expect-status", [100, 599]),
    headers: options.expectHeader.map((text) => headerPair(text, "--expect-header", fill)),
    json: options.expectJson.map((text) =>
      take(parseJsonExpectation(fill(text, "json", "--expect-json"), hide), "--expect-json"),
    ),
  };
}

/** Checks and completes a call; nothing is sent and nothing is written. */
function plan(method: string, target: string, options: HttpOptions, session: HttpSession): Call {
  if (!METHODS.includes(method)) {
    throw new DriveError(`method "${method}" is not one of ${METHODS.join(", ")}, or close`);
  }
  const values = new Map([...session.saved].map(([name, { value }]) => [name, value]));
  const fill: Fill = (text, place, option) => take(fillSaved(text, values, place), option);
  const origins = options.allowOrigin.map(allowedOrigin);
  const url = httpUrl(fill(target, "url", "the URL"), "the URL");
  checkTarget(url, origins, "the URL");
  const headers = new Map(options.header.map((text) => headerPair(text, "--header", fill)));
  const body = filledBody(options, method, headers, fill);
  const hide: Hide = (text) => maskSecrets(text, savedSecrets(session));
  const expected = expectations(options, fill, hide);
  const saves = [
    ...options.save.map((text) => ({ ...take(parseSave(text), "--save"), secret: false })),
    ...options.saveSecret.map((text) => ({
      ...take(parseSave(text), "--save-secret"),
      secret: true,
    })),
  ];
  const request = {
    method,
    url,
    headers,
    body,
    origins,
    secretHeaders: options.secretHeader,
    follow: options.redirect,
    timeout: timeoutSeconds(options.timeout),
  };
  return { request, expected, saves };
}

/** The body as text, or null when it is not UTF-8 text. */
function bodyText(body: Buffer): string | null {
  const text = body.toString("utf8");
  return text.includes("\uFFFD") || text.includes("\0") ? null : text;
}

/**
 * The body as printed: JSON indented, secrets hidden, control characters dropped, and only then
 * long lines cut.
 */
function bodyLines(body: Buffer, text: string | null, json: unknown, hide: Hide): string[] {
  if (text === null) return [`(${String(body.length)} bytes that are no text)`];
  if (text === "") return [];
  const whole = json === undefined ? text.trimEnd() : JSON.stringify(json, null, 2);
  const lines = hide(whole).split("\n");
  const shown = lines
    .slice(0, MAX_BODY_LINES)
    .map((line) => line.replace(/[^\P{Cc}\t]/gu, ""))
    .map((line) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line));
  const rest = lines.length - shown.length;
  return rest === 0 ? shown : [...shown, `… ${String(rest)} more line(s)`];
}

/** A header line; the value of a secret one is hidden, of a cookie only its name shown. */
function headerLine(mark: string, name: string, value: string, secret: boolean): string {
  if (!secret) return `${mark} ${name}: ${value}`;
  const cookie = name === "set-cookie" ? `${value.split("=")[0] ?? ""}=` : "";
  return `${mark} ${name}: ${cookie}${MASK}`;
}

/** The secret values an earlier call saved. */
function savedSecrets({ saved }: HttpSession): string[] {
  return [...saved.values()]
    .filter(({ secret }) => secret)
    .flatMap(({ value }) => secretTexts(value));
}

/** The secrets among the headers of a request or an answer. */
function secretsIn(headers: Iterable<readonly [string, string]>, named: readonly string[]) {
  return [...headers]
    .filter(([name]) => isSecretHeader(name, named) && name !== "set-cookie")
    .flatMap(([name, value]) => headerSecrets(name, value));
}

/** What the output of a call must not repeat before its answer is there. */
function sentSecrets({ request }: Call, session: HttpSession): string[] {
  return [
    ...savedSecrets(session),
    ...secretsIn(request.headers, request.secretHeaders),
    ...cookieSecrets(session.cookies.map(({ value }) => value)),
  ];
}

/** What it must not repeat of the answer: secret headers, values `--save-secret` keeps, cookies. */
function answeredSecrets({ request, saves }: Call, reply: HttpReply, json: unknown): string[] {
  const saved = saves
    .filter(({ secret }) => secret)
    .map(({ pointer }) => readJsonPointer(json, parseJsonPointer(pointer) ?? []));
  return [
    ...secretsIn(reply.headers, request.secretHeaders),
    ...saved.flatMap(secretTexts),
    ...cookieSecrets(reply.cookies.map(({ value }) => value)),
  ];
}

/** The transcript of one exchange. A body line is indented, so none can pass for a line of ours. */
function printExchange(call: Call, reply: HttpReply, lines: readonly string[], hide: Hide): void {
  const { request, expected } = call;
  const secret = (name: string): boolean => isSecretHeader(name, request.secretHeaders);
  const named = [...SHOWN_HEADERS, ...expected.headers.map(([name]) => name)];
  console.log(hide(`${request.method} ${request.url.href}`));
  for (const [name, value] of request.headers) {
    console.log(hide(headerLine(">", name, value, secret(name))));
  }
  console.log(`${String(reply.status)} ${reply.reason}`.trimEnd());
  for (const [name, value] of reply.headers) {
    if (named.includes(name)) console.log(hide(headerLine("<", name, value, secret(name))));
  }
  for (const line of lines) console.log(`  ${line}`);
}

/** The saved values after the answer, or a line per pointer that names nothing in it. */
function savedValues(call: Call, session: HttpSession, json: unknown) {
  const saved = new Map(session.saved);
  const problems: string[] = [];
  for (const { name, pointer, secret } of call.saves) {
    const value = readJsonPointer(json, parseJsonPointer(pointer) ?? []);
    if (value === undefined) problems.push(`--save ${name}: the answer has nothing at ${pointer}`);
    else saved.set(name, { value, secret });
  }
  return { saved, problems };
}

/** The answer's headers by name, a repeated one joined. */
function joined(headers: HttpReply["headers"]): Map<string, string> {
  const map = new Map<string, string>();
  for (const [name, value] of headers) {
    const before = map.get(name);
    map.set(name, before === undefined ? value : `${before}, ${value}`);
  }
  return map;
}

/** Plans and sends the call; a refusal does not repeat a secret either. */
async function exchange(
  method: string,
  target: string,
  options: HttpOptions,
  session: HttpSession,
): Promise<{ call: Call; reply: HttpReply }> {
  let secrets = savedSecrets(session);
  try {
    const call = plan(method, target, options, session);
    secrets = sentSecrets(call, session);
    return { call, reply: await sendRequest(call.request, session.cookies, Date.now()) };
  } catch (error) {
    if (!(error instanceof DriveError)) throw error;
    throw new DriveError(maskSecrets(error.message, secrets));
  }
}

/** Sends one request, prints the answer and judges it; returns what did not hold. */
async function send(method: string, target: string, options: HttpOptions): Promise<string[]> {
  const out = sessionDir(options);
  const session = readSession(out, options.session);
  const { call, reply } = await exchange(method, target, options, session);
  const text = bodyText(reply.body);
  const json = text === null ? undefined : parseJson(text);
  const secrets = [...sentSecrets(call, session), ...answeredSecrets(call, reply, json)];
  const hide: Hide = (line) => maskSecrets(line, secrets);
  printExchange(call, reply, bodyLines(reply.body, text, json, hide), hide);
  const { saved, problems: unsaved } = savedValues(call, session, json);
  const answer = { status: reply.status, headers: joined(reply.headers), json };
  const problems = [...httpProblems(answer, call.expected, hide), ...unsaved];
  const kept = problems.length === 0 ? saved : session.saved;
  writeSession(out, session, { cookies: reply.cookies, saved: kept });
  if (problems.length === 0) {
    for (const { name } of call.saves) {
      const value = saved.get(name);
      console.log(
        `saved: ${name} = ${value?.secret === true ? MASK : showJson(value?.value, hide)}`,
      );
    }
  }
  return problems;
}

function close(options: DriveOptions): string[] {
  const held = closeSession(sessionDir(options));
  const { session } = options;
  console.log(held ? `closed: session ${session}` : `closed: session ${session} was not open`);
  return [];
}

/** Adds the options of a request. */
function requestOptions(command: Command): Command {
  return sessionOptions(command)
    .option("--header <name: value>", "a request header (repeatable)", collect, [])
    .option(
      "--secret-header <name>",
      "a header whose value is never printed, besides authorization and cookie (repeatable)",
      collect,
      [],
    )
    .option("--body <json>", "the request body")
    .option("--body-file <file>", "a file that holds the request body")
    .option("--expect-status <n>", "exit 1 unless the answer has this status")
    .option("--expect-header <name: value>", "exit 1 unless it has this header", collect, [])
    .option(
      "--expect-json <pointer=json>",
      'exit 1 unless the body holds this value there, e.g. /title="Buy milk" (repeatable)',
      collect,
      [],
    )
    .option(
      "--save <name=pointer>",
      "keep the value there for later calls, which write it as %{name} (repeatable)",
      collect,
      [],
    )
    .option("--save-secret <name=pointer>", "like --save, never printed (repeatable)", collect, [])
    .option("--allow-origin <origin>", "another origin the call may reach", collect, [])
    .option("--no-redirect", "judge a redirect itself instead of following it")
    .option("--timeout <seconds>", "seconds to wait for the answer, 1 to 600 (default: 30)");
}

/** `aletha drive http <method> <url>` and `aletha drive http close`. */
export function httpCommand(): Command {
  const http = requestOptions(new Command("http"))
    .description(
      "send a request to an app on this machine, print the answer and judge it; cookies and saved values stay in the session",
    )
    .argument("<method>", METHODS.join(", "))
    .argument("<url>", "an http or https URL on 127.0.0.1, localhost or [::1]")
    .enablePositionalOptions()
    .action(async (method: string, url: string, options: HttpOptions) => {
      process.exitCode = await runDrive("http", () => send(method, url, options));
    });
  sessionOptions(http.command("close"))
    .description("forget the session's cookies and saved values")
    .action(async (options: DriveOptions) => {
      process.exitCode = await runDrive("http", () => close(options));
    });
  return http;
}
