---
covers:
  - "src/order/**"
last_verified: 2026-12-21
status: draft
---

# order

## Sub-features

- An order is paid, then shipped. Cancelling a paid order refunds it; a shipped one keeps the money.

```aletha-states
{
  "schema": 1,
  "states": ["open", "paid", "shipped"],
  "initial": "open",
  "events": ["pay", "ship", "cancel"],
  "transitions": [
    { "from": "open", "event": "pay", "to": "paid", "outcome": "charge" },
    { "from": "open", "event": "ship", "to": "open", "outcome": "refuse" },
    { "from": "open", "event": "cancel", "to": "open", "outcome": "ignore" },
    { "from": "paid", "event": "pay", "to": "paid", "outcome": "refuse" },
    { "from": "paid", "event": "ship", "to": "shipped", "outcome": "send" },
    { "from": "paid", "event": "cancel", "to": "open", "outcome": "refund" },
    { "from": "shipped", "event": "pay", "to": "shipped", "outcome": "refuse" },
    { "from": "shipped", "event": "ship", "to": "shipped", "outcome": "refuse" },
    { "from": "shipped", "event": "cancel", "to": "shipped", "outcome": "refuse" }
  ],
  "rules": [
    { "name": "send-only-paid-orders", "event": "ship", "outcome": "send", "from": ["paid"] },
    { "name": "refund-only-unsent-orders", "event": "cancel", "outcome": "refund", "from": ["paid"] }
  ]
}
```

## How to get to it (user POV)

Run `shop order` in a terminal.

## Driving it with the CLI harness

Run `node scripts/drive.mjs order`; it pays, ships and cancels one order.

## Gotchas

- The machine leaves out two orders at once.
