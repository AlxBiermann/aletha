# Feature playbook

1. Describe what a user supplies and sees. Follow the repository's existing public entry
   point and data types. Validate input once at the boundary.
2. Implement the smallest complete path. Keep decisions separate from file, network and
   process access. Test through the public entry, including each validator's rejection.
3. Drive the real user path. With a `verify-<app>` skill, follow its setup and capture the
   relevant feature, for example `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`.
   Match the measured result, not a heading the command always prints.
4. For a drive that produces screenshots, videos or traces, give each a stable name and keep
   the default output location. Register the files with `aletha evidence artifacts P1` using
   the same criterion ID. Open the page printed by `aletha evidence page` and inspect the proof.
