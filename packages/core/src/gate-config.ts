import { z } from "zod";

/** Where `trellis gate run` looks for its config, relative to the working directory. */
export const GATE_CONFIG_PATH = ".trellis/gate.json";

/** Non-blank text without a NUL byte, which no shell command or report line can carry. */
const text = z
  .string()
  .regex(/\S/, "must not be blank")
  .regex(/^[^\0]*$/, "must not contain a NUL byte");

const checkSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "expected a kebab-case id (a-z, 0-9, -)"),
  run: text,
  fix: text.optional(),
});

/** Schema of `.trellis/gate.json`, schema version 1: the checks `trellis gate run` runs. */
const gateConfigSchema = z
  .strictObject({
    schema: z.literal(1),
    checks: z.array(checkSchema).min(1, "must list at least one check"),
  })
  .superRefine((config, ctx) => {
    const firstIndex = new Map<string, number>();
    config.checks.forEach(({ id }, index) => {
      const earlier = firstIndex.get(id);
      if (earlier === undefined) {
        firstIndex.set(id, index);
        return;
      }
      const message = `duplicate id "${id}", also checks.${String(earlier)}.id`;
      ctx.addIssue({ code: "custom", path: ["checks", index, "id"], message });
    });
  });

export type GateConfig = z.infer<typeof gateConfigSchema>;
export type GateCheck = GateConfig["checks"][number];

/** Invalid gate config; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class GateConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "GateConfigError";
    this.issues = issues;
  }
}

/** Validates parsed JSON against the gate config schema; throws a `GateConfigError` naming each key path. */
export function parseGateConfig(input: unknown): GateConfig {
  const result = gateConfigSchema.safeParse(input);
  if (result.success) return result.data;
  throw new GateConfigError(
    result.error.issues.map(
      (issue) =>
        `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  );
}
