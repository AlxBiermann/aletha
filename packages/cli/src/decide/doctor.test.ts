import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import { parsePolicy, renderCodeowners } from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../index.ts";
import { localFolder } from "../local/index.ts";
import { initScratchGit } from "../testing/index.ts";

const policy = parsePolicy(
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../../../fixtures/decide/doctor-policy.json"),
      "utf8",
    ),
  ),
);
const local = { provider: "local", model: "alias", baseUrl: "http://127.0.0.1:8009" };
const reply = {
  model: "answering-model",
  answers: { skyBlue: { type: "noul", noul: 0.9 } },
  usage: { input_tokens: 9, output_tokens: 2 },
};
const off = { code: 0, out: "decision model: not configured\n", err: "" };
const scratch = new Set<string>();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  scratch.clear();
});

function writePolicy(root: string, decisionModel?: unknown) {
  const file = join(root, ".aletha/policy.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...policy, decisionModel }));
  return file;
}

function repository() {
  const home = mkdtempSync(join(tmpdir(), "aletha-decide-"));
  scratch.add(home);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const tree = join(home, "repo");
  const cwd = join(tree, "nested");
  mkdirSync(cwd, { recursive: true });
  initScratchGit({ cwd: tree, env, branch: "main", quiet: true });
  return { tree, env, cwd };
}

// Run the registered action with the real client. Intercept every fetch, including unexpected
// attempts on opt-out and hosted paths, before the client can reach a socket.
function diagnostic() {
  const { tree, env, cwd } = repository();
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("unexpected fetch"));
  vi.stubGlobal("fetch", fetcher);
  async function run() {
    let out = "";
    let err = "";
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      out += `${format(...args)}\n`;
    });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      err += `${format(...args)}\n`;
    });
    const before = { cwd: process.cwd(), env: process.env, code: process.exitCode };
    try {
      process.chdir(cwd);
      process.env = env;
      process.exitCode = 0;
      await createProgram().parseAsync(["decide", "doctor"], { from: "user" });
      return { code: process.exitCode, out, err };
    } finally {
      process.env = before.env;
      process.chdir(before.cwd);
      process.exitCode = before.code;
    }
  }
  return { tree, env, fetcher, run };
}

describe("doctor policy", () => {
  it("opts out with no policy from a subdirectory", async () => {
    const { run, fetcher } = diagnostic();
    expect(await run()).toEqual(off);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("opts out when the work tree omits the key even with a configured local folder", async () => {
    const { tree, env, fetcher, run } = diagnostic();
    writePolicy(localFolder(tree, { env }), local);
    writePolicy(tree);
    expect(await run()).toEqual(off);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses the local folder from a subdirectory when the work tree has no policy", async () => {
    const { tree, env, fetcher, run } = diagnostic();
    writePolicy(localFolder(tree, { env }), local);
    fetcher.mockResolvedValueOnce(Response.json(reply));
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.out).toContain("local alias: answered");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(["invalid JSON", "invalid model", "dangling link"])(
    "refuses a work tree's %s without exposing input or probing the local fallback",
    async (problem) => {
      const { tree, env, fetcher, run } = diagnostic();
      writePolicy(localFolder(tree, { env }), local);
      mkdirSync(join(tree, ".aletha"));
      const file = join(tree, ".aletha/policy.json");
      if (problem === "invalid JSON") writeFileSync(file, "private-marker\nbroken");
      if (problem === "invalid model")
        writePolicy(tree, { ...local, baseUrl: "http://user:private-marker@127.0.0.1" });
      if (problem === "dangling link") symlinkSync("missing", file);
      expect(await run()).toEqual({
        code: 1,
        out: "",
        err: "decision model: invalid policy\nfix: run aletha policy check .aletha/policy.json from the work tree root\n",
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each(["invalid model", "dangling link"])(
    "refuses a local folder's %s rather than opting out",
    async (problem) => {
      const { tree, env, fetcher, run } = diagnostic();
      const folder = localFolder(tree, { env });
      if (problem === "invalid model") writePolicy(folder, null);
      else {
        mkdirSync(join(folder, ".aletha"), { recursive: true });
        symlinkSync("missing", join(folder, ".aletha/policy.json"));
      }
      expect(await run()).toEqual({
        code: 1,
        out: "",
        err: "decision model: invalid policy\nfix: run aletha policy check .aletha/policy.json from the repository's local folder\n",
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});

it("doctor without access names the hosted provider and how to set the missing key", async () => {
  const { tree, fetcher, run } = diagnostic();
  writePolicy(tree, { provider: "typesafe", model: "jev-1.14.0" });
  expect(await run()).toEqual({
    code: 1,
    out: "",
    err: "decision model: typesafe jev-1.14.0: no access\nfix: set TYPESAFE_API_KEY and retry aletha decide doctor\n",
  });
  expect(fetcher).not.toHaveBeenCalled();
});

describe("doctor result", () => {
  it.each([
    [0.1, "no"],
    [0.5, "unsure"],
    [0.9, "yes"],
  ] as const)("reports a matched %s as access regardless of the answer", async (noul, value) => {
    const { tree, run, fetcher } = diagnostic();
    writePolicy(tree, { ...local, model: "alias\nline" });
    fetcher.mockResolvedValueOnce(
      Response.json({
        ...reply,
        model: "answer\r\n\u001b[0m\u2028\u2029\u202e",
        answers: { skyBlue: { type: "noul", noul } },
      }),
    );
    expect(await run()).toEqual({
      code: 0,
      out: `decision model: local alias\\u{a}line: answered\ndecision: skyBlue = ${value} (model: answer\\u{d}\\u{a}\\u{1b}[0m\\u{2028}\\u{2029}\\u{202e})\n`,
      err: "",
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    ["https://user:private-marker@localhost", "Authorization: Bearer private-marker"],
    ["https:/user:private-marker@localhost", "https:user:private-marker@localhost"],
    ["http:\\user:private-marker@localhost", "https:/user:private-marker@localhost"],
  ])("redacts credentials in configured and answering IDs: %s", async (model, answering) => {
    const { tree, run, fetcher } = diagnostic();
    writePolicy(tree, { ...local, model });
    fetcher.mockResolvedValueOnce(Response.json({ ...reply, model: answering }));
    expect(await run()).toEqual({
      code: 0,
      out: "decision model: local [redacted]: answered\ndecision: skyBlue = yes (model: [redacted])\n",
      err: "",
    });
  });

  it.each([
    ["timeout", new DOMException("private-marker", "TimeoutError")],
    ["network error", new Error("private-marker\nAuthorization: Bearer private-marker")],
    [
      "HTTP 307",
      new Response("private-marker", {
        status: 307,
        headers: { Location: "http://user:private-marker@127.0.0.1" },
      }),
    ],
    ["HTTP 503", new Response("private-marker\ntry again", { status: 503 })],
    ["invalid JSON", new Response("private-marker")],
    [
      "invalid response",
      Response.json({
        ...reply,
        model: "private-marker",
        answers: { wrong: reply.answers.skyBlue },
      }),
    ],
  ] as const)("refuses %s with a safe reason and a next step", async (reason, failure) => {
    const { tree, run, fetcher } = diagnostic();
    writePolicy(tree, local);
    if (failure instanceof Response) fetcher.mockResolvedValueOnce(failure);
    else fetcher.mockRejectedValueOnce(failure);
    expect(await run()).toEqual({
      code: 1,
      out: "",
      err: `decision model: local alias: ${reason}\nfix: check the provider service and configured model, then retry aletha decide doctor\n`,
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

it("only doctor probes: registration, help, policy and gate remain offline", async () => {
  const { tree, env } = repository();
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(`${req.method ?? ""} ${req.url ?? ""}`);
    req.resume();
    res.end(JSON.stringify(reply));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing port");
    writePolicy(tree, { ...local, baseUrl: `http://127.0.0.1:${String(address.port)}` });
    const bin = join(import.meta.dirname, "../bin.ts");
    async function node(...args: string[]) {
      const child = spawn(process.execPath, args, { cwd: tree, env });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8").on("data", (text: string) => {
        out += text;
      });
      child.stderr.setEncoding("utf8").on("data", (text: string) => {
        err += text;
      });
      await once(child, "close");
      return { code: child.exitCode, out, err };
    }
    const entry = pathToFileURL(join(import.meta.dirname, "../index.ts")).href;
    expect(
      await node(
        "--input-type=module",
        "-e",
        `import { createProgram } from ${JSON.stringify(entry)}; createProgram();`,
      ),
    ).toEqual({ code: 0, out: "", err: "" });
    for (const args of [["decide"], ["decide", "doctor"]]) {
      const help = await node(bin, ...args, "--help");
      expect(help.code).toBe(0);
      expect(help.out).toContain("doctor");
    }
    expect(await node(bin, "policy", "check")).toEqual({
      code: 0,
      out: "policy ok: .aletha/policy.json\n",
      err: "",
    });
    expect(await node(bin, "gate", "codeowners")).toEqual({
      code: 0,
      out: renderCodeowners(policy),
      err: "",
    });
    const endpoint = await node(bin, "decide", "doctor", "--endpoint", "http://127.0.0.1");
    expect(endpoint.code).toBe(1);
    expect(endpoint.err).toContain("unknown option");
    const prompt = await node(bin, "decide", "doctor", "extra");
    expect(prompt.code).toBe(1);
    expect(prompt.err).toContain("too many arguments");
    expect(calls).toEqual([]);
    expect(await node(bin, "decide", "doctor")).toEqual({
      code: 0,
      out: "decision model: local alias: answered\ndecision: skyBlue = yes (model: answering-model)\n",
      err: "",
    });
    expect(calls).toEqual(["POST /v1/systemone"]);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
});
