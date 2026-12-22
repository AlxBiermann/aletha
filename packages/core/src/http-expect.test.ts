import { describe, expect, it } from "vitest";
import {
  fillSaved,
  httpProblems,
  jsonEqual,
  parseJson,
  parseJsonExpectation,
  parseJsonPointer,
  parseSave,
  readJsonPointer,
} from "./http-expect.ts";
import { cookiesFor, storeCookies } from "./http-cookies.ts";
import { headerSecrets, maskHttpArgs, maskSecrets } from "./http-secrets.ts";

describe("JSON pointers", () => {
  it("reads members, escaped names, array items and the whole document, and finds nothing else", () => {
    const document = { "a/b": { "~c": [10, null] }, "": 1 };
    const read = (pointer: string) =>
      readJsonPointer(document, parseJsonPointer(pointer) ?? ["refused"]);
    expect(read("")).toBe(document);
    expect(read("/")).toBe(1);
    expect(read("/a~1b/~0c/0")).toBe(10);
    expect(read("/a~1b/~0c/1")).toBeNull();
    for (const absent of ["/a~1b/~0c/2", "/a~1b/~0c/00", "/a~1b/~0c/-", "/toString", "/x/y"]) {
      expect(read(absent), absent).toBeUndefined();
    }
  });

  it("refuses a pointer without its slash and a ~ that escapes nothing", () => {
    expect(["title", "/a~", "/a~2"].map(parseJsonPointer)).toEqual([null, null, null]);
  });
});

describe("--expect-json and --save", () => {
  it("splits at the first = whose rest is JSON, so a member name may hold one", () => {
    expect(parseJsonExpectation('/t="a=b"')).toEqual({
      ok: true,
      value: { pointer: "/t", expected: "a=b" },
    });
    expect(parseJsonExpectation("/a=b=1")).toEqual({
      ok: true,
      value: { pointer: "/a=b", expected: 1 },
    });
    expect(parseJsonExpectation("/t=plain").ok).toBe(false);
    expect(parseJsonExpectation("t=1").ok).toBe(false);
    expect(parseSave("id=/id").ok).toBe(true);
    expect(["id", "=/id", "id=x", "a b=/id"].map((text) => parseSave(text).ok)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("compares objects without regard to member order, and arrays with it", () => {
    expect(jsonEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: null }, { b: null })).toBe(false);
    expect(jsonEqual({ "0": 1 }, [1])).toBe(false);
  });

  it("keeps a number JavaScript would round as its text, and every other as a number", () => {
    const text = "[9007199254740993,1e400,0.30000000000000004,1.50,-0,123456789012345678901]";
    expect(parseJson(text)).toEqual([
      ...["9007199254740993", "1e400", 0.30000000000000004, 1.5, -0, "123456789012345678901"],
    ]);
  });

  it("names pointer, expected and got, and a missing member as nothing", () => {
    const answer = { status: 200, headers: new Map([["a", "b"]]), json: { title: "x" } };
    const expected = {
      status: 201,
      headers: [["a", "c"]] as const,
      json: [
        { pointer: "/title", expected: "y" },
        { pointer: "/id", expected: 1 },
      ],
    };
    expect(httpProblems(answer, expected)).toEqual([
      "status: expected 201, got 200",
      'header a: expected "c", got "b"',
      '/title: expected "y", got "x"',
      "/id: expected 1, got nothing",
    ]);
  });
});

describe("%{name}", () => {
  const saved = new Map<string, unknown>([
    ["id", 7],
    ["text", 'a "b"/c'],
  ]);
  it("escapes a value for the place it goes to", () => {
    const fill = (text: string, place: "url" | "json" | "header") => fillSaved(text, saved, place);
    expect(fill("/todos/%{id}?q=%{text}", "url")).toEqual({
      ok: true,
      value: "/todos/7?q=a%20%22b%22%2Fc",
    });
    expect(fill('{"t":"%{text}","id":%{id}}', "json")).toEqual({
      ok: true,
      value: '{"t":"a \\"b\\"/c","id":7}',
    });
  });

  it("refuses a name that was not saved and lists those that were", () => {
    expect(fillSaved("%{nope}", saved, "url")).toEqual({
      ok: false,
      reason: "%{nope} is not saved in this session; saved: id, text",
    });
  });
});

describe("secrets", () => {
  it("masks a bearer token, a cookie value and their escaped spellings, the longest first", () => {
    const secrets = [
      ...headerSecrets("authorization", 'Bearer ab"cd'),
      ...headerSecrets("cookie", "sid=0123456789ab; t=1; u=01234567"),
    ];
    expect(maskSecrets('{"a":"ab\\"cd","b":1} ab%22cd Bearer ab"cd 0123456789ab', secrets)).toBe(
      '{"a":"***","b":1} *** *** ***',
    );
  });

  it("hides secret header values in the command line of drive http and of no other command", () => {
    const args = (command: string) => [
      "drive",
      command,
      "--header",
      "Authorization: Bearer t0k",
      "--header=X-Key: k3y",
      "--secret-header",
      "x-key",
      "--header",
      "accept: a/b",
    ];
    expect(maskHttpArgs(args("http")).join(" ")).toBe(
      "drive http --header authorization: *** --header=x-key: *** --secret-header x-key --header accept: a/b",
    );
    expect(maskHttpArgs(args("web"))).toEqual(args("web"));
    const forgotten = ["drive", "http", "--header", "Authorization Bearer t0k"];
    expect(maskHttpArgs(forgotten).join(" ")).toBe("drive http --header ***");
  });
});

describe("cookies", () => {
  const url = new URL("http://127.0.0.1:1/api/login");
  const names = (jar: ReturnType<typeof storeCookies>, to: string) =>
    cookiesFor(jar, new URL(to)).map(({ name, value }) => `${name}=${value}`);

  it("sends a cookie to its host and path only, and drops an expired one", () => {
    const jar = storeCookies([], url, ["sid=1; Path=/", "in=2", "x=3; Path=/admin; HttpOnly"], 0);
    expect(names(jar, "http://127.0.0.1:9/api/todos")).toEqual(["in=2", "sid=1"]);
    expect(names(jar, "http://127.0.0.1:1/administrator")).toEqual(["sid=1"]);
    expect(names(jar, "http://localhost:1/api/todos")).toEqual([]);
    const later = storeCookies(jar, url, ["sid=; Path=/; Max-Age=0", "in=; Expires=x"], 0);
    expect(names(later, "http://127.0.0.1:1/api/todos")).toEqual(["in="]);
    const past = "in=2; Expires=Thu, 01 Jan 1970 00:00:01 GMT";
    expect(names(storeCookies(later, url, [past], 2000), url.href)).toEqual([]);
  });
});
