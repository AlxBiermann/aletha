// The check a `missing-evidence` proposal names; `aletha correct propose` never runs it.
import { existsSync } from "node:fs";

process.exit(existsSync(".aletha/evidence") ? 0 : 1);
