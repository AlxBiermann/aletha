// The reference API: todos over HTTP. `REFERENCE_DB` names the SQLite file, which is created and
// seeded when it does not exist; `PORT` the port on 127.0.0.1 (default: a free one).
import { createServer } from "node:http";
import { openStore } from "./store.mjs";

const NAME = "Aletha reference API";
const MAX_BODY_BYTES = 100_000;

const { REFERENCE_DB: file, PORT: port = "0" } = process.env;
if (!file) {
  console.error("REFERENCE_DB is not set; it names the SQLite file, e.g. REFERENCE_DB=todos.db");
  process.exit(1);
}
const store = openStore(file);

/** An answer other than success, thrown from a handler. */
class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The request's body as a JSON object. */
async function readBody(request) {
  const chunks = [];
  let bytes = 0;
  // A body that is too large is still read to its end: only then does the client read the answer.
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (bytes > MAX_BODY_BYTES) throw new Refusal(413, "body too large");
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof body === "object" && body !== null && !Array.isArray(body)) return body;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new Refusal(400, "body must be a JSON object");
}

function readTitle(value) {
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  throw new Refusal(422, "title must not be empty");
}

function readDone(value) {
  if (typeof value === "boolean") return value;
  throw new Refusal(422, "done must be true or false");
}

function existing(id) {
  const todo = store.get(id);
  if (todo === null) throw new Refusal(404, `no todo ${id}`);
  return todo;
}

/** The routes by path pattern, then method; each returns `{ status, body, headers }`. */
const ROUTES = [
  {
    path: /^\/api\/health$/,
    GET: () => ({ status: 200, body: { ok: true } }),
  },
  {
    path: /^\/todos$/,
    GET: () => ({ status: 200, body: store.list() }),
    POST: async (request) => {
      const { title } = await readBody(request);
      const todo = store.add({ title: readTitle(title), done: false });
      return { status: 201, body: todo, headers: { location: `/todos/${todo.id}` } };
    },
  },
  {
    path: /^\/todos\/([1-9]\d{0,8})$/,
    PATCH: async (request, id) => {
      const { title, done } = await readBody(request);
      const todo = existing(id);
      if (title !== undefined) todo.title = readTitle(title);
      if (done !== undefined) todo.done = readDone(done);
      return { status: 200, body: store.update(todo) };
    },
    DELETE: (_, id) => {
      existing(id);
      store.remove(id);
      return { status: 204 };
    },
  },
];

async function answer(request) {
  const { pathname } = new URL(request.url, "http://127.0.0.1");
  const route = ROUTES.find(({ path }) => path.test(pathname));
  if (route === undefined) throw new Refusal(404, `no route ${pathname}`);
  const handler = Object.hasOwn(route, request.method) ? route[request.method] : undefined;
  if (handler === undefined) throw new Refusal(405, `${request.method} is not allowed here`);
  const [, id] = route.path.exec(pathname);
  return handler(request, id === undefined ? undefined : Number(id));
}

const server = createServer(async (request, response) => {
  const { status, body, headers } = await answer(request).catch((error) => {
    if (error instanceof Refusal) return { status: error.status, body: { error: error.message } };
    console.error(error);
    return { status: 500, body: { error: "internal error" } };
  });
  const type = body === undefined ? {} : { "content-type": "application/json" };
  response.writeHead(status, { ...type, ...headers });
  response.end(body === undefined ? undefined : JSON.stringify(body));
});

server.listen(Number(port), "127.0.0.1", () => {
  console.log(`${NAME} listening on http://127.0.0.1:${server.address().port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    server.close(() => store.close());
    server.closeAllConnections();
  });
}
