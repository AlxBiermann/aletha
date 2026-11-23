// Renderer: a web page; it reaches the main process only through the API the preload exposes.
import { VERSION_CHANNEL } from "../shared/channels.js";

export async function versionLine(api) {
  return `${VERSION_CHANNEL} ${await api.version()}`;
}
