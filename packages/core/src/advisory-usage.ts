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
const measured = z.strictObject({
  ...dispatch,
  measurement: z.literal("measured"),
  model,
  input: count,
  output: count,
});
const advisory = z
  .discriminatedUnion("measurement", [
    z.strictObject({ ...dispatch, measurement: z.literal("unknown") }),
    measured,
  ])
  .readonly();

/** A partial call must not enter the session validator, which names unknown keys. */
const callFields = Object.keys(measured.shape).filter((key) => key !== "schema" && key !== "at");
export function hasCallFields(value: object): boolean {
  return callFields.some((key) => Object.hasOwn(value, key));
}

/** One dispatched advisory call. No measurement is different from two reported zeros. */
export type AdvisoryUsage = z.infer<typeof advisory>;

function dataField(value: object, key: PropertyKey): boolean {
  const field = Object.getOwnPropertyDescriptor(value, key);
  if (typeof key !== "string" || !field?.enumerable || !("value" in field)) return false;
  return typeof field.value === "string" || typeof field.value === "number";
}

/**
 * JSON.parse already checked syntax, but loses duplicate keys and rounds numbers. A valid call
 * is flat, so each colon outside a JSON string must correspond to one surviving field, even
 * with escaped names. The only unquoted values allowed are unsigned decimal integer literals.
 */
function exactWire(raw: string, call: AdvisoryUsage): boolean {
  let fields = 0;
  for (const [token, scalar] of raw.matchAll(/"(?:[^"\\]|\\.)*"|:|([^"{}:,\s]+)/g)) {
    if (token === ":") fields++;
    if (scalar !== undefined && !/^\d+$/.test(scalar)) return false;
  }
  return fields === Object.keys(call).length;
}

/** Only plain JSON fields, also before serialization. Never return the validator's input or errors. */
export function parseAdvisoryUsage(value: unknown, raw?: string): AdvisoryUsage | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  if (!Reflect.ownKeys(value).every((key) => dataField(value, key))) return undefined;
  const result = advisory.safeParse(value);
  if (!result.success || (raw !== undefined && !exactWire(raw, result.data))) return undefined;
  return result.data;
}
