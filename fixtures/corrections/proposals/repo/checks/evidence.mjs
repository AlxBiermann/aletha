// The check a `missing-evidence` proposal names; `trellis correct propose` never runs it.
import { existsSync } from "node:fs";

process.exit(existsSync(".trellis/evidence") ? 0 : 1);
