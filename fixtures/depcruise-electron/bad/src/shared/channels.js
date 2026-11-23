// Shared code importing a Node.js module (electron-shared-no-node) and renderer code
// (electron-shared-no-process-code).
import { EOL } from "node:os";
import { TITLE } from "../renderer/view.js";

export const VERSION_CHANNEL = `app:version${EOL}${TITLE}`;
