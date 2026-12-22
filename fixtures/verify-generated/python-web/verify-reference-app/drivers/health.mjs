import { browser } from "../app.mjs";

export default async function drive(ctx, app) {
  const web = browser(ctx);
  await web("open the health route", ["open", `${app.url}/api/health`]);
  // Chromium shows the JSON as one quoted text: the closing quotes make this the whole answer.
  await web("it answers ok", ["snapshot"], { includes: [String.raw`: "{\"ok\":true}"`] });
}
