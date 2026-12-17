import { describe, expect, it } from "vitest";
import { PACKAGE_MANAGERS, detectRepo, detectionLines, onOneLine } from "./index.ts";
import type { RepoDetection, RepoDetectionWithoutPackageJson, RepoFacts } from "./index.ts";

/** Facts of a root holding `entries` and a `package.json` with the content `json`. */
function facts(
  json: unknown,
  entries: readonly string[] = [],
  workflows: string[] = [],
): RepoFacts {
  return { entries: ["package.json", ...entries], workflows, packageJson: { json } };
}

/** The detection of `input`, with or without package.json; fails the test on problems. */
function detectedRoot(input: RepoFacts): RepoDetection | RepoDetectionWithoutPackageJson {
  const result = detectRepo(input);
  if ("problems" in result) throw new Error(result.problems.join("\n"));
  return result.detection;
}

/** The detection of a root with package.json; fails the test when it has problems. */
function detected(input: RepoFacts): RepoDetection {
  const detection = detectedRoot(input);
  if (!detection.packageJson) throw new Error("detected as a root without package.json");
  return detection;
}

/** Facts of a root holding `entries` and no `package.json`. */
const bare = (entries: readonly string[]): RepoFacts => ({
  entries,
  workflows: [],
  packageJson: null,
});

/** The problems of `input`; none when it is detected. */
function problems(input: RepoFacts): readonly string[] {
  const result = detectRepo(input);
  return "problems" in result ? result.problems : [];
}

describe("detectRepo: stack", () => {
  it.each([
    ["a devDependency electron", { devDependencies: { electron: "45.4.1" } }, "electron"],
    ["a dependency next", { dependencies: { next: "16.4.6", react: "19.3.1" } }, "next"],
    [
      "vite and react across both dependency lists",
      { dependencies: { react: "19.3.1" }, devDependencies: { vite: "8.3.8" } },
      "vite-react",
    ],
    ["vite without react", { devDependencies: { vite: "8.3.8" } }, "node"],
    ["react without vite", { dependencies: { react: "19.3.1" } }, "node"],
    ["no dependency lists", { name: "app" }, "node"],
    [
      "peer and optional dependencies, which do not count",
      { peerDependencies: { next: "16" }, optionalDependencies: { electron: "45" } },
      "node",
    ],
  ])("%s is %s", (_name, json, stack) => {
    expect(detected(facts(json)).stack.value).toBe(stack);
  });

  it("lists all matches and facts in table order, keeping the first as primary", () => {
    const dependencies = { react: "19", vue: "3", "solid-js": "1", nuxt: "4" };
    const devDependencies = {
      vite: "8",
      "solid-js": "1",
      "@angular/core": "21",
      next: "16",
      electron: "45",
    };
    const result = detected(facts({ dependencies, devDependencies }));
    expect(result.stacks).toEqual([
      { value: "electron", fact: "dependency electron" },
      { value: "next", fact: "dependency next" },
      { value: "angular", fact: "dependency @angular/core" },
      { value: "nuxt", fact: "dependency nuxt" },
      { value: "vue", fact: "dependency vue" },
      { value: "solid", fact: "dependency solid-js" },
      { value: "vite-react", fact: "dependencies vite and react" },
    ]);
    expect(result.stack).toEqual(result.stacks[0]);
    expect(detectionLines(result)[0]).toBe(
      "stack: electron, next, angular, nuxt, vue, solid, vite-react (dependency electron, dependency next, dependency @angular/core, dependency nuxt, dependency vue, dependency solid-js, dependencies vite and react)",
    );
  });

  it("adds no partial or peer-only matches alongside a stack or the node fallback", () => {
    const json = { peerDependencies: { vite: "8" }, optionalDependencies: { electron: "45" } };
    const react = { react: "19" };
    const fallback = detected(facts({ ...json, dependencies: react }));
    expect(fallback.stacks.map(({ value }) => value)).toEqual(["node"]);
    const solid = detected(facts({ ...json, dependencies: { ...react, "solid-js": "1" } }));
    expect(solid.stacks.map(({ value }) => value)).toEqual(["solid"]);
  });

  it("checks the rows in order: electron before next before vite-react", () => {
    const all = { electron: "45.4.1", next: "16.4.6", vite: "8.3.8", react: "19.3.1" };
    expect(detected(facts({ dependencies: all })).stack).toEqual({
      value: "electron",
      fact: "dependency electron",
    });
    const web = { next: "16.4.6", vite: "8.3.8", react: "19.3.1" };
    expect(detected(facts({ devDependencies: web })).stack).toEqual({
      value: "next",
      fact: "dependency next",
    });
  });

  it("is angular for @angular/core, also next to vite and react, and electron still wins", () => {
    const angular = { "@angular/core": "21.0.0" };
    expect(detected(facts({ dependencies: angular })).stack).toEqual({
      value: "angular",
      fact: "dependency @angular/core",
    });
    const web = { ...angular, vite: "8.3.8", react: "19.3.1" };
    expect(detected(facts({ devDependencies: web })).stack.value).toBe("angular");
    const desktop = { ...angular, electron: "45.4.1" };
    expect(detected(facts({ dependencies: desktop })).stack.value).toBe("electron");
    const peer = { peerDependencies: angular, optionalDependencies: angular };
    expect(detected(facts(peer)).stack.value).toBe("node");
  });

  it("is nuxt for nuxt, also next to vue, and electron still wins", () => {
    const nuxt = { nuxt: "4.2.1", vue: "3.5.25" };
    expect(detected(facts({ dependencies: nuxt })).stack).toEqual({
      value: "nuxt",
      fact: "dependency nuxt",
    });
    const desktop = { ...nuxt, electron: "45.4.1" };
    expect(detected(facts({ dependencies: desktop })).stack.value).toBe("electron");
  });

  it("is vue for vue without nuxt, also next to vite and react, and electron still wins", () => {
    const vue = { vue: "3.5.25" };
    expect(detected(facts({ dependencies: vue })).stack).toEqual({
      value: "vue",
      fact: "dependency vue",
    });
    const web = { dependencies: vue, devDependencies: { vite: "8.3.8" } };
    expect(detected(facts(web)).stack.value).toBe("vue");
    const mixed = { ...vue, vite: "8.3.8", react: "19.3.1" };
    expect(detected(facts({ devDependencies: mixed })).stack.value).toBe("vue");
    const desktop = { ...vue, electron: "45.4.1" };
    expect(detected(facts({ dependencies: desktop })).stack.value).toBe("electron");
    expect(detected(facts({ peerDependencies: vue })).stack.value).toBe("node");
  });

  it("is solid for solid-js, also next to vite and react, and electron still wins", () => {
    const solid = { "@solidjs/start": "2.2.5", "solid-js": "1.9.20" };
    expect(detected(facts({ dependencies: solid })).stack).toEqual({
      value: "solid",
      fact: "dependency solid-js",
    });
    const web = { dependencies: solid, devDependencies: { vite: "8.3.8" } };
    expect(detected(facts(web)).stack.value).toBe("solid");
    const mixed = { ...solid, vite: "8.3.8", react: "19.3.1" };
    expect(detected(facts({ devDependencies: mixed })).stack.value).toBe("solid");
    const desktop = { ...solid, electron: "45.4.1" };
    expect(detected(facts({ dependencies: desktop })).stack.value).toBe("electron");
    expect(detected(facts({ peerDependencies: solid })).stack.value).toBe("node");
  });

  it("names the facts a stack rests on, also for the fallback", () => {
    const vite = { dependencies: { react: "19.3.1" }, devDependencies: { vite: "8.3.8" } };
    expect(detected(facts(vite)).stack.fact).toBe("dependencies vite and react");
    expect(detected(facts({})).stack.fact).toBe(
      "no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react",
    );
  });
});

describe("detectRepo: package manager", () => {
  it.each([
    ["pnpm@11.25.0", "pnpm"],
    ["npm@11.6.2", "npm"],
    ["yarn@4.12.0+sha512.0123abcd", "yarn"],
    ["bun@1.3.2", "bun"],
    ["pnpm", "pnpm"],
  ])("the packageManager field %s gives %s", (field, manager) => {
    expect(detected(facts({ packageManager: field })).packageManager).toMatchObject({
      value: manager,
      fact: `packageManager ${field}`,
    });
  });

  it.each([
    ["yarn@1.22.22", "1.22.22"],
    ["yarn@4.12.0+sha512.0123abcd", "4.12.0"],
    ["pnpm", null],
    ["pnpm@", null],
  ])("keeps the version of the field %s: %s", (field, version) => {
    expect(detected(facts({ packageManager: field })).packageManager.version).toBe(version);
  });

  it.each([
    ["pnpm-lock.yaml", "pnpm"],
    ["package-lock.json", "npm"],
    ["npm-shrinkwrap.json", "npm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
  ])("without the field, the lockfile %s gives %s", (lockfile, manager) => {
    expect(detected(facts({}, ["src", lockfile])).packageManager).toEqual({
      value: manager,
      fact: lockfile,
      version: null,
    });
  });

  it("lets the field decide over any lockfiles", () => {
    const entries = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"];
    expect(detected(facts({ packageManager: "bun@1.3.2" }, entries)).packageManager.value).toBe(
      "bun",
    );
  });

  it("accepts two lockfiles of one manager and names the first of its row", () => {
    expect(detected(facts({}, ["bun.lockb", "bun.lock"])).packageManager).toEqual({
      value: "bun",
      fact: "bun.lock",
      version: null,
    });
  });

  it("falls back to npm without field and lockfile, and says so", () => {
    expect(detected(facts({})).packageManager).toEqual({
      value: "npm",
      fact: "no packageManager field, no lockfile",
      version: null,
    });
  });

  it("holds per manager what the later slices write into files", () => {
    expect(PACKAGE_MANAGERS).toEqual({
      pnpm: {
        lockfiles: ["pnpm-lock.yaml"],
        run: "pnpm run",
        exec: "pnpm exec",
        install: "pnpm install --frozen-lockfile --ignore-scripts",
      },
      npm: {
        lockfiles: ["package-lock.json", "npm-shrinkwrap.json"],
        run: "npm run",
        exec: "npx",
        install: "npm ci --ignore-scripts",
      },
      yarn: {
        lockfiles: ["yarn.lock"],
        run: "yarn run",
        exec: "yarn",
        install: "yarn install --immutable --mode=skip-build",
      },
      bun: {
        lockfiles: ["bun.lock", "bun.lockb"],
        run: "bun run",
        exec: "bunx",
        install: "bun install --frozen-lockfile --ignore-scripts",
      },
    });
    expect(Object.keys(PACKAGE_MANAGERS)).toEqual(["pnpm", "npm", "yarn", "bun"]);
  });
});

describe("detectRepo: typescript", () => {
  it.each([
    ["a dependency", facts({ dependencies: { typescript: "6.0.3" } }), "dependency typescript"],
    [
      "a devDependency, named before the tsconfig.json beside it",
      facts({ devDependencies: { typescript: "6.0.3" } }, ["tsconfig.json"]),
      "dependency typescript",
    ],
    ["a root tsconfig.json", facts({}, ["tsconfig.json"]), "tsconfig.json"],
  ])("is found by %s", (_name, input, fact) => {
    expect(detected(input).typescript).toEqual({ value: true, fact });
  });

  it("is not found by a tsconfig of another name or a typed dependency", () => {
    const input = facts({ devDependencies: { "@types/node": "24.0.0" } }, ["tsconfig.base.json"]);
    expect(detected(input).typescript).toEqual({ value: false, fact: null });
  });
});

describe("detectRepo: harnesses", () => {
  it("is an empty list, no problem, without a harness entry", () => {
    expect(detected(facts({}, ["src", ".github", ".vscode"])).harnesses).toEqual([]);
  });

  it.each([
    [".claude", "claude"],
    ["CLAUDE.md", "claude"],
    [".codex", "codex"],
    [".cursor", "cursor"],
    [".cursorrules", "cursor"],
    [".omp", "omp"],
  ])("the root entry %s shows %s", (entry, harness) => {
    expect(detected(facts({}, [entry])).harnesses).toEqual([{ value: harness, fact: entry }]);
  });

  it("lists several by name, whatever the order of the entries, each with its first entry", () => {
    const entries = [".omp", ".cursorrules", "CLAUDE.md", ".codex", ".claude", ".cursor"];
    expect(detected(facts({}, entries)).harnesses).toEqual([
      { value: "claude", fact: ".claude" },
      { value: "codex", fact: ".codex" },
      { value: "cursor", fact: ".cursor" },
      { value: "omp", fact: ".omp" },
    ]);
  });

  it("does not take a name in another case or with a suffix for a harness", () => {
    expect(detected(facts({}, [".Claude", "claude.md", ".cursor.bak"])).harnesses).toEqual([]);
  });
});

describe("detectRepo: ci", () => {
  it("is github-actions with the first workflow file by name", () => {
    const input = facts({}, [".github"], ["release.yml", "ci.yaml", "README.md"]);
    expect(detected(input).ci).toEqual({
      value: "github-actions",
      fact: ".github/workflows/ci.yaml",
    });
  });

  it("is none for a workflows folder without a .yml or .yaml file", () => {
    const input = facts({}, [".github"], ["README.md", "ci.yml.disabled", "yml"]);
    expect(detected(input).ci).toEqual({ value: "none", fact: null });
  });

  it("is gitlab-ci for a root .gitlab-ci.yml, and github-actions when both are there", () => {
    expect(detected(facts({}, [".gitlab-ci.yml"])).ci).toEqual({
      value: "gitlab-ci",
      fact: ".gitlab-ci.yml",
    });
    expect(detected(facts({}, [".gitlab-ci.yml", ".github"], ["ci.yml"])).ci.value).toBe(
      "github-actions",
    );
  });
});

describe("detectRepo: problems", () => {
  it("refuses a root with no manifest init knows, naming every manifest it knows", () => {
    expect(problems(bare(["yarn.lock", "package-lock.json", "uv.lock", "README.md"]))).toEqual([
      "no manifest init knows at the root: init reads package.json, pom.xml, build.gradle, build.gradle.kts, settings.gradle, settings.gradle.kts, Cargo.toml, pyproject.toml, requirements.txt, composer.json, go.mod and go.work; run it in the folder that holds one",
    ]);
  });

  it.each([
    ["an array", []],
    ["a string", "app"],
    ["null", null],
    ["a number", 1],
  ])("refuses a package.json that holds %s", (_name, json) => {
    expect(problems(facts(json))).toEqual([
      'package.json is no JSON object: write the manifest as an object, such as {"name": "app"}',
    ]);
  });

  it("refuses lockfiles of two managers without the field, naming both files and the field", () => {
    expect(problems(facts({}, ["yarn.lock", "package-lock.json"]))).toEqual([
      "package-lock.json (npm) and yarn.lock (yarn) are lockfiles of 2 package managers: delete the stale ones, or name the manager in the packageManager field of package.json",
    ]);
    expect(problems(facts({}, ["bun.lockb", "yarn.lock", "pnpm-lock.yaml"]))).toEqual([
      "pnpm-lock.yaml (pnpm), yarn.lock (yarn) and bun.lockb (bun) are lockfiles of 3 package managers: delete the stale ones, or name the manager in the packageManager field of package.json",
    ]);
  });

  it.each(["deno@2.5.0", "PNPM@11.25.0", "@11.25.0"])(
    "refuses the packageManager value %j of a manager the table does not know",
    (field) => {
      expect(problems(facts({ packageManager: field }, ["pnpm-lock.yaml"]))).toEqual([
        `package.json: packageManager ${JSON.stringify(field)} names a package manager init does not know: set it to one of pnpm, npm, yarn, bun, followed by @ and its version`,
      ]);
    },
  );

  it.each([
    ["a number", 11],
    ["an empty string", ""],
    ["a space", "pnpm @11.25.0"],
    ["a line break and an escape sequence", "pnpm@1\nci: github-actions (x)\u001b[31m"],
    ["a character outside ASCII", "pnpm@11.25.0\u202e"],
  ])("refuses a packageManager that holds %s, without printing it", (_name, field) => {
    expect(problems(facts({ packageManager: field }))).toEqual([
      "package.json: packageManager: expected a name and version such as pnpm@11.25.0, in printable characters without spaces, or no such key",
    ]);
  });

  it("refuses dependency lists of the wrong type, naming each key", () => {
    const json = { dependencies: ["next"], devDependencies: "vite" };
    expect(problems(facts(json))).toEqual([
      "package.json: dependencies: expected an object of package names",
      "package.json: devDependencies: expected an object of package names",
    ]);
  });

  it("refuses a workflow file whose name does not print as it is, the name escaped", () => {
    const names = ["ci.yml", "a\nharness: omp.yml", "b\u001b[31m.yaml", "notes\n.txt"];
    expect(problems(facts({}, [".github"], names))).toEqual([
      '.github/workflows: the file name "a\\u{a}harness: omp.yml" holds a control or format character or a line break: rename the file',
      '.github/workflows: the file name "b\\u{1b}[31m.yaml" holds a control or format character or a line break: rename the file',
    ]);
  });

  it.each([
    ["a bidi override", "ci\u202elmy.yml", "ci\\u{202e}lmy.yml"],
    ["a zero-width space", "ci\u200b.yml", "ci\\u{200b}.yml"],
    ["a byte order mark", "\ufeffci.yaml", "\\u{feff}ci.yaml"],
  ])("refuses a workflow file name with %s", (_name, file, shown) => {
    expect(problems(facts({}, [".github"], [file]))).toEqual([
      `.github/workflows: the file name "${shown}" holds a control or format character or a line break: rename the file`,
    ]);
  });

  it("reports the problems of manifest and workflow names together", () => {
    const input = { entries: [".github"], workflows: ["a\u2028.yml"], packageJson: null };
    expect(problems(input)).toHaveLength(2);
    expect(problems(facts({ packageManager: "deno@2.5.0" }, [], ["a\u0085.yml"]))).toHaveLength(2);
  });

  it("prints nothing of a hostile repository that breaks a line", () => {
    const hostile = ["a\rb.yml", "pnpm@1\n", "\u001b[2J"];
    const results = [
      detectRepo(facts({ packageManager: hostile[1] }, hostile, hostile)),
      detectRepo(facts({ packageManager: "deno@\t1" }, hostile, hostile)),
      detectRepo(facts({ dependencies: { [hostile[2] ?? ""]: "1" } }, hostile, ["ok.yml"])),
    ];
    const lines = results.flatMap((result) =>
      "problems" in result ? result.problems : detectionLines(result.detection),
    );
    expect(lines).toHaveLength(2 + 2 + 6);
    for (const line of lines) expect(line).toBe(onOneLine(line));
  });
});

describe("onOneLine", () => {
  it("shows control and format characters and line breaks as escapes, other text as it is", () => {
    expect(onOneLine("a\nb\r\u001b[31m\u0085\u2028\u2029\u007f\u202e\u200b\u00ad")).toBe(
      "a\\u{a}b\\u{d}\\u{1b}[31m\\u{85}\\u{2028}\\u{2029}\\u{7f}\\u{202e}\\u{200b}\\u{ad}",
    );
    expect(onOneLine("ci.yml (ä, 日本) \\u{a}")).toBe("ci.yml (ä, 日本) \\u{a}");
  });
});

describe("detectRepo: a monorepo root", () => {
  it("is read as its own manifest says; workspace packages are not looked at", () => {
    const json = {
      private: true,
      packageManager: "pnpm@11.25.0",
      workspaces: ["packages/*"],
      devDependencies: { typescript: "6.0.3" },
    };
    const entries = ["packages", "pnpm-workspace.yaml", "pnpm-lock.yaml", ".claude", ".omp"];
    expect(detectionLines(detected(facts(json, entries, ["gate.yml"])))).toEqual([
      "stack: node (no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react)",
      "package manager: pnpm (packageManager pnpm@11.25.0)",
      "typescript: yes (dependency typescript)",
      "build tools: none",
      "harness: claude, omp (.claude, .omp)",
      "ci: github-actions (.github/workflows/gate.yml)",
    ]);
  });
});

describe("detectionLines", () => {
  it("prints six lines, a value without a fact bare", () => {
    const json = { packageManager: "pnpm@11.25.0", dependencies: { next: "16.4.6" } };
    expect(detectionLines(detected(facts(json)))).toEqual([
      "stack: next (dependency next)",
      "package manager: pnpm (packageManager pnpm@11.25.0)",
      "typescript: no",
      "build tools: none",
      "harness: none",
      "ci: none",
    ]);
  });

  it("lists the harnesses, then their facts in the same order", () => {
    const lines = detectionLines(detected(facts({}, [".cursor", ".claude"], ["ci.yml"])));
    expect(lines.slice(4)).toEqual([
      "harness: claude, cursor (.claude, .cursor)",
      "ci: github-actions (.github/workflows/ci.yml)",
    ]);
  });
});

describe("detectRepo: the default rows of build tools", () => {
  it.each([
    [["pom.xml"], "maven-verify", "mvn -B verify"],
    [["pom.xml", "mvnw", "mvnw.cmd"], "maven-verify", "./mvnw -B verify"],
    [["build.gradle.kts"], "gradle-check", "gradle check"],
    [["gradlew", "settings.gradle"], "gradle-check", "./gradlew check"],
    [["Cargo.toml"], "cargo-test", "cargo test"],
    [["Cargo.lock", "Cargo.toml"], "cargo-test", "cargo test --locked"],
    [["pyproject.toml", "uv.lock"], "pytest", "uv run pytest"],
    [["pyproject.toml", "poetry.lock"], "pytest", "poetry run pytest"],
    [["requirements.txt"], "pytest", "python -m pytest"],
    [["composer.json"], "phpunit", "vendor/bin/phpunit"],
    [["go.mod"], "go-test", "go test ./..."],
  ])("gives %j the row %s running %j", (entries, id, run) => {
    expect(detectedRoot(bare(entries)).buildTools.map(({ check }) => check)).toEqual([{ id, run }]);
  });

  it("ignores a wrapper or lockfile of another tool and gives each tool its own row", () => {
    const entries = ["pom.xml", "gradlew", "go.mod", "Cargo.lock", "package-lock.json"];
    expect(detected(facts({}, entries)).buildTools.map(({ check }) => check)).toEqual([
      { id: "go-test", run: "go test ./..." },
      { id: "maven-verify", run: "mvn -B verify" },
    ]);
    expect(detected(facts({}, entries)).rivalLockfiles).toBeNull();
  });

  it("marks rival Python lockfiles next to pyproject.toml, naming both files", () => {
    const entries = ["pom.xml", "pyproject.toml", "poetry.lock", "uv.lock", "package-lock.json"];
    const detection = detected(facts({}, entries));
    expect(
      detection.buildTools.map(({ value, check, rival }) => [value, check.run, rival]),
    ).toEqual([
      ["maven", "mvn -B verify", false],
      ["poetry", "poetry run pytest", true],
      ["uv", "uv run pytest", true],
    ]);
    expect(detection.rivalLockfiles).toBe(
      "uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one",
    );
  });
});

describe("detectRepo: build tools", () => {
  it.each([
    ["maven", ["pom.xml"], "pom.xml"],
    ["gradle", ["build.gradle"], "build.gradle"],
    ["gradle", ["settings.gradle.kts", "build.gradle.kts"], "build.gradle.kts"],
    ["gradle", ["settings.gradle"], "settings.gradle"],
    ["cargo", ["Cargo.toml"], "Cargo.toml"],
    ["uv", ["pyproject.toml", "uv.lock"], "uv.lock"],
    ["poetry", ["poetry.lock", "pyproject.toml"], "poetry.lock"],
    ["pip", ["pyproject.toml", "requirements.txt"], "pyproject.toml"],
    ["pip", ["requirements.txt"], "requirements.txt"],
    ["composer", ["composer.json"], "composer.json"],
    ["go", ["go.mod", "go.sum"], "go.mod"],
    ["go", ["go.work"], "go.work"],
  ])("finds %s by %j, the fact being the first file of its row", (tool, entries, fact) => {
    expect(detectedRoot(bare(entries)).buildTools).toMatchObject([{ value: tool, fact }]);
  });

  it("takes a Python lockfile only next to pyproject.toml", () => {
    expect(detectedRoot(bare(["uv.lock", "requirements.txt"])).buildTools).toMatchObject([
      { value: "pip", fact: "requirements.txt" },
    ]);
    expect(problems(bare(["uv.lock", "poetry.lock"]))[0]).toMatch(/^no manifest init knows/);
  });

  it("lists every tool found by name, then their facts in the same order", () => {
    const detection = detectedRoot(bare(["pom.xml", "go.mod", "build.gradle.kts", "README.md"]));
    expect(detectionLines(detection)).toEqual([
      "stack: none (no package.json)",
      "package manager: none (no package.json)",
      "typescript: no",
      "build tools: go, gradle, maven (go.mod, build.gradle.kts, pom.xml)",
      "harness: none",
      "ci: none",
    ]);
  });

  it("shows the JavaScript values and the build tools of a root with both", () => {
    const lines = detectionLines(detected(facts({}, ["package-lock.json", "Cargo.toml"])));
    expect(lines.slice(1, 4)).toEqual([
      "package manager: npm (package-lock.json)",
      "typescript: no",
      "build tools: cargo (Cargo.toml)",
    ]);
  });

  it("is none for a root with package.json alone, whose JavaScript values stay as they were", () => {
    expect(detected(facts({}, ["yarn.lock", "cargo.toml", "POM.xml"])).buildTools).toEqual([]);
  });

  it("refuses uv.lock and poetry.lock next to one pyproject.toml, naming both files", () => {
    const entries = ["poetry.lock", "pyproject.toml", "uv.lock"];
    const expected = [
      "uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one",
    ];
    expect(problems(bare(entries))).toEqual(expected);
  });

  it("lists both Python lockfiles of a root with package.json, whose setup goes on", () => {
    const entries = ["poetry.lock", "pyproject.toml", "uv.lock", "package-lock.json"];
    expect(detectionLines(detected(facts({}, entries))).slice(1, 4)).toEqual([
      "package manager: npm (package-lock.json)",
      "typescript: no",
      "build tools: poetry, uv (poetry.lock, uv.lock)",
    ]);
  });
});
