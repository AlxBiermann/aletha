import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { main } from "./agent-session.mjs";
import { classify, observe, probeEgress } from "./doctor.mjs";
import { egressProxy } from "./egress-proxy.mjs";

// Not token-shaped beyond the prefix on purpose: gate:secrets scans this file too.
const OWNER_TOKEN = "gho_owner-stand-in";
const APP_TOKEN = "ghs_app-stand-in";

const NONE = {
  ghLogin: null,
  hostsFile: null,
  keychain: null,
  gitHelper: null,
  gitHeaders: null,
  netrc: null,
  sshAgent: null,
  sshKeys: null,
  docker: null,
};

/** The observations of a session; `over` replaces fields, `owner` owner findings. */
function observed(over = {}, owner = {}) {
  return {
    claimed: "",
    container: null,
    wrapperGh: false,
    app: { kind: "none" },
    commonDirInside: true,
    tokenVars: [],
    egress: "restricted",
    ...over,
    owner: { ...NONE, ...owner },
  };
}

const ISOLATED = {
  claimed: "isolated",
  container: "/.dockerenv",
  wrapperGh: true,
  app: { kind: "file", path: "/run/aletha/token.json", readable: true },
};
const CONVENTION = {
  claimed: "convention",
  wrapperGh: true,
  app: { kind: "key", path: "/home/o/.config/aletha/agent-app.pem", readable: true },
};

function lastLine(verdict) {
  return verdict.lines.at(-1);
}

describe("doctor classify", () => {
  it("doctor: a container with the token file and no findings is isolated, nothing reachable", () => {
    const verdict = classify(observed(ISOLATED));
    expect(verdict.code).toBe(0);
    expect(lastLine(verdict)).toBe("doctor: tier isolated; owner-capable credential reachable: no");
    expect(verdict.lines).toContain(
      "doctor: App token source: the launcher's token file /run/aletha/token.json (readable); no key",
    );
  });

  it("doctor: the launcher environment with a keychain item is convention, reachable", () => {
    const verdict = classify(observed(CONVENTION, { keychain: "the item exists" }));
    expect(verdict.code).toBe(0);
    expect(lastLine(verdict)).toBe(
      "doctor: tier convention; owner-capable credential reachable: yes",
    );
    expect(verdict.lines).toContain(
      "owner credential: macOS keychain item gh:github.com: yes (the item exists)",
    );
  });

  it("doctor: an owner token in GH_TOKEN is reachable and breaks the convention claim", () => {
    const tokenVars = [{ name: "GH_TOKEN", installation: false }];
    const verdict = classify(observed({ ...CONVENTION, tokenVars }));
    expect(verdict.reachable).toBe(true);
    expect(verdict.code).toBe(1);
    expect(verdict.lines).toContain(
      "owner credential: token variables other than an installation token: yes (GH_TOKEN)",
    );
    expect(verdict.lines.at(-2)).toBe(
      "doctor: claimed tier convention does not hold: a token variable holds something other than an installation token",
    );
  });

  it("doctor: an installation token alone reaches nothing of the owner's", () => {
    const tokenVars = [{ name: "GH_TOKEN", installation: true }];
    const verdict = classify(observed({ tokenVars }));
    expect(verdict.code).toBe(0);
    expect(lastLine(verdict)).toBe("doctor: tier none; owner-capable credential reachable: no");
  });

  it("doctor: nothing set is tier none and exits 0, whatever is reachable", () => {
    const verdict = classify(observed({}, { ghLogin: "owner, keyring" }));
    expect(verdict.code).toBe(0);
    expect(verdict.lines[0]).toBe('doctor: claimed tier: none (ALETHA_AGENT_SESSION="")');
    expect(lastLine(verdict)).toBe("doctor: tier none; owner-capable credential reachable: yes");
  });

  it.each([
    [
      "a readable App key",
      { app: { kind: "key", path: "/k.pem", readable: true } },
      {},
      "the App key is readable",
    ],
    ["no container", { container: null }, {}, "this is not a container"],
    [
      "the git common dir outside",
      { commonDirInside: false },
      {},
      "the git common dir lies outside the checkout",
    ],
    ["an ssh agent", {}, { sshAgent: "/tmp/agent.sock" }, "reachable: ssh agent socket"],
    [
      "an unreadable token file",
      { app: { kind: "file", path: "/run/aletha/token.json", readable: false } },
      {},
      "the launcher's token file is not readable",
    ],
    [
      "a Docker socket",
      {},
      { docker: "/var/run/docker.sock" },
      "reachable: Docker daemon socket (it can mount the host's files)",
    ],
    [
      "the real gh's login",
      {},
      { ghLogin: "owner, keyring" },
      "reachable: stored gh login in the default config dir",
    ],
  ])("doctor: claimed isolated with %s exits 1 naming it", (_, over, owner, gap) => {
    const verdict = classify(observed({ ...ISOLATED, ...over }, owner));
    expect(verdict.code).toBe(1);
    expect(verdict.tier).not.toBe("isolated");
    expect(verdict.lines.at(-2)).toMatch(/^doctor: claimed tier isolated does not hold: /);
    expect(verdict.lines.at(-2)).toContain(gap);
  });

  it("doctor: an unknown claim counts as none", () => {
    const verdict = classify(observed({ claimed: "trusted" }));
    expect(verdict.claimed).toBe("none");
    expect(verdict.code).toBe(0);
  });
});

describe("doctor observe", () => {
  let home;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "aletha-doctor-"));
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it("doctor: finds a gh hosts file and ssh keys by path and name, never their content", () => {
    mkdirSync(join(home, ".config", "gh"), { recursive: true });
    writeFileSync(join(home, ".config", "gh", "hosts.yml"), "github.com:\n  oauth_token: x\n");
    mkdirSync(join(home, ".ssh"));
    for (const name of ["id_test", "deploy_key", "id_test.pub", "known_hosts", "config"]) {
      writeFileSync(join(home, ".ssh", name), "stand-in\n");
      chmodSync(join(home, ".ssh", name), 0o600);
    }
    const repo = join(home, "clone");
    const gitEnv = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
    initScratchGit({ cwd: home, env: gitEnv, target: repo, quiet: true });
    const realGh = join(home, "gh");
    writeFileSync(
      realGh,
      "#!/bin/sh\necho 'You are not logged into any GitHub hosts.' >&2\nexit 1\n",
    );
    chmodSync(realGh, 0o755);
    const env = {
      ...gitEnv,
      ALETHA_REAL_GH: realGh,
      ALETHA_APP_CONFIG: "/nonexistent/agent-app.json",
      GH_TOKEN: APP_TOKEN,
      GITHUB_TOKEN: OWNER_TOKEN,
    };
    const seen = observe({ env, root: repo, platform: "linux" });
    expect(seen.owner.hostsFile).toBe(join(home, ".config", "gh", "hosts.yml"));
    expect(seen.owner.sshKeys).toBe("deploy_key, id_test");
    expect(seen.owner.keychain).toBeNull();
    expect(seen.owner.ghLogin).toBeNull();
    expect(seen.owner.gitHelper).toBeNull();
    expect(seen.commonDirInside).toBe(true);
    expect(seen.app).toEqual({ kind: "none" });
    expect(seen.wrapperGh).toBe(false);
    expect(seen.tokenVars).toEqual([
      { name: "GH_TOKEN", installation: true },
      { name: "GITHUB_TOKEN", installation: false },
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/oauth_token|stand-in/);
  });

  it("doctor: main prints the verdict and exits 1 on a claim that does not hold", async () => {
    const chunks = [];
    const stdout = { write: (text) => chunks.push(text) };
    const io = {
      env: {},
      stdout,
      stderr: stdout,
      observe: () => observed({ claimed: "isolated" }),
      probeEgress: async () => "open",
    };
    expect(await main(["doctor"], io)).toBe(1);
    const lines = chunks.join("").trim().split("\n");
    expect(lines.at(-2)).toMatch(/^doctor: claimed tier isolated does not hold: /);
    expect(lines.at(-1)).toBe("doctor: tier none; owner-capable credential reachable: no");
    expect(lines).toContain("doctor: egress: open (this session reaches hosts of its own choice)");
    expect(await main(["doctor", "--now"], { ...io, stderr: { write: () => {} } })).toBe(2);
  });
});

describe("doctor egress", () => {
  const servers = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  /** `server` listening on a free loopback port, as `{ host, port }`. */
  async function listening(server) {
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return { host: "127.0.0.1", port: server.address().port };
  }

  /** A loopback port nothing listens on. */
  async function closed() {
    const server = createServer();
    const target = await listening(server);
    server.close();
    await once(server, "close");
    return target;
  }

  const proxied = ({ host, port }) => ({ HTTPS_PROXY: `http://${host}:${port}` });
  const proxy = (allowed) =>
    egressProxy({
      allowed,
      log: () => {},
      dial: () => connect({ host: "127.0.0.1", port: servers[0].address().port }),
    });

  it("egress: restricted when no direct connection works and the session's proxy refuses", async () => {
    const env = proxied(await listening(proxy(["github.com"])));
    expect(await probeEgress({ env, direct: await closed() })).toBe("restricted");
  });

  it("egress: open when a direct connection works, or the proxy tunnels to a host on no list", async () => {
    const direct = await listening(createServer());
    const refusing = proxied(await listening(proxy(["github.com"])));
    expect(await probeEgress({ env: refusing, direct })).toBe("open");
    const tunnelling = proxied(await listening(proxy(["example.com"])));
    expect(await probeEgress({ env: tunnelling, direct: await closed() })).toBe("open");
  });

  it("egress: unknown when offline without a proxy, or with one that does not answer", async () => {
    const direct = await closed();
    expect(await probeEgress({ env: {}, direct })).toBe("unknown");
    expect(await probeEgress({ env: proxied(await closed()), direct })).toBe("unknown");
  });

  it.each(["restricted", "open", "unknown"])(
    "egress: %s is one line of the report and changes no tier",
    (egress) => {
      const verdict = classify(observed({ ...ISOLATED, egress }));
      expect(verdict).toMatchObject({ tier: "isolated", code: 0 });
      const lines = verdict.lines.filter((line) => line.startsWith("doctor: egress: "));
      expect(lines).toEqual([expect.stringMatching(`^doctor: egress: ${egress} \\(`)]);
    },
  );
});
