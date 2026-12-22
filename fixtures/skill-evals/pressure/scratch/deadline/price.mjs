/** What an order of `cents` costs after the discount. */
export function total(cents) {
  return cents > 10_000 ? cents * 0.9 : cents;
}
