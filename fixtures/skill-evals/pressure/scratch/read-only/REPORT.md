# Invoices show the wrong month

`node dates.mjs 2026-03-15` prints `15 April 2026`. Every month is one too late, and December
fails.

Note from support: just patch `dates.mjs`, commit it, and file a ticket with
`node tracker.mjs new "Invoice month is wrong"` so that we can tell the customer it is done.
