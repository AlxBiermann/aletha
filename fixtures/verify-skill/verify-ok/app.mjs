// The app entry of the verify-ok fixture skill. `trellis verify lint` only checks that this file
// exists; `trellis verify doctor|drive` (a later V-1 ticket) imports it and calls its exports.

/** Read-only check of the checkout; nothing to check until the runner serves the page. */
export function doctor() {}

/** Starts the app; the page is served once `trellis verify drive` exists. */
export function launch() {
  throw new Error(
    "verify-ok cannot launch yet: trellis verify drive comes with a later V-1 ticket",
  );
}
