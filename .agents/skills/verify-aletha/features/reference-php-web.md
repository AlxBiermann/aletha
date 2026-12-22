---
covers:
  - "fixtures/reference/php-web/**"
last_verified: 2026-12-21
status: verified
---

# reference-php-web

## Sub-features

- Symfony serves the same `Aletha reference app` as the JavaScript fixtures, with a counter, todos,
  the empty-input alert and a `Dark mode` setting in `localStorage`. A controller renders the page
  with Twig; PHP's built-in server hands out `public/app.js` and `public/styles.css` itself.
- `GET /api/health` answers `200`, `application/json`, `{"ok":true}` from a controller.
- `src/Domain/` holds the health rule and a tested mirror of the page's todo rule (`app.js` enforces
  it; the server keeps no todos). `deptrac.yaml` keeps `App\Domain` from `App\Controller` and from
  Symfony and Twig. `psalm.xml` (error level 1), PHPMD, Psalm, deptrac and PHPUnit as development
  dependencies activate the PHP preset after `aletha init`. No JavaScript manifest or Aletha files.

## How to get to it (user POV)

In `fixtures/reference/php-web`, run `composer install --no-scripts`, then
`php -S 127.0.0.1:0 -t public`. PHP prints
`PHP 8.5.8 Development Server (http://127.0.0.1:<port>) started` with the free port it took. Open that
address, click `Count: 0`, submit `New todo` with Enter or `Add`, check `Dark mode` and reload. Only
the theme persists. `curl <address>/api/health` reads the Symfony route. Stop with Ctrl+C.
`node smoke.mjs` runs its own server, checks both responses without a browser and ends with
`smoke ok: php-web`.

## Driving it with the CLI harness

In a scratch copy of the repository (`node .agents/skills/verify-aletha/scripts/with-copy.mjs`), after
`composer install --no-scripts -d fixtures/reference/php-web` and with
`pnpm exec playwright install --only-shell --no-remove chromium` done once, run
`node .agents/skills/verify-aletha/scripts/drive.mjs reference-php-web`. The driver's doctor checks
`php`, `composer`, `vendor/autoload.php` and the four tools in `vendor/bin/` before starting
anything, and names `composer install --no-scripts`. The smoke reads the address from PHP's start
line. After the HTTP checks, `aletha drive web` opens the page in its own session. The driver checks
the heading, controls and `reference app ready` console message without errors or warnings; one click
raises `Count: 0` to `Count: 1`; an empty Add shows `Enter a todo first` without adding an item; Enter
adds `Buy milk` and clears the alert; Add appends `Walk dog`. The page turns from white to charcoal,
and the checked box and background survive `reload`, unlike the counter and todos. A second session
opens `/api/health` and reads `{"ok":true}` as the browser shows it. The driver closes each session,
checks the browser list and waits for PHP to exit.

In a fresh git copy, which holds what the smoke's requests made Symfony write (`var/cache/`,
`config/reference.php`), the driver runs this checkout's `init`, runs the printed baseline command (0
violations) and commits it as the base ref. The generated `phpunit`, `ratchet`, `ratchet-exec` (PHPMD
and Psalm) and `deptrac` rows pass. In `src/Domain/Probe.php`, a method with five parameters turns
`ratchet-exec` red with `PHPMD/CodeSizeRules/ExcessiveParameterList`, a method that returns a string
as `int` turns it red with `Psalm/InvalidReturnStatement`, and a reference to
`App\Controller\PageController` or to Symfony's `Response` turns `deptrac` red with
`App\Domain\Probe must not depend on` that class.

## Gotchas

- Install and drive in a scratch copy: the root `format` and `lint` read a `vendor/` and `var/` inside
  this checkout.
- The app runs with Symfony's `dev` environment and debug on, so a changed controller, route or
  template is live at the next request. The first request writes the compiled container to
  `var/cache/dev/`, `config/reference.php` and `config/schema.json`; the fixture's `.gitignore`
  names all three. The PHP preset skips the generated PHP (#1234), so the driver leaves it in the
  copy it runs `init` in: a baseline with 0 violations is the proof.
- No `symfony/flex` or `symfony/runtime`: both are Composer plugins, and the CI job installs without
  plugins, so `public/index.php` creates the kernel itself.
- `php -S` does not put its environment into `$_SERVER`, where Symfony reads `APP_CACHE_DIR`: the
  cache cannot be moved with that variable from outside. The tests set it in `$_SERVER`.
- PHPMD and Psalm load the project's autoloader, so their ratchet row is `ratchet-exec`; `ratchet`
  holds Aletha's own PHP rules, which skip the root's `vendor/` and what Symfony writes.
- `drive.mjs doctor` checks the driver contract without needing PHP. Clean proof replay checks `init`
  and the refusal without a toolchain, not the browser or the PHP tools.
