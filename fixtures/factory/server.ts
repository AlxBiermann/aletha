// The stub of GitHub behind an HTTP server on 127.0.0.1, and the real CLI run against it: what the
// drivers of `factory-merge`, `factory-watch` and `factory-revert` share.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { GithubStub } from "./github-stub.ts";

const TOKEN = "dummy-token-for-the-local-stub";

export interface Step {
  readonly label: string;
  /** The arguments after `aletha`. */
  readonly args: readonly string[];
  readonly exit: number;
  readonly includes: readonly string[];
}

/** The environment of a run of Actions whose GitHub is the stub at `url`. */
const actionsEnv = (url: string, repo: string) => ({
  GITHUB_TOKEN: TOKEN,
  GITHUB_API_URL: url,
  GITHUB_REPOSITORY: repo,
  GITHUB_ACTIONS: "true",
  GITHUB_RUN_ID: "4711",
  GITHUB_RUN_ATTEMPT: "1",
});

/** Starts the server; `run` prints a step's transcript and throws when it is not as expected. */
export async function serveGithub(
  github: GithubStub,
  { bin, env, Failure }: { bin: string; env: NodeJS.ProcessEnv; Failure: typeof Error },
) {
  const foreign: string[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (part: Buffer) => (text += part.toString()));
    request.on("end", () => {
      if (request.headers.authorization !== `Bearer ${TOKEN}`) foreign.push(request.url ?? "");
      const url = new URL(request.url ?? "", "http://stub");
      const answer = github.answer(request.method ?? "", url, text === "" ? null : text);
      if (answer === null) return void request.socket.destroy();
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(JSON.stringify(answer.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${String(port)}`;

  const run = async (cwd: string, { label, args, exit, includes }: Step): Promise<string> => {
    const own = { ...env, ...actionsEnv(url, github.repo) };
    const child = spawn(process.execPath, [bin, ...args], { cwd, env: own });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (part: Buffer) => (out += part.toString()));
    }
    const code = await new Promise((resolve, reject) =>
      child.on("error", reject).on("close", resolve),
    );
    console.log(`## ${label}\n$ aletha ${args.join(" ")}\n${out}exit ${String(code)}`);
    const problems = includes.filter((text) => !out.includes(text)).map((text) => `no ${text}`);
    if (code !== exit) problems.push(`exit ${String(code)}, not ${String(exit)}`);
    if (out.includes(TOKEN)) problems.push("the output holds the token");
    if (foreign.length > 0) problems.push(`requests without the token: ${foreign.join(", ")}`);
    if (problems.length > 0) throw new Failure(`${label}: ${problems.join("; ")}`);
    console.log("ok\n");
    return out;
  };
  /** Compares what was changed on GitHub and what the audit log holds so far. */
  const expectDone = (writes: readonly string[], log: readonly string[]): void => {
    console.log(`changed on GitHub:\n${github.writes.map((line) => `  ${line}`).join("\n")}`);
    console.log(
      `the audit log holds:\n${github
        .log()
        .map((line) => `  ${line}`)
        .join("\n")}\n`,
    );
    const [got, want] = [
      [github.writes, github.log()],
      [writes, log],
    ].map((both) => JSON.stringify(both));
    if (got !== want) throw new Failure(`expected ${String(want)}, got ${String(got)}`);
  };
  const stop = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { run, expectDone, stop };
}
