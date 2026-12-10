import type { Verifier } from "@aletha/core";
import { reference } from "./reference.ts";

/** The Electron verifier (#273, #882): the generator's `references/electron.md`. */
export const verifier: Verifier = { id: "electron", reference };
