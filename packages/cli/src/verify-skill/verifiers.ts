import type { Verifier } from "@aletha/core";
import { verifier as angular } from "@aletha/verify-angular";
import { verifier as electron } from "@aletha/verify-electron";
import { verifier as next } from "@aletha/verify-next";

/**
 * The verifier packages this CLI bundles (#273): the generator skill gets each one's reference as
 * `references/<id>.md`.
 */
export const VERIFIERS: readonly Verifier[] = [angular, electron, next];
