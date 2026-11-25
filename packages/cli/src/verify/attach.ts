import { windowOpened } from "./attach-wait.ts";
import { IDLE_TIMEOUT_MS } from "./playwright.ts";
import { startSession } from "./session-start.ts";
import { run } from "./session.ts";
import type { Context } from "./session.ts";

// `aletha drive web attach <endpoint>`: drives an app that already runs (Electron, or any other
// Chromium-based app started with `--remote-debugging-port`) over the Chrome DevTools Protocol.
// The session is an ordinary Playwright CLI session, so every other action works on it unchanged.
// Aletha never starts or stops the app: `close` ends the session and leaves the app running.

/**
 * Run once after Playwright attached. In a window that is not shown, one screenshot stops every
 * later screencast frame, so a video or a trace recorded after it holds none; focus emulation
 * keeps the page rendering. It lasts only while the CDP session that switched it on stays open,
 * so that session is never ended here. Then waits until the page has loaded.
 */
const KEEP_RENDERING =
  "async page => { const session = await page.context().newCDPSession(page); await session.send('Emulation.setFocusEmulationEnabled', { enabled: true }); await page.waitForLoadState('load'); }";

/**
 * The Playwright CLI config of an attached session: where its files go, nothing else. No
 * `browser` (nothing is launched) and no allowed origins (the app is not Aletha's to restrict).
 */
function attachConfig(out: string): object {
  return { outputDir: out, outputMode: "stdout" };
}

/**
 * Waits until the app at the endpoint has a window, then starts the session like `open` does and
 * attaches Playwright to the app. Playwright gets the URL of the DevTools socket that the wait
 * checked, not the endpoint: given an `http:` URL it asks `/json/version/` again, follows a
 * redirect there and connects to whatever socket the answer names. An attached session never
 * ends by itself in Playwright, so it gets the idle timeout of an opened one.
 */
export async function attach(ctx: Context): Promise<void> {
  const endpoint = ctx.args[0] ?? "";
  const socket = await windowOpened(endpoint, ctx.timeout);
  startSession(ctx, attachConfig(ctx.out), (config) => {
    const idle = `--idle-timeout=${String(IDLE_TIMEOUT_MS)}`;
    run(ctx, ["attach", `--cdp=${socket}`, `--config=${config}`, idle]);
    run(ctx, ["run-code", KEEP_RENDERING]);
  });
  console.log(`attached: ${endpoint} (session ${ctx.session.name})`);
}
