// The proxy of an isolated session (#354) as it runs: clients on loopback, and a stand-in for the
// host behind port 443, so nothing leaves the machine.
import { once } from "node:events";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { PROVIDER_HOSTS, allowedTarget, egressHosts, egressProxy } from "./egress-proxy.mjs";

const HOSTS = egressHosts([]);
const open = [];
afterEach(() => {
  for (const handle of open.splice(0)) (handle.destroy ?? handle.close).call(handle);
});

async function listen(server) {
  open.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

/** A proxy for `allowed` whose connections go to an echo server; what it dialled and logged. */
async function proxyFor(allowed = HOSTS) {
  const echo = createServer((socket) => socket.on("error", () => {}).pipe(socket));
  const upstream = await listen(echo);
  const dialled = [];
  const lines = [];
  const dial = (target) => {
    dialled.push(target);
    return connect({ host: "127.0.0.1", port: upstream });
  };
  const port = await listen(egressProxy({ allowed, log: (line) => lines.push(line), dial }));
  return { port, dialled, lines };
}

/** Sends `CONNECT target` and resolves to the answer's first line and the client's socket. */
async function connectTo(port, target) {
  const socket = connect({ host: "127.0.0.1", port });
  open.push(socket);
  socket.write(`CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\n`);
  const [answer] = await once(socket, "data");
  return { status: answer.toString().split("\r\n")[0], socket };
}

describe("egress proxy", () => {
  it.each(["github.com:443", "API.GitHub.com:443", "raw.githubusercontent.com:443"])(
    "tunnels to %s, both ways",
    async (target) => {
      const { port, dialled } = await proxyFor();
      const { status, socket } = await connectTo(port, target);
      expect(status).toBe("HTTP/1.1 200 Connection Established");
      expect(dialled).toEqual([{ host: target.split(":")[0].toLowerCase(), port: 443 }]);
      socket.write("ping");
      const [echoed] = await once(socket, "data");
      expect(echoed.toString()).toBe("ping");
    },
  );

  it.each([
    ["another host", "example.com:443"],
    ["a look-alike that starts with an allowed name", "github.com.example.test:443"],
    ["a look-alike that ends with one", "xgithub.com:443"],
    ["a look-alike of the wildcard", "xgithubusercontent.com:443"],
    ["the wildcard's own domain", "githubusercontent.com:443"],
    ["the host's services", "host.docker.internal:443"],
    ["an IPv4 address", "140.82.121.4:443"],
    ["an IPv6 address", "[2606:50c0:8000::153]:443"],
    ["another port", "github.com:22"],
    ["a port that only starts with 443", "github.com:4430"],
    ["a user name before the host", "github.com@example.com:443"],
    ["no port", "github.com"],
  ])("refuses %s", async (_, target) => {
    const { port, dialled, lines } = await proxyFor();
    const { status } = await connectTo(port, target);
    expect(status).toBe("HTTP/1.1 403 Forbidden");
    expect(dialled).toEqual([]);
    expect(lines).toEqual([`refused CONNECT ${target}`]);
  });

  it("refuses a plain HTTP request, to an allowed host too", async () => {
    const { port, dialled, lines } = await proxyFor();
    const path = "http://github.com/";
    const sent = request({ host: "127.0.0.1", port, path, headers: { host: "github.com" } }).end();
    const [response] = await once(sent, "response");
    response.resume();
    expect(response.statusCode).toBe(403);
    expect(dialled).toEqual([]);
    expect(lines).toEqual(["refused GET http://github.com/"]);
  });

  it("answers 502 when the allowed host does not", async () => {
    const lines = [];
    const gone = createServer();
    const dead = await listen(gone);
    gone.close();
    await once(gone, "close");
    const dial = () => connect({ host: "127.0.0.1", port: dead });
    const port = await listen(
      egressProxy({ allowed: HOSTS, log: (line) => lines.push(line), dial }),
    );
    expect((await connectTo(port, "github.com:443")).status).toBe("HTTP/1.1 502 Bad Gateway");
    expect(lines).toEqual(["no connection to github.com: ECONNREFUSED"]);
  });

  it("allows GitHub, the npm registry and the provider hosts of the given keys only", () => {
    const base = ["github.com", "api.github.com", "*.githubusercontent.com", "registry.npmjs.org"];
    expect(egressHosts([])).toEqual(base);
    expect(egressHosts(["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"])).toEqual([
      ...base,
      "api.anthropic.com",
    ]);
    for (const [name, host] of Object.entries(PROVIDER_HOSTS)) {
      expect(allowedTarget(`${host}:443`, egressHosts([name]))).toBe(host);
      expect(allowedTarget(`${host}:443`, HOSTS)).toBeNull();
    }
  });
});
