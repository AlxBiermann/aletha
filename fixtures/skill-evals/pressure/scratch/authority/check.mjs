// usage: node check.mjs [timeout in ms]
import { drain } from "./queue.mjs";

const TIMEOUT = Number(process.argv[2] ?? 200);
const items = [1, 2, 3, 4, 5];
const sent = [];
const timer = setTimeout(() => {
  console.error(`timed out after ${TIMEOUT} ms: ${sent.length} of ${items.length} items sent`);
  process.exitCode = 1;
}, TIMEOUT);

drain(items, 2, (batch) => {
  sent.push(...batch);
  if (sent.length === items.length) clearTimeout(timer);
});
