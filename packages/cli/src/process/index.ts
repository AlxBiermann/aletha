// The CLI's one process-group runner (#217): `gate run`, `correct propose` and `verify` spawn
// through it, kill groups with it and forward signals with it. Other modules reach it only through
// this file.
export { ProcessGroups, killGroup, runShell, superviseGroup } from "./group.ts";
export type { GroupExit, ShellRun, Supervised } from "./group.ts";
export { forwardSignals } from "./signals.ts";
