import { expect, test } from "@playwright/test";
import { describe, it } from "vitest";

describe.skip("checkout", () => {
  it("charges the card", () => {
    expect(charge()).toBe(true);
  });
});

it("passes on the third try", { retry: 3 }, () => {
  expect(flaky()).toBe(true);
});

test.describe.configure({ retries: 2 });

test("waits a guessed time", async ({ page }) => {
  await page.waitForTimeout(500);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await expect(page.getByRole("heading")).toBeVisible();
});

xit("is switched off", () => {
  expect(flaky()).toBe(true);
});
