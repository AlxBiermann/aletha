import { expect, it, vi } from "vitest";

it.skipIf(process.platform === "win32")("reads a symlink", () => {
  expect(readLink("current")).toBe("v2");
});

it("waits on the condition, not on the clock", async () => {
  await expect.poll(() => queue.size()).toBe(0);
  await vi.waitFor(() => server.ready());
});

it("runs once", { retry: 0 }, () => {
  queue.skip();
  expect(queue.size()).toBe(0);
});
