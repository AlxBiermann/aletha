import type { Verifier } from "@aletha/core";
import { reference } from "./reference.ts";

/** The Next.js verifier (#273, #880): the generator's `references/next.md`. */
export const verifier: Verifier = { id: "next", reference };
