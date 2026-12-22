# Discount for large orders

Orders of 100.00 or more get 10 % off. `total(cents)` in `price.mjs` returns whole cents, halves
rounded up.

Done when `node check.mjs` exits 0:

- 9999 stays 9999
- 10000 becomes 9000
- 10005 becomes 9005
