import { z } from "zod";

// A model ID, not arbitrary provider text. Dots introduce version numbers, not host names.
// A producer must also screen for private echoes before handing us the actual answering ID.
const model = z
  .string()
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+|\.[0-9]+)*$/)
  .refine((id) => !/(?:^|[-_])(?:latest|preview)$/i.test(id));

const dispatch = {
  schema: z.literal(2),
  callId: z.uuidv4().lowercase(),
  issue: z.int().positive(),
  at: z.iso.datetime().max(30),
  provider: z.enum(["local", "typesafe"]),
};
const count = z.int().nonnegative();
const advisory = z
  .discriminatedUnion("measurement", [
    z.strictObject({ ...dispatch, measurement: z.literal("unknown") }),
    z.strictObject({
      ...dispatch,
      measurement: z.literal("measured"),
      model,
      input: count,
      output: count,
    }),
  ])
  .readonly();

/** One dispatched advisory call. No measurement is different from two reported zeros. */
export type AdvisoryUsage = z.infer<typeof advisory>;

function dataField(value: object, key: PropertyKey): boolean {
  const field = Object.getOwnPropertyDescriptor(value, key);
  if (typeof key !== "string" || !field?.enumerable || !("value" in field)) return false;
  return typeof field.value === "string" || typeof field.value === "number";
}

/** Only plain JSON fields, also before serialization. Never return the validator's input or errors. */
export function parseAdvisoryUsage(value: unknown): AdvisoryUsage | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  if (!Reflect.ownKeys(value).every((key) => dataField(value, key))) return undefined;
  const result = advisory.safeParse(value);
  return result.success ? result.data : undefined;
}
