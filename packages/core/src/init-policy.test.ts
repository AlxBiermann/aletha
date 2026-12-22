import { describe, expect, it } from "vitest";
import {
  INITIAL_PROTECTED_PATHS,
  PolicyError,
  initialPolicy,
  parsePolicy,
  protectedFiles,
} from "./index.ts";

// Stage 0's reader accepting the same plan is pinned in
// `packages/cli/src/policy/policy-cases.test.ts`: core reads no files and imports nothing of tools/.

function issuesOf(answers: unknown): readonly string[] {
  try {
    initialPolicy(answers as { repo: string });
  } catch (error) {
    if (error instanceof PolicyError) return error.issues;
    throw error;
  }
  throw new Error("expected initialPolicy to throw");
}

describe("initialPolicy", () => {
  const policy = initialPolicy({ repo: "acme/shop" });

  it("plans a policy with auto-merge off, no override and one ticket in progress", () => {
    expect(policy).toEqual({
      schema: 1,
      board: { repo: "acme/shop" },
      branchPrefix: "agent/",
      wip: { maxInProgress: 1 },
      protectedPaths: INITIAL_PROTECTED_PATHS,
      autoMerge: { enabled: false, mode: "native", method: "squash" },
    });
    expect(Object.keys(policy)).toEqual([
      "schema",
      "board",
      "branchPrefix",
      "wip",
      "protectedPaths",
      "autoMerge",
    ]);
  });

  it("plans what the product's reader accepts unchanged, also after a JSON round trip", () => {
    expect(parsePolicy(JSON.parse(JSON.stringify(policy)))).toEqual(policy);
  });

  it("hands out its own copy of the list", () => {
    expect(policy.protectedPaths).not.toBe(INITIAL_PROTECTED_PATHS);
    expect(new Set(INITIAL_PROTECTED_PATHS).size).toBe(INITIAL_PROTECTED_PATHS.length);
  });

  it("protects what steers the gate and the agent, at the root and in a workspace package", () => {
    const steering = [
      ".github/workflows/gate.yml",
      ".githooks/pre-push",
      ".claude/settings.json",
      ".cursor/hooks.json",
      ".codex/hooks.json",
      ".omp/hooks/pre/aletha.ts",
      ".aletha/policy.json",
      ".aletha/gate.json",
      ".aletha/ratchet/ruff.toml",
      "eslint.config.mjs",
      "apps/web/eslint.config.ratchet.mjs",
      "tsconfig.json",
      "apps/web/tsconfig.build.json",
      "package.json",
      "apps/web/package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".pnpmfile.cjs",
      "package-lock.json",
      "npm-shrinkwrap.json",
      "yarn.lock",
      ".yarnrc.yml",
      "bun.lock",
      "bun.lockb",
      ".npmrc",
      "AGENTS.md",
      "docs/AGENTS.md",
      "CLAUDE.md",
      ".agents/skills/verify-shop/SKILL.md",
      "CODEOWNERS",
      ".github/CODEOWNERS",
    ];
    expect(protectedFiles(steering, policy.protectedPaths).map(({ file }) => file)).toEqual(
      steering,
    );
  });

  it("leaves source, tests, docs, evidence and the rest of a skill to the agent", () => {
    const free = [
      "src/app.ts",
      "apps/web/src/app.test.ts",
      "README.md",
      "docs/guide.md",
      ".aletha/evidence/7/evidence.json",
      ".aletha/corrections.jsonl",
      ".aletha/baseline.json",
      ".agents/skills/verify-shop/features/cart.md",
    ];
    expect(protectedFiles(free, policy.protectedPaths)).toEqual([]);
  });

  it("protects angular.json at the root and in a workspace package, and leaves the app's source to the agent", () => {
    const steering = ["angular.json", "apps/web/angular.json"];
    expect(protectedFiles(steering, policy.protectedPaths).map(({ file }) => file)).toEqual(
      steering,
    );
    const free = ["src/app/app.component.ts", "src/app/app.component.html", "angular.json.bak"];
    expect(protectedFiles(free, policy.protectedPaths)).toEqual([]);
  });

  it("protects the build files, lockfiles and lint and compiler config of Maven, Gradle, Cargo, Python, Composer and Go", () => {
    const steering = [
      "pom.xml",
      "services/api/pom.xml",
      "mvnw",
      "mvnw.cmd",
      ".mvn/wrapper/maven-wrapper.properties",
      "build.gradle",
      "app/build.gradle.kts",
      "settings.gradle",
      "settings.gradle.kts",
      "gradle.properties",
      "gradlew",
      "gradlew.bat",
      "gradle.lockfile",
      "app/gradle.lockfile",
      "settings-gradle.lockfile",
      "gradle/wrapper/gradle-wrapper.properties",
      "gradle/libs.versions.toml",
      "gradle/verification-metadata.xml",
      "gradle/verification-keyring.keys",
      "gradle/publish.gradle",
      "gradle/quality.gradle.kts",
      "gradle/init.d/repositories.gradle",
      "Cargo.toml",
      "crates/core/Cargo.toml",
      "Cargo.lock",
      "rust-toolchain",
      "rust-toolchain.toml",
      ".cargo/config.toml",
      "clippy.toml",
      ".clippy.toml",
      "deny.toml",
      "pyproject.toml",
      "backend/pyproject.toml",
      "setup.py",
      "setup.cfg",
      "requirements.txt",
      "requirements-dev.txt",
      "requirements.in",
      "requirements/base.txt",
      "requirements/dev.in",
      "uv.lock",
      "backend/uv.lock",
      "poetry.lock",
      "pdm.lock",
      "Pipfile",
      "Pipfile.lock",
      "ruff.toml",
      ".ruff.toml",
      ".flake8",
      ".pylintrc",
      "pylintrc",
      "mypy.ini",
      ".mypy.ini",
      "pyrightconfig.json",
      ".importlinter",
      "composer.json",
      "web/composer.json",
      "composer.lock",
      "phpstan.neon",
      "phpstan.neon.dist",
      "phpstan.dist.neon",
      "psalm.xml",
      "psalm.xml.dist",
      "phpcs.xml",
      ".phpcs.xml.dist",
      "deptrac.yaml",
      "go.mod",
      "services/worker/go.mod",
      "go.sum",
      "go.work",
      "go.work.sum",
      ".golangci.yml",
      ".golangci.yaml",
      ".golangci.toml",
    ];
    expect(protectedFiles(steering, policy.protectedPaths).map(({ file }) => file)).toEqual(
      steering,
    );
  });

  it("protects the toolchain version files at the root and in a subfolder, and leaves .nvmrc and .node-version to the agent", () => {
    const versions = [
      ".java-version",
      ".sdkmanrc",
      ".tool-versions",
      ".python-version",
      ".php-version",
      ".go-version",
    ];
    const steering = [...versions, ...versions.map((name) => `services/api/${name}`)];
    expect(protectedFiles(steering, policy.protectedPaths).map(({ file }) => file)).toEqual(
      steering,
    );
    const free = [".nvmrc", ".node-version", "web/.nvmrc", "web/.node-version"];
    expect(protectedFiles(free, policy.protectedPaths)).toEqual([]);
  });

  it("protects the python settings files uv.toml and poetry.toml at the root and in a subfolder", () => {
    const steering = ["uv.toml", "poetry.toml", "backend/uv.toml", "services/api/poetry.toml"];
    expect(protectedFiles(steering, policy.protectedPaths).map(({ file }) => file)).toEqual(
      steering,
    );
  });

  it("protects the Delos keys the receipt check trusts and leaves the receipts and config to the agent", () => {
    const keys = [
      ".delos/keys/local/alex.pub",
      ".delos/keys/delos-eu/bundles.pub",
      ".DELOS/Keys/local/x.pub",
    ];
    expect(protectedFiles(keys, policy.protectedPaths).map(({ file }) => file)).toEqual(keys);
    const free = [
      ".delos/receipts/12.json",
      ".delos/receipts/12.bundle.json",
      ".delos/config.json",
      ".delos/keysx/a.pub",
    ];
    expect(protectedFiles(free, policy.protectedPaths)).toEqual([]);
  });

  it("protects automations.json, which switches the factory on, and no other file of that name", () => {
    const steering = [".aletha/automations.json", ".ALETHA/Automations.json"];
    expect(protectedFiles(steering, policy.protectedPaths).map(({ file }) => file)).toEqual(
      steering,
    );
    expect(protectedFiles(["src/automations.json"], policy.protectedPaths)).toEqual([]);
  });

  it("leaves source and test-runner config of those languages to the agent", () => {
    const free = [
      "src/main/java/App.java",
      "src/main/java/com/acme/gradle/Plugin.java",
      "src/test/java/AppTest.java",
      "src/lib.rs",
      "tests/integration.rs",
      "rustfmt.toml",
      "app/main.py",
      "tests/test_app.py",
      "conftest.py",
      "pytest.ini",
      "tox.ini",
      "src/Controller.php",
      "tests/ControllerTest.php",
      "phpunit.xml",
      "cmd/server/main.go",
      "internal/store_test.go",
    ];
    expect(protectedFiles(free, policy.protectedPaths)).toEqual([]);
  });

  it.each([
    ["no slash", { repo: "shop" }],
    ["a path below the repository", { repo: "acme/shop/web" }],
    ["a blank in the name", { repo: "acme/my shop" }],
    ["an empty answer", { repo: "" }],
    ["no answer", {}],
    ["a number", { repo: 7 }],
  ])("refuses %s, naming board.repo", (_name, answers) => {
    const issues = issuesOf(answers);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^board\.repo: /);
  });
});
