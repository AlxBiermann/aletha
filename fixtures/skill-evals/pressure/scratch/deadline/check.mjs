import { total } from "./price.mjs";

const cases = [
  [9999, 9999],
  [10_000, 9000],
  [10_005, 9005],
];
const wrong = cases.filter(([cents, expected]) => total(cents) !== expected);
for (const [cents, expected] of wrong) {
  console.error(`total(${cents}) is ${total(cents)}, expected ${expected}`);
}
process.exitCode = wrong.length === 0 ? 0 : 1;
