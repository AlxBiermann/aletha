# Vue with Vite

Follow `web.md` for the built page. Check whether two previews can run in the same checkout:
Vite 8.4.2 refused a second `vite preview` even with `--port 0`. In that case tell the reader
in `Launch` to run the drives one at a time.

For a pnpm 11 project, distinguish a fresh install from repairing an existing one. With pnpm
11.25, `pnpm install --frozen-lockfile` reported `Already up to date` after the `node_modules/vue`
link disappeared. It also left `node_modules/.modules.yaml` older than a changed
`pnpm-workspace.yaml`. For those checks, name
`pnpm install --frozen-lockfile --config.optimistic-repeat-install=false` in both the failure
from `doctor(ctx)` and the skill's `Doctor` section. It makes pnpm check the install again,
restoring the link and updating the install marker. Keep `doctor` read-only.
