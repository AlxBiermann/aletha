// The preload script's API as a type: TypeScript erases this import, so it loads nothing in the
// page and crosses no process boundary.
import type { AppApi } from "../preload/api";

export async function versionText(api: AppApi): Promise<string> {
  return `version ${await api.version()}`;
}
