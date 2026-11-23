import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main } from "./agent-session.mjs";
import { classify, observe } from "./doctor.mjs";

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
    ...over,
    owner: { ...NONE, ...owner },
  };
}

const ISOLATED = {
  claimed: "isolated",
  container: "/.dockerenv",
  wrapperGh: true,
  app: { kind: "file", path: "/run/trellis/token.json", readable: true },
};
const CONVENTION = {
  claimed: "convention",
  wrapperGh: true,
  app: { kind: "key", path: "/home/o/.config/trellis/agent-app.pem", readable: true },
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
      "doctor: App token source: the launcher's token file /run/trellis/token.json (readable); no key",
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
    expect(verdict.lines[0]).toBe('doctor: claimed tier: none (TRELLIS_AGENT_SESSION="")');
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
      { app: { kind: "file", path: "/run/trellis/token.json", readable: false } },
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
    home = mkdtempSync(join(tmpdir(), "trellis-doctor-"));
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
    expect(spawnSync("git", ["init", "-q", repo], { env: gitEnv }).status).toBe(0);
    const realGh = join(home, "gh");
    writeFileSync(
      realGh,
      "#!/bin/sh\necho 'You are not logged into any GitHub hosts.' >&2\nexit 1\n",
    );
    chmodSync(realGh, 0o755);
    const env = {
      ...gitEnv,
      TRELLIS_REAL_GH: realGh,
      TRELLIS_APP_CONFIG: "/nonexistent/agent-app.json",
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
    };
    expect(await main(["doctor"], io)).toBe(1);
    const lines = chunks.join("").trim().split("\n");
    expect(lines.at(-2)).toMatch(/^doctor: claimed tier isolated does not hold: /);
    expect(lines.at(-1)).toBe("doctor: tier none; owner-capable credential reachable: no");
    expect(await main(["doctor", "--now"], { ...io, stderr: { write: () => {} } })).toBe(2);
  });
});
