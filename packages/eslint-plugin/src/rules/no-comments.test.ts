import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noComments } from "./no-comments.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester();
type LanguageOptions = RuleTester.InvalidTestCase["languageOptions"];
const typescript: LanguageOptions = { parser: tseslint.parser };
const jsx: LanguageOptions = { parserOptions: { ecmaFeatures: { jsx: true } } };

/** Line and column (both 1-based) of the character at `offset` in `code`. */
function position(code: string, offset: number): { line: number; column: number } {
  const lines = code.slice(0, offset).split("\n");
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

/** The expected report of a comment: the whole `comment`, found in `code`, start to end. */
function at(code: string, comment: string): RuleTester.TestCaseError {
  const start = code.indexOf(comment);
  if (start === -1) throw new Error(`${comment} not in ${code}`);
  const end = position(code, start + comment.length);
  return {
    messageId: "comment",
    ...position(code, start),
    endLine: end.line,
    endColumn: end.column,
  };
}

/** A case whose every listed comment is reported once, in order, and nothing else. */
function invalid(
  name: string,
  code: string,
  comments: string[],
  languageOptions: LanguageOptions = {},
): RuleTester.InvalidTestCase {
  return { name, code, languageOptions, errors: comments.map((comment) => at(code, comment)) };
}

ruleTester.run("no-comments", noComments, {
  assertionOptions: { requireMessage: "messageId" },
  valid: [
    { name: "an empty file", code: "" },
    { name: "a file of blank lines", code: "\n\n" },
    {
      name: "a triple-slash reference at the top of a TypeScript file",
      code: '/// <reference types="node" />\nexport const a = 1;',
      languageOptions: typescript,
    },
    {
      name: "a file of references only, like an env.d.ts",
      code: '/// <reference types="vite/client" />\n',
      languageOptions: typescript,
    },
    {
      name: "an upper-case reference tag, which TypeScript lowercases",
      code: '/// <REFERENCE types="node" />\nexport const a = 1;',
      languageOptions: typescript,
    },
    {
      name: "path and lib references before the first token",
      code: '/// <reference path="./globals.d.ts" />\n/// <reference lib="es2022" />\n\nexport {};',
      languageOptions: typescript,
    },
    {
      name: "a @ts-expect-error line without a description",
      code: '// @ts-expect-error\nconst port: number = "8080";',
      languageOptions: typescript,
    },
    {
      name: "a @ts-expect-error line with a description",
      code: '// @ts-expect-error: the fixture passes a string\nconst port: number = "8080";',
      languageOptions: typescript,
    },
    {
      name: "a @ts-expect-error triple-slash line",
      code: '/// @ts-expect-error\nconst port: number = "8080";',
      languageOptions: typescript,
    },
    {
      name: "a @ts-expect-error block",
      code: 'const port: number = /* @ts-expect-error */ "8080";',
      languageOptions: typescript,
    },
    {
      name: "a block whose last line is the @ts-expect-error directive",
      code: '/*\n * @ts-expect-error */\nconst port: number = "8080";',
      languageOptions: typescript,
    },
    { name: "a shebang and no comment", code: "#!/usr/bin/env node\nconsole.log(1);" },
    {
      name: "a shebang in a TypeScript file",
      code: "#!/usr/bin/env node\nconst a: number = 1;",
      languageOptions: typescript,
    },
    {
      name: "strings that look like comments",
      code: "const a = \"// not a comment\"; const b = '/* nor this */';",
    },
    {
      name: "a template literal that looks like comments",
      code: "const t = `// looks like\n/* a comment */`;",
    },
    { name: "a regular expression that looks like a comment", code: "const r = /\\/\\/ x/;" },
    {
      name: "JSX text that looks like comments",
      code: "const el = <p>// not a comment /* either */</p>;",
      languageOptions: jsx,
    },
  ],
  invalid: [
    invalid("a line comment", "// keep in sync with the server\nconst a = 1;", [
      "// keep in sync with the server",
    ]),
    invalid("a block comment", "/* the answer */ const a = 42;", ["/* the answer */"]),
    invalid(
      "a multi-line block, once, with its end",
      "const a = 1;\n/*\n * two\n * lines\n */\nconst b = 2;",
      ["/*\n * two\n * lines\n */"],
    ),
    invalid("a JSDoc block", "/** Adds one. */\nexport function inc(n) { return n + 1; }", [
      "/** Adds one. */",
    ]),
    invalid("a trailing comment after code", "const a = 1; // trailing", ["// trailing"]),
    invalid("each comment of a file, in order", "/* a */ const x = 1; // b", ["/* a */", "// b"]),
    invalid(
      "comments in a TypeScript file",
      "/** A user. */\nexport interface User { /* unique */ id: string }",
      ["/** A user. */", "/* unique */"],
      typescript,
    ),
    invalid("a comment inside JSX", "const el = <div>{/* hidden */}</div>;", ["/* hidden */"], jsx),
    invalid("a comment inside a template literal's ${}", "const s = `a${/* x */ b}`;", ["/* x */"]),
    invalid("a file that is only a comment", "// nothing else", ["// nothing else"]),
    invalid(
      "a triple-slash reference after code is an ordinary comment",
      'const a = 1;\n/// <reference types="node" />',
      ['/// <reference types="node" />'],
      typescript,
    ),
    invalid(
      "the comment before a top reference, not the reference",
      '// globals\n/// <reference types="node" />\nconst a = 1;',
      ["// globals"],
      typescript,
    ),
    invalid(
      "a two-slash reference at the top is no directive",
      '// <reference types="node" />\nexport const a = 1;',
      ['// <reference types="node" />'],
      typescript,
    ),
    invalid(
      "a block reference at the top is no directive",
      '/* <reference types="node" /> */\nexport const a = 1;',
      ['/* <reference types="node" /> */'],
      typescript,
    ),
    invalid(
      "a triple-slash amd-module directive",
      '/// <amd-module name="x" />\nexport const a = 1;',
      ['/// <amd-module name="x" />'],
      typescript,
    ),
    invalid("@ts-ignore", "// @ts-ignore\nconst a = b;", ["// @ts-ignore"], typescript),
    invalid("@ts-nocheck", "// @ts-nocheck\nexport {};", ["// @ts-nocheck"], typescript),
    invalid(
      "@ts-expect-error not at the start of the comment",
      "// see @ts-expect-error\nconst a = 1;",
      ["// see @ts-expect-error"],
      typescript,
    ),
    invalid(
      "a block whose @ts-expect-error is not on its last line",
      "/**\n * @ts-expect-error\n * more\n */\nconst a = 1;",
      ["/**\n * @ts-expect-error\n * more\n */"],
      typescript,
    ),
    invalid("an eslint-disable comment", "// eslint-disable-next-line no-var\nvar a = 1;", [
      "// eslint-disable-next-line no-var",
    ]),
    invalid("a vitest environment comment", "// @vitest-environment node\nexport const a = 1;", [
      "// @vitest-environment node",
    ]),
    invalid("a licence header", "/*! (c) Example, MIT */\nexport const a = 1;", [
      "/*! (c) Example, MIT */",
    ]),
  ],
});
