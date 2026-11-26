// The app entry of the fixture skill the `level` driver commits into a temp repository. Nothing
// runs it: the signal `verified-features` only hashes it against the run record.
export function doctor() {}

export function launch() {
  return { url: "http://127.0.0.1:0/", stop() {} };
}
