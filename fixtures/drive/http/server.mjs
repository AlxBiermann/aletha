// The scratch API of the drive-http feature: a login that sets a cookie and answers a token, a
// route that needs both, and two redirects. Prints `listening on <address>`.
import { createServer } from "node:http";

const TOKEN = "scratch-token-value";
const COOKIE = "sid=scratch-cookie-value";

const ROUTES = {
  "POST /login": (_, response) => {
    response.setHeader("set-cookie", `${COOKIE}; Path=/; HttpOnly`);
    return [200, { token: TOKEN, user: { id: 7 } }];
  },
  "GET /users/7": ({ headers }) => {
    const known = headers.authorization === `Bearer ${TOKEN}` && headers.cookie === COOKIE;
    return known ? [200, { id: 7, name: "Ada", tags: ["admin"] }] : [401, { error: "sign in" }];
  },
  "GET /old": (_, response) => {
    response.setHeader("location", "/new");
    return [302, {}];
  },
  "GET /new": () => [200, { moved: true }],
  "GET /away": (_, response) => {
    response.setHeader("location", "http://example.com/");
    return [302, {}];
  },
};

const server = createServer((request, response) => {
  const route = ROUTES[`${request.method} ${request.url}`];
  const [status, body] = route?.(request, response) ?? [404, { error: "no such route" }];
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
});
server.listen(0, "127.0.0.1", () => {
  console.log(`listening on http://127.0.0.1:${server.address().port}`);
});
