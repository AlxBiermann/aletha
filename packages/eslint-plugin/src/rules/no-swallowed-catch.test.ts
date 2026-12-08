import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noSwallowedCatch } from "./no-swallowed-catch.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// CommonJS allows a top-level `return`, so a case need not wrap its `try` in a function.
const ruleTester = new RuleTester({ languageOptions: { sourceType: "commonjs" } });
const typescript = { parser: tseslint.parser, sourceType: "commonjs" } as const;

/** One report at the `catch` keyword, the first in `code` unless `occurrence` says otherwise. */
function swallowed(
  code: string,
  occurrence = 0,
  languageOptions: RuleTester.InvalidTestCase["languageOptions"] = {},
): RuleTester.InvalidTestCase {
  const lines = code.split("\n");
  const found = lines.flatMap((text, index) =>
    [...text.matchAll(/\bcatch\b/g)].map((match) => ({ line: index + 1, column: match.index + 1 })),
  );
  const at = found[occurrence];
  if (at === undefined) throw new Error(`no catch number ${String(occurrence)} in ${code}`);
  return { code, languageOptions, errors: [{ messageId: "swallowed", ...at }] };
}

ruleTester.run("no-swallowed-catch", noSwallowedCatch, {
  assertionOptions: { requireMessage: "messageId" },
  valid: [
    {
      name: "a catch that rethrows what it does not expect",
      code: 'try { read(); } catch (error) { if (error.code !== "ENOENT") throw error; return null; }',
    },
    {
      name: "a catch that rethrows a new error without a binding",
      code: 'try { read(); } catch { throw new Error("config unreadable"); }',
    },
    {
      name: "a catch that rethrows in a nested block",
      code: "try { read(); } catch { if (strict) { for (const x of xs) { throw x; } } return null; }",
    },
    {
      name: "a catch that rethrows from the handler of a nested try",
      code: "try { read(); } catch (error) { try { log(); } catch { throw error; } }",
    },
    {
      name: "a catch that rethrows from the finally of a nested try",
      code: "try { read(); } catch { try { log(); } catch (inner) { log(inner); } finally { throw new Error(); } }",
    },
    {
      name: "a catch that rethrows from a nested try without a handler",
      code: "try { read(); } catch { try { throw new Error(); } finally { close(); } }",
    },
    {
      name: "a catch that rethrows in a TypeScript file",
      code: "try { read(); } catch (error: unknown) { if (!(error instanceof Error)) throw error; }",
      languageOptions: typescript,
    },
    {
      name: "a catch that reads its binding into the result",
      code: "try { read(); } catch (error) { return { error: String(error) }; }",
    },
    {
      name: "a catch that reads its binding as the cause of a new error",
      code: 'try { read(); } catch (error) { return new Error("unreadable", { cause: error }); }',
    },
    {
      name: "a catch that reads its binding inside a nested function",
      code: "try { read(); } catch (error) { queue.push(() => report(error)); }",
    },
    {
      name: "a catch that reads one name of a destructured binding",
      code: "try { read(); } catch ({ code, message }) { return code; }",
    },
    {
      name: "a catch that reads its binding only to discard it with void",
      code: "try { read(); } catch (error) { void error; }",
    },
    {
      name: "a catch that reads its binding in an async arrow",
      code: "const load = async () => { try { await read(); } catch (error) { return { error }; } };",
    },
  ],
  invalid: [
    {
      name: "a catch without a binding that returns a fallback",
      ...swallowed('try { return read(); } catch { return "{}"; }'),
    },
    {
      name: "a catch without a binding and an empty block",
      ...swallowed("try { close(); } catch {}"),
    },
    {
      name: "a catch without a binding next to a finally",
      ...swallowed("try { read(); } catch { return null; } finally { close(); }"),
    },
    {
      name: "a catch without a binding whose only throw is in a nested function",
      ...swallowed("try { read(); } catch { later(() => { throw new Error(); }); }"),
    },
    {
      name: "a catch without a binding whose only throw is caught by a nested try",
      ...swallowed(
        "try { read(); } catch { try { throw new Error(); } catch (inner) { log(inner); } }",
      ),
    },
    {
      name: "a catch without a binding whose only throw is in a class static block",
      ...swallowed("try { read(); } catch { class Late { static { throw new Error(); } } }"),
    },
    {
      name: "a catch without a binding in an async arrow",
      ...swallowed("const load = async () => { try { await read(); } catch { return null; } };"),
    },
    {
      name: "a catch without a binding inside a catch that rethrows",
      ...swallowed(
        "try { read(); } catch (error) { try { log(error); } catch {} throw error; }",
        1,
      ),
    },
    {
      name: "a catch without a binding in a TypeScript file",
      ...swallowed("try { read(); } catch { return undefined as unknown; }", 0, typescript),
    },
    {
      name: "an unread binding that returns a fallback",
      ...swallowed("try { return parse(text); } catch (error) { return fallback; }"),
    },
    {
      name: "an unread binding that is only assigned",
      ...swallowed("try { read(); } catch (error) { error = null; }"),
    },
    {
      name: "an unread binding next to a finally",
      ...swallowed("try { read(); } catch (error) { return null; } finally { close(); }"),
    },
    {
      name: "an unread binding in an async arrow",
      ...swallowed(
        "const load = async () => { try { await read(); } catch (error) { return 0; } };",
      ),
    },
    {
      name: "an unread destructured binding",
      ...swallowed("try { read(); } catch ({ code }) { return null; }"),
    },
    {
      name: "an unread binding on a second line",
      ...swallowed("try {\n  read();\n} catch (error) {\n  return null;\n}"),
    },
  ],
});
