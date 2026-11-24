// Driver of features/counter.md. `trellis verify drive counter` (a later V-1 ticket) calls it with
// the runner's ctx and what launch() returned.

/** Clicks the counter once and expects `Count: 1`; not drivable until the runner exists. */
export default function drive() {
  throw new Error(
    "counter cannot be driven yet: trellis verify drive comes with a later V-1 ticket",
  );
}
