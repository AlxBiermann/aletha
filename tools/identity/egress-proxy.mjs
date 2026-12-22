// The way out of an isolated agent session (#354): a forwarding proxy that opens a tunnel
// (`CONNECT`) to port 443 of the hosts it is given and refuses everything else. The launcher runs it
// in a container of its own (container.mjs) on the session's internal network and on Docker's
// default bridge; the session's container is on the internal network only, so this is its one way
// out. The proxy sees the host a client asks for, never what the TLS inside the tunnel says.
// Mounted into its container as this one file: Node builtins only, no import from the repository.
// Usage: node egress-proxy.mjs <host…> | node egress-proxy.mjs --ready
// See docs/architecture/agent-sessions.md.
import { createServer } from "node:http";
import { connect } from "node:net";
import { scheduler } from "node:timers/promises";

export const EGRESS_PORT = 3128;
/** How long `--ready` waits for the proxy beside it to listen. */
const READY_MS = 10_000;
const READY_POLL_MS = 50;

/** What every session reaches: GitHub (git, the API, release and raw files) and the npm registry. */
const BASE_HOSTS = [
  "github.com",
  "api.github.com",
  "*.githubusercontent.com",
  "registry.npmjs.org",
];
/** The API host of each model provider key variable the launcher passes. */
export const PROVIDER_HOSTS = {
  ANTHROPIC_API_KEY: "api.anthropic.com",
  CLAUDE_CODE_OAUTH_TOKEN: "api.anthropic.com",
  OPENAI_API_KEY: "api.openai.com",
  GEMINI_API_KEY: "generativelanguage.googleapis.com",
  OPENROUTER_API_KEY: "openrouter.ai",
};

/** The hosts of a session that gets the key variables `keyNames`. Pure. */
export function egressHosts(keyNames) {
  return [...new Set([...BASE_HOSTS, ...keyNames.map((name) => PROVIDER_HOSTS[name])])];
}

/**
 * The host of a `CONNECT` target (`host:port`) when the session may reach it, else null: port 443
 * and a host in `allowed`, where `*.example.org` stands for every name below `example.org`. An IP
 * address is in no list, so it is refused like any other host. Pure.
 */
export function allowedTarget(target, allowed) {
  const host = /^([a-z0-9.-]+):443$/i.exec(target)?.[1].toLowerCase();
  if (host === undefined) return null;
  const matches = (entry) =>
    entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host[0] !== "." : host === entry;
  return allowed.some(matches) ? host : null;
}

/** The client's words in the proxy's log: one line, whatever it sent. */
const printable = (text) => text.replace(/[^ -~]/g, "?").slice(0, 200);

const refusal = (what) => `egress proxy: ${what} is not on this session's list of hosts\n`;

/**
 * The proxy as an `http.Server` that is not listening yet. `allowed`: the hosts (`allowedTarget`);
 * `log(line)` gets one line per refusal; `dial(options)` opens the connection to `{ host, port }`.
 */
export function egressProxy({ allowed, log, dial = connect }) {
  const server = createServer((request, response) => {
    log(`refused ${printable(`${request.method} ${request.url}`)}`);
    response.writeHead(403, { "content-type": "text/plain", connection: "close" });
    response.end(refusal("a request without a TLS tunnel (CONNECT)"));
  });
  server.on("connect", (request, client, head) => {
    client.on("error", () => client.destroy());
    const host = allowedTarget(request.url, allowed);
    if (host === null) {
      log(`refused CONNECT ${printable(request.url)}`);
      client.end(
        `HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\n${refusal(printable(request.url))}`,
      );
      return;
    }
    tunnel({ host, client, head, log, upstream: dial({ host, port: 443 }) });
  });
  return server;
}

/** Joins `client` and `upstream` once `upstream` is connected; the end of one ends the other. */
function tunnel({ host, client, head, log, upstream }) {
  let open = false;
  upstream.on("connect", () => {
    open = true;
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on("error", (error) => {
    log(`no connection to ${host}: ${error.code ?? error.message}`);
    if (open) client.destroy();
    else client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  client.on("close", () => upstream.destroy());
}

/** Resolves to whether something listens on `port` of this container within `READY_MS`. */
async function ready(port) {
  const deadline = Date.now() + READY_MS;
  while (Date.now() < deadline) {
    const { promise, resolve } = Promise.withResolvers();
    const socket = connect({ host: "127.0.0.1", port });
    socket.on("connect", () => resolve(true));
    socket.on("error", () => resolve(false));
    const listening = await promise;
    socket.destroy();
    if (listening) return true;
    await scheduler.wait(READY_POLL_MS);
  }
  return false;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--ready") {
    process.exitCode = (await ready(EGRESS_PORT)) ? 0 : 1;
  } else {
    const log = (line) => process.stdout.write(`egress proxy: ${line}\n`);
    egressProxy({ allowed: args, log }).listen(EGRESS_PORT, () => {
      log(`listening on port ${String(EGRESS_PORT)}; allowed: ${args.join(", ")}`);
    });
  }
}
