import { spawnSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import {
  CONFIG_ENV,
  appJwt,
  main,
  mintToken,
  parseAppConfig,
  readPrivateKey,
  tokenSource,
} from "./app-token.mjs";

const CLI = fileURLToPath(new URL("./app-token.mjs", import.meta.url));
const REPO = loadPolicy(ROOT).board.repo;
const REPO_NAME = REPO.slice(REPO.indexOf("/") + 1);
const ACCOUNT = { login: REPO.slice(0, REPO.indexOf("/")) };
const NOW = 1_800_000_000;
const HOUR_MS = 60 * 60 * 1000;
// Not token-shaped on purpose: gate:secrets scans this file too.
const TOKEN = "test-installation-token-1";

// Keys are generated at run time and written only to a temp directory outside the repo.
const scratch = mkdtempSync(join(tmpdir(), "trellis-app-token-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function keyPair(type) {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type, format: "pem" },
  });
}

function writeKey(name, pem, mode = 0o600) {
  const file = join(scratch, name);
  writeFileSync(file, pem, { mode });
  chmodSync(file, mode);
  return file;
}

const pkcs1 = keyPair("pkcs1");
const pkcs8 = keyPair("pkcs8");
const pkcs1File = writeKey("pkcs1.pem", pkcs1.privateKey);
const pkcs8File = writeKey("pkcs8.pem", pkcs8.privateKey);

function decode(part) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

/** A stubbed GitHub API: records requests, answers by `METHOD path`. */
function stubApi(overrides = {}) {
  const requests = [];
  const responses = {
    [`GET /repos/${REPO}/installation`]: {
      status: 200,
      json: { id: 7, account: ACCOUNT, repository_selection: "selected" },
    },
    "GET /app/installations/183612285": {
      status: 200,
      json: { id: 183612285, account: ACCOUNT, repository_selection: "selected" },
    },
    "GET /app": { status: 200, json: { slug: "trellis-test-app" } },
    "POST /app/installations/7/access_tokens": {
      status: 201,
      json: { token: TOKEN, expires_at: new Date(NOW * 1000 + HOUR_MS).toISOString() },
    },
    "POST /app/installations/183612285/access_tokens": {
      status: 201,
      json: { token: TOKEN, expires_at: new Date(NOW * 1000 + HOUR_MS).toISOString() },
    },
    ...overrides,
  };
  const http = async (request) => {
    requests.push(request);
    const path = request.url.replace("https://api.github.com", "");
    return (
      responses[`${request.method} ${path}`] ?? { status: 404, json: { message: "Not Found" } }
    );
  };
  return { http, requests };
}

const config = { appId: 5830059, privateKeyFile: pkcs1File };

describe("appJwt", () => {
  it.each([
    ["PKCS#1", pkcs1File, pkcs1.publicKey],
    ["PKCS#8", pkcs8File, pkcs8.publicKey],
  ])("signs an RS256 JWT with a %s key that the public key verifies", (_, file, publicKey) => {
    const jwt = appJwt({ appId: 5830059, key: readPrivateKey(file), now: NOW });
    const [header, claims, signature] = jwt.split(".");
    expect(jwt).not.toContain("=");
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decode(claims)).toEqual({ iat: NOW - 60, exp: NOW + 540, iss: 5830059 });
    expect(decode(claims).exp - decode(claims).iat).toBeLessThanOrEqual(600);
    const valid = verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    );
    expect(valid).toBe(true);
  });

  it("refuses a time that is not whole seconds", () => {
    expect(() => appJwt({ appId: 1, key: readPrivateKey(pkcs1File), now: 1.5 })).toThrow(
      "whole seconds",
    );
  });
});

describe("parseAppConfig", () => {
  it("accepts appId, an absolute privateKeyFile and an optional installationId", () => {
    const text = JSON.stringify({ ...config, installationId: 183612285 });
    expect(parseAppConfig(text)).toEqual({ ...config, installationId: 183612285 });
    expect(parseAppConfig(JSON.stringify(config))).toEqual(config);
  });

  it("accepts a tokenFile instead of a key: an isolated session's config", () => {
    const value = { appId: 7, tokenFile: "/run/trellis/token.json" };
    expect(parseAppConfig(JSON.stringify(value))).toEqual(value);
  });

  it.each([
    ["both", { ...config, tokenFile: "/run/trellis/token.json" }],
    ["neither", { appId: 1 }],
  ])("rejects %s of privateKeyFile and tokenFile", (_, value) => {
    expect(() => parseAppConfig(JSON.stringify(value))).toThrow(
      'App config: "privateKeyFile" or "tokenFile" is required, exactly one of them',
    );
  });

  it.each([
    ["a missing appId", { privateKeyFile: "/k.pem" }, '"appId"'],
    ["a non-integer appId", { appId: 1.5, privateKeyFile: "/k.pem" }, '"appId"'],
    ["a string appId", { appId: "5830059", privateKeyFile: "/k.pem" }, '"appId"'],
    ["a relative privateKeyFile", { appId: 1, privateKeyFile: "k.pem" }, '"privateKeyFile"'],
    ["a ~ privateKeyFile", { appId: 1, privateKeyFile: "~/k.pem" }, '"privateKeyFile"'],
    ["a relative tokenFile", { appId: 1, tokenFile: "token.json" }, '"tokenFile"'],
    ["a zero installationId", { ...config, installationId: 0 }, '"installationId"'],
    ["an unknown key", { ...config, token: "x" }, '"token"'],
    ["an array", [], '"(root)"'],
  ])("rejects %s naming the key", (_, value, key) => {
    expect(() => parseAppConfig(JSON.stringify(value))).toThrow(key);
  });

  it("rejects text that is not JSON without quoting it", () => {
    expect(() => parseAppConfig("{ secret-ish")).toThrow(/^App config: "\(root\)" must be valid/);
  });
});

describe("readPrivateKey", () => {
  it("refuses a key file inside the repository before reading it", () => {
    expect(() => readPrivateKey(join(ROOT, "k.pem"))).toThrow(
      "privateKeyFile is inside the repository (k.pem)",
    );
    expect(() => readPrivateKey(join(ROOT, "tools", "..", "x", "k.pem"))).toThrow(
      "inside the repository",
    );
  });

  // The repo root spelled in another case; it exists only on a case-insensitive volume (macOS).
  const otherCase = ROOT.replace(/[a-z]/gi, (c) =>
    c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase(),
  );
  it.skipIf(!existsSync(otherCase))("refuses a key file inside the repo in another case", () => {
    expect(() => readPrivateKey(join(otherCase, "k.pem"))).toThrow(
      "privateKeyFile is inside the repository (k.pem)",
    );
  });

  it("refuses a key file that group or others can read", () => {
    const file = writeKey("open.pem", pkcs8.privateKey, 0o644);
    expect(() => readPrivateKey(file)).toThrow("readable by group or others (mode 0644)");
  });

  it("refuses a directory and a missing file", () => {
    const dir = join(scratch, "dir.pem");
    mkdirSync(dir, { mode: 0o700 });
    expect(() => readPrivateKey(dir)).toThrow("is not a regular file");
    expect(() => readPrivateKey(join(scratch, "missing.pem"))).toThrow("cannot stat (ENOENT)");
  });

  it("refuses a file that is not a PEM key without quoting it", () => {
    const file = writeKey("public.pem", pkcs1.publicKey);
    expect(() => readPrivateKey(file)).toThrow(/^privateKeyFile is not an unencrypted PEM/);
  });

  it("refuses a private key that is not RSA", () => {
    const { privateKey } = generateKeyPairSync("ec", {
      namedCurve: "P-256",
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const file = writeKey("ec.pem", privateKey);
    expect(() => readPrivateKey(file)).toThrow("privateKeyFile is not an RSA key");
  });
});

describe("mintToken", () => {
  const key = readPrivateKey(pkcs1File);

  it("finds the installation, then posts for a token narrowed to the repository", async () => {
    const { http, requests } = stubApi();
    const minted = await mintToken({ config, key, repo: REPO, now: NOW, http });
    expect(minted).toEqual({
      token: TOKEN,
      expiresAt: NOW * 1000 + HOUR_MS,
      slug: "trellis-test-app",
      installationId: 7,
      repo: REPO,
    });
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET https://api.github.com/repos/${REPO}/installation`,
      "GET https://api.github.com/app",
      "POST https://api.github.com/app/installations/7/access_tokens",
    ]);
    expect(JSON.parse(requests[2].body)).toEqual({ repositories: [REPO_NAME] });
    expect(REPO_NAME).toBe("trellis");
    const jwt = requests[0].headers.Authorization.replace(/^Bearer /, "");
    expect(decode(jwt.split(".")[1]).iss).toBe(5830059);
  });

  it("uses a configured installation id instead of looking it up", async () => {
    const { http, requests } = stubApi();
    const withId = { ...config, installationId: 183612285 };
    const minted = await mintToken({ config: withId, key, repo: REPO, now: NOW, http });
    expect(minted.installationId).toBe(183612285);
    expect(requests[0].url).toBe("https://api.github.com/app/installations/183612285");
  });

  it('refuses an installation with repository_selection "all" before minting', async () => {
    const { http, requests } = stubApi({
      [`GET /repos/${REPO}/installation`]: {
        status: 200,
        json: { id: 7, account: ACCOUNT, repository_selection: "all" },
      },
    });
    await expect(mintToken({ config, key, repo: REPO, now: NOW, http })).rejects.toThrow(
      'repository_selection "all", not "selected"',
    );
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  it("names endpoint and status of a 401, and neither the JWT nor the key", async () => {
    const { http, requests } = stubApi({
      [`GET /repos/${REPO}/installation`]: { status: 401, json: { message: "Bad credentials" } },
    });
    const error = await mintToken({ config, key, repo: REPO, now: NOW, http }).catch((e) => e);
    expect(error.message).toBe(`GET /repos/${REPO}/installation: HTTP 401 (Bad credentials)`);
    const jwt = requests[0].headers.Authorization.replace(/^Bearer /, "");
    expect(error.message).not.toContain(jwt);
    for (const line of pkcs1.privateKey.split("\n").filter((l) => l.length > 20)) {
      expect(error.message).not.toContain(line);
    }
  });

  it("drops a GitHub message that quotes the JWT", async () => {
    let jwt = "";
    const http = async (request) => {
      jwt = request.headers.Authorization.replace(/^Bearer /, "");
      return { status: 401, json: { message: `bad token ${jwt}` } };
    };
    const error = await mintToken({ config, key, repo: REPO, now: NOW, http }).catch((e) => e);
    expect(error.message).toBe(`GET /repos/${REPO}/installation: HTTP 401`);
  });

  it("refuses an access-token response without a token, without quoting the body", async () => {
    const { http } = stubApi({
      "POST /app/installations/7/access_tokens": { status: 201, json: { expires_at: "x" } },
    });
    await expect(mintToken({ config, key, repo: REPO, now: NOW, http })).rejects.toThrow(
      "POST /app/installations/7/access_tokens: response without a token",
    );
  });

  it("refuses a configured installation that answers with another id", async () => {
    const { http } = stubApi({
      "GET /app/installations/183612285": {
        status: 200,
        json: { id: 9, account: ACCOUNT, repository_selection: "selected" },
      },
    });
    const withId = { ...config, installationId: 183612285 };
    await expect(mintToken({ config: withId, key, repo: REPO, now: NOW, http })).rejects.toThrow(
      "GET /app/installations/183612285: installation 9, config says 183612285",
    );
  });

  it("refuses an installation of another account than the repository owner", async () => {
    const { http, requests } = stubApi({
      "GET /app/installations/183612285": {
        status: 200,
        json: {
          id: 183612285,
          account: { login: "someone-else" },
          repository_selection: "selected",
        },
      },
    });
    const withId = { ...config, installationId: 183612285 };
    await expect(mintToken({ config: withId, key, repo: REPO, now: NOW, http })).rejects.toThrow(
      `installation 183612285 belongs to "someone-else", not to "${ACCOUNT.login}"`,
    );
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  it("refuses GET /app without a slug", async () => {
    const { http } = stubApi({ "GET /app": { status: 200, json: { name: "x" } } });
    await expect(mintToken({ config, key, repo: REPO, now: NOW, http })).rejects.toThrow(
      "GET /app: response without a slug",
    );
  });

  it("names the endpoint and the cause code when the request itself fails", async () => {
    const http = async () => {
      throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    };
    await expect(mintToken({ config, key, repo: REPO, now: NOW, http })).rejects.toThrow(
      `GET /repos/${REPO}/installation: request failed (ECONNRESET)`,
    );
  });
});

describe("tokenSource", () => {
  it("reuses the token until 10 minutes before expires_at, then mints again", async () => {
    let clock = NOW * 1000;
    const mints = [];
    const source = tokenSource({
      clock: () => clock,
      mint: async (now) => {
        mints.push(now);
        return { token: `t${mints.length}`, expiresAt: now * 1000 + HOUR_MS };
      },
    });
    expect((await source()).token).toBe("t1");
    clock = NOW * 1000 + 50 * 60 * 1000 - 1000; // 10 min + 1 s left
    expect((await source()).token).toBe("t1");
    clock = NOW * 1000 + 50 * 60 * 1000 + 1000; // 9 min 59 s left
    expect((await source()).token).toBe("t2");
    expect(mints).toEqual([NOW, NOW + 50 * 60 + 1]);
  });

  it("shares one mint between concurrent calls", async () => {
    let count = 0;
    const source = tokenSource({
      clock: () => NOW * 1000,
      mint: async () => ({ token: `t${++count}`, expiresAt: NOW * 1000 + HOUR_MS }),
    });
    const [a, b] = await Promise.all([source(), source()]);
    expect([a.token, b.token, count]).toEqual(["t1", "t1", 1]);
  });
});

/** Runs the CLI in-process with a stubbed API and a config in the scratch directory. */
async function cli(argv, { stdin = "", isTTY = false, configFile } = {}) {
  const { http } = stubApi();
  const file = configFile ?? join(scratch, "agent-app.json");
  if (configFile === undefined) writeFileSync(file, JSON.stringify(config));
  const out = { text: "", isTTY, write: (s) => (out.text += s) };
  const err = { text: "", write: (s) => (err.text += s) };
  const env = { PATH: process.env.PATH, [CONFIG_ENV]: file, GITHUB_TOKEN: "other" };
  const code = await main(argv, { env, http, stdin: () => stdin, stdout: out, stderr: err });
  return { code, stdout: out.text, stderr: err.text };
}

describe("CLI", () => {
  it("check prints the identity and never the token", async () => {
    const result = await cli(["check"]);
    expect(result).toEqual({
      code: 0,
      stdout:
        `app token ok: trellis-test-app[bot], installation 7, repository ${REPO} (selected), ` +
        `expires ${new Date(NOW * 1000 + HOUR_MS).toISOString()}\n`,
      stderr: "",
    });
  });

  it("exec gives the token only to the child, as GH_TOKEN, and passes its exit code", async () => {
    const script =
      `process.exit(process.env.GH_TOKEN === ${JSON.stringify(TOKEN)} && ` +
      "process.env.GITHUB_TOKEN === undefined ? 7 : 3)";
    const result = await cli(["exec", "--", process.execPath, "-e", script]);
    expect(result).toEqual({ code: 7, stdout: "", stderr: "" });
  });

  it("git-credential answers get for https://github.com in the documented form", async () => {
    const stdin = "protocol=https\nhost=github.com\n\n";
    const result = await cli(["git-credential", "get"], { stdin });
    expect(result.stdout).toBe(`username=x-access-token\npassword=${TOKEN}\n`);
  });

  it.each([
    ["another host", "get", "protocol=https\nhost=example.com\n"],
    ["plain http", "get", "protocol=http\nhost=github.com\n"],
    ["store", "store", "protocol=https\nhost=github.com\npassword=x\n"],
    ["erase", "erase", "protocol=https\nhost=github.com\n"],
  ])("git-credential prints nothing for %s", async (_, op, stdin) => {
    expect(await cli(["git-credential", op], { stdin })).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
  });

  it("git-credential refuses to answer a terminal", async () => {
    const stdin = "protocol=https\nhost=github.com\n";
    const result = await cli(["git-credential", "get"], { stdin, isTTY: true });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("never a terminal");
  });

  it("fails without a config and falls back to nothing", async () => {
    const configFile = join(scratch, "absent.json");
    const result = await cli(["exec", "--", "true"], { configFile });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`no App config at ${configFile}`);
  });

  it.each([[[]], [["nope"]], [["exec", "true"]], [["check", "x"]]])(
    "rejects usage %j with exit 2",
    async (argv) => {
      const result = await cli(argv);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("usage: node tools/identity/app-token.mjs");
    },
  );

  it("runs as a script: a missing config exits 1 and prints only the reason", () => {
    const result = spawnSync(process.execPath, [CLI, "check"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, [CONFIG_ENV]: "/nonexistent/agent-app.json" },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("no App config at /nonexistent/agent-app.json");
  });
});
