import type { Verifier } from "@aletha/core";

/**
 * The verifier packages this CLI bundles (#273): the generator skill gets each one's reference as
 * `references/<id>.md`. Empty until #880 adds `@aletha/verify-next`.
 */
export const VERIFIERS: readonly Verifier[] = [];
