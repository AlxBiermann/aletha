import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appTokenSource } from "./app-token.mjs";
import {
  CONTAINER_CONFIG_FILE,
  RENEW_MARGIN_MS,
  TOKEN_FILE,
  fileTokenSource,
  parseTokenFile,
  startTokenFile,
  tokenFileText,
} from "./token-file.mjs";

// Not token-shaped on purpose: gate:secrets scans this file too.
const TOKEN = "stub-installation-value";
const HOUR = 60 * 60_000;
const NOW = Date.parse("2026-11-23T12:00:00Z");

function minted(over = {}) {
  return {
    token: TOKEN,
    expiresAt: NOW + HOUR,
    slug: "aletha-test",
    installationId: 9,
    repo: "o/r",
    appId: 7,
    ...over,
  };
}

let scratch;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "aletha-token-file-"));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function collector() {
  const chunks = [];
  return { write: (text) => chunks.push(text), text: () => chunks.join("") };
}

describe("token file", () => {
  it("token file: round-trips the minted fields and nothing else", () => {
    const text = tokenFileText({ ...minted(), jwt: "not kept" });
    expect(text).not.toContain("not kept");
    expect(parseTokenFile(text)).toEqual(minted());
  });

  it.each([
    ["not JSON", "{", '"(root)"'],
    ["an array", "[]", '"(root)"'],
    ["no token", JSON.stringify({ ...minted(), token: "" }), '"token"'],
    ["a repo without owner", JSON.stringify({ ...minted(), repo: "r" }), '"repo"'],
  ])("token file: refuses %s naming the key, never the value", (_, text, key) => {
    expect(() => parseTokenFile(text)).toThrow(key);
    try {
      parseTokenFile(text);
    } catch (error) {
      expect(error.message).not.toContain(TOKEN);
    }
  });

  it("token file: the reader re-reads the file and refuses a token inside the margin", async () => {
    const file = join(scratch, "reader.json");
    writeFileSync(file, tokenFileText(minted()));
    const token = fileTokenSource({ file, marginMs: 20 * 60_000, clock: () => NOW });
    expect((await token()).token).toBe(TOKEN);
    writeFileSync(file, tokenFileText(minted({ expiresAt: NOW + 15 * 60_000 })));
    await expect(token()).rejects.toThrow(/expires in 15 min, under the 20-minute margin/);
    rmSync(file);
    await expect(token()).rejects.toThrow(/no App token file at .*reader\.json \(ENOENT\)/);
  });

  it("token file: a tokenFile App config yields the file's token without any key", async () => {
    const file = join(scratch, "app-token.json");
    writeFileSync(file, tokenFileText(minted({ expiresAt: Date.now() + HOUR })));
    const config = join(scratch, "agent-app.json");
    writeFileSync(config, JSON.stringify({ appId: 7, tokenFile: file }));
    const token = appTokenSource({ env: { ALETHA_APP_CONFIG: config } });
    expect(await token()).toMatchObject({ token: TOKEN, slug: "aletha-test", appId: 7 });
  });

  it("token file: the launcher's directory is private, renewed, and removed on stop", async () => {
    let calls = 0;
    const tokens = async () => {
      calls++;
      return minted({ expiresAt: NOW + calls * HOUR });
    };
    const stderr = collector();
    const file = await startTokenFile({ tokens, stderr, parent: scratch, clock: () => NOW });
    const tokenPath = join(file.dir, TOKEN_FILE);
    expect(statSync(file.dir).mode & 0o777).toBe(0o700);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    expect(parseTokenFile(readFileSync(tokenPath, "utf8")).expiresAt).toBe(NOW + HOUR);
    expect(JSON.parse(readFileSync(join(file.dir, CONTAINER_CONFIG_FILE), "utf8"))).toEqual({
      appId: 7,
      tokenFile: "/run/aletha/token.json",
    });
    expect(await file.renew()).toBe(true);
    expect(parseTokenFile(readFileSync(tokenPath, "utf8")).expiresAt).toBe(NOW + 2 * HOUR);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    file.stop();
    await file.running;
    expect(existsSync(file.dir)).toBe(false);
    expect(stderr.text()).toBe("");
  });

  it("token file: renews by itself when the token reaches the 30-minute margin", async () => {
    let calls = 0;
    let second;
    const renewed = new Promise((resolve) => {
      second = resolve;
    });
    const tokens = async () => {
      calls++;
      if (calls === 2) second();
      return minted({ expiresAt: calls === 1 ? NOW + RENEW_MARGIN_MS : NOW + HOUR });
    };
    const stderr = collector();
    const file = await startTokenFile({ tokens, stderr, parent: scratch, clock: () => NOW });
    await renewed;
    const tokenPath = join(file.dir, TOKEN_FILE);
    await expect
      .poll(() => parseTokenFile(readFileSync(tokenPath, "utf8")).expiresAt)
      .toBe(NOW + HOUR);
    expect(parseTokenFile(readFileSync(tokenPath, "utf8")).expiresAt).toBe(NOW + HOUR);
    file.stop();
    await file.running;
    expect(calls).toBe(2);
    expect(stderr.text()).toBe("");
  });

  it("token file: a failed renewal keeps the last token and says so without a secret", async () => {
    let fail = false;
    const tokens = async () => {
      if (fail) throw new Error("POST /app/installations/9/access_tokens: HTTP 502");
      return minted();
    };
    const stderr = collector();
    const file = await startTokenFile({ tokens, stderr, parent: scratch, clock: () => NOW });
    fail = true;
    expect(await file.renew()).toBe(false);
    expect(parseTokenFile(readFileSync(join(file.dir, TOKEN_FILE), "utf8")).token).toBe(TOKEN);
    expect(stderr.text()).toBe(
      "agent-session: renewing the App token failed: POST /app/installations/9/access_tokens: HTTP 502\n",
    );
    file.stop();
    await file.running;
  });

  it("token file: a first mint that fails leaves no directory behind", async () => {
    const parent = mkdtempSync(join(scratch, "fail-"));
    const tokens = async () => {
      throw new Error("no App config at /x");
    };
    await expect(startTokenFile({ tokens, stderr: collector(), parent })).rejects.toThrow(
      "no App config",
    );
    expect(existsSync(parent)).toBe(true);
    expect(readdirSync(parent)).toEqual([]);
  });
});
