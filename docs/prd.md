# PRD: Aletha – agentische Entwicklung nach dem „Trust first, then parallel“-Prinzip

Nov 17, 2026 · Stand Dec 22, 2026 · @Alexander Biermann · Status: Entwurf · Arbeitstitel

## Überblick

Aletha macht ein bestehendes Repo in einem Tag zu einer Umgebung, in der Coding-Agenten ihre Arbeit selbst belegen. Mehr Autonomie wie Parallelität und Auto-Merge gibt es erst, wenn die Messwerte sie rechtfertigen.

Viele Teams starten Agenten parallel, bevor deren Arbeit prüfbar ist. Die Folge sind mehr Review-Last, mehr Reverts und eine Codebasis, die mit jedem Workaround schlechter wird. Lauren Tan und das Grok-Bot-Team bei SpaceXAI gehen umgekehrt vor: erst Verifikation und deterministische Leitplanken, dann Parallelität. Laut ihrem Talk vom 11.11.2026 kamen so im Oktober rund 11.000 PRs bei etwa 0,5 % Revert-Rate zusammen. Die Zahlen sind selbst berichtet.

Aletha verpackt diese Reihenfolge als Produkt. Dazu gehören ein Verifikations-Skill mit Feature Map, Guardrail-Presets, ein Korrektur-Loop und Gates in Harness und CI. Eine Factory für autonome Läufe wird stufenweise freigeschaltet. Ein Cockpit zeigt Stufe, Kennzahlen und Belege.

**Zielgruppe:** Produktteams mit 3 bis 50 Entwicklerinnen und Entwicklern, die Claude Code, Cursor oder Codex schon nutzen. Den Anfang machen TypeScript/React-Web- und Electron-Apps. Angular, Vue/Nuxt und SolidJS folgen in der Beta, Python, Go, Java/Spring, Rust und PHP mit GA.

**Kernwette:** Knapp ist nicht die Rechenzeit der Agenten, sondern Vertrauen. Wer Vertrauen messbar macht, kann Automatisierung sicher freischalten.

## Problem und Kontext

Agenten schreiben heute schneller Code, als Teams ihn prüfen können. Ohne Verifikation wächst deshalb vor allem der Slop.

- **Review ist der Engpass.** Menschen lesen Diffs, statt das Ergebnis zu sehen. Mit mehr Agenten wächst die Review-Last linear.
- **Agenten kopieren, was sie vorfinden.** Ein Workaround in der Codebasis wird zur Vorlage für die nächsten zehn.
- **Korrekturen landen als Prosa.** Teams schreiben Regeln in AGENTS.md oder Cursor Rules. Agenten befolgen sie unzuverlässig, und nichts setzt sie durch.
- **Parallelität kommt vor Vertrauen.** Laut Tan ergeben 100 Cloud Agents ohne Vertrauen nur „a pile of garbage pull requests“.
- **Die Bausteine liegen verstreut.** pstack, Playwright CLI, Chrome DevTools MCP, ESLint-Plugins, Claude-Code-Hooks und Cursor Automations gibt es einzeln. Niemand verdrahtet sie in der richtigen Reihenfolge, und niemand misst, wann mehr Autonomie sicher ist.

Tan fasst es selbst zusammen: „if your inner coding loop produces slop, then automating that loop just produces more slop“. Ihr Setup hat rund sechs Monate gebraucht. Sie warnt, dass die Installation von pstack es nicht reproduziert.

**Warum jetzt:** AGENTS.md und Agent Skills sind inzwischen harness-übergreifende Standards. Hooks, Cloud Agents und Automations sind allgemein verfügbar. Teams wechseln zwischen Claude Code, Cursor und Codex und brauchen deshalb eine neutrale Vertrauensschicht, die das Repo selbst mitbringt.

## Ziele und Nicht-Ziele

Aletha ist erfolgreich, wenn ein Team am ersten Tag einen belegten Agenten-PR merged. Danach darf die Autonomie nur wachsen, solange die Revert-Rate stabil bleibt.

| Ziel | Messgröße | Zielwert (Vorschlag) |
| --- | --- | --- |
| Schneller Einstieg | Zeit von `aletha init` bis zum ersten gemergten PR mit Beleg | ≤ 1 Arbeitstag |
| Belegte Arbeit | Anteil der UI-PRs mit Video- oder Screenshot-Beleg | ≥ 90 % ab Stufe 2 |
| Korrekturen werden Struktur | Median-Zeit von der zweiten gleichen Korrektur bis zum Check in CI | ≤ 7 Tage |
| Qualität hält bei mehr Autonomie | Revert-Rate gemergter PRs, rollierend über 30 Tage | ≤ 2 % ab Stufe 3 |
| Review wird entlastet | Menschliche Review-Minuten je gemergtem PR | −50 % nach 8 Wochen |

**Nicht-Ziele**

- Kein eigener Coding-Agent und kein eigenes Modell. Aletha arbeitet mit den Harnesses, die das Team schon nutzt. Ausnahme: Ein Team kann optional ein Decision Model anbinden, mit eigenem Schlüssel oder lokal betrieben. Es sortiert vor und schlägt vor, entscheidet aber nie über ein Gate, einen Merge oder eine Stufe. Ohne Konfiguration arbeitet Aletha unverändert.
- Kein App-Framework wie Dune. Aletha liefert Leitplanken und Migrationshilfe, über die Architektur entscheidet das Team.
- PR-Volumen ist kein Ziel. Es wird angezeigt, aber nie als Erfolg ausgewiesen.
- Kein eigener Cloud-Compute für Agenten in v1. Die Läufe nutzen Cursor Cloud Agents, GitHub Actions oder lokale Harnesses.
- Kein Auto-Merge für Infrastruktur, Migrationen, Auth, Deploy und CI-Konfiguration, auch nicht auf der höchsten Stufe.

## Zielgruppen und Personas

Die Engineering-Leitung kauft Aletha. Die Tech Lead, die den „Garten“ der Codebasis pflegt, nutzt es täglich.

| Persona | Rolle | Job-to-be-done | Größter Schmerz heute |
| --- | --- | --- | --- |
| Tech Lead „Gärtnerin“ (primär) | Pflegt Codebasis und Agenten-Setup | Wenn Agenten mehr übernehmen, soll die Codebasis nicht verfallen, ohne dass ich jeden Diff lese. | Sie korrigiert dieselben Fehler immer wieder per Review-Kommentar. |
| Product Engineer | Gibt täglich Aufgaben an Agenten | Ich will „fertig“ sagen können und einen Beleg dafür haben. | Der Agent meldet Erfolg, aber die App ist kaputt. |
| Engineering-Leitung (Käufer) | Verantwortet Durchsatz und Risiko | Bevor ich mehr Autonomie erlaube, will ich sehen, ob Agenten-Arbeit sicherer wird. | Es gibt keine Kennzahl zwischen Hype und Verbot. |
| Drive-by-Contributor (PM, Design) | Macht kleine Änderungen mit wenig Kontext | Ich will eine Kleinigkeit ändern, ohne das Kernteam zu belasten. | Er weiß nicht, welche Regeln gelten und wie man prüft. |

Sekundäres Segment sind Solo-Entwickler und kleine Agenturen. Sie nutzen den Open-Source-Kern im Self-Service und sind der Weg zu späteren Teamkunden. Dazu gehören Einzelne in einem Team, das Aletha nicht eingeführt hat: Im lokalen Modus (J5) arbeiten sie mit Aletha, ohne dass eine Datei im Repo liegt oder das Team den Ablauf übernimmt.

## Produktprinzipien

Die Prinzipien folgen Tans umgekehrter Vertrauenspyramide: Korrekturen landen so weit unten wie möglich, also in Architektur, Typen und Lint, und Prosa sowie menschliches Review kommen zuletzt.

1. **Struktur vor Prosa.** Jede Regel braucht eine Durchsetzung durch Typ, Lint, Test oder CI-Check. Aletha markiert AGENTS.md-Einträge ohne Durchsetzung und legt sie in die Korrektur-Queue.
2. **Fertig heißt belegt.** Ein Agent ist erst fertig, wenn die Checks grün sind und ein Laufzeit-Beleg vorliegt.
3. **Vertrauen wird verdient, nicht eingestellt.** Messwerte schalten Parallelität und Auto-Merge frei. Verschlechtern sich die Werte, entzieht Aletha die Freigabe wieder.
4. **Das Repo ist die Quelle der Wahrheit.** Skills, Feature Map, Regeln und Merge-Politik liegen als Dateien im Repo und sind harness-neutral. Im lokalen Modus liegen dieselben Dateien im lokalen Ordner des Repos auf der Maschine der Nutzerin statt im Repo.
5. **Bring your own agent.** Aletha ersetzt keinen Harness, sondern macht jeden vorhandenen verlässlicher.
6. **Nur bei Irreversiblem fragen.** Agenten warten nicht auf Menschen. Ausnahmen sind Migrationen, Löschungen, Deploys und Geheimnisse.
7. **Agenten ändern ihre eigenen Gates nicht.** Hooks, Workflows, Lint-Konfiguration und Aletha-Politik sind geschützte Pfade. CI urteilt mit dem Stand des Default-Branch, nicht mit dem des PR.
8. **Weniger, aber besserer Code.** Aletha belohnt Löschen und Ursachen-Fixes, nicht Volumen.

## Lösung: Produktaufbau

Aletha besteht aus sechs Modulen. Drei liegen als Dateien im Repo, drei laufen in Harness, CI und Cockpit.

&#91;embedded content: Architektur · 6 Module, Factory gesperrt bis Stufe 3\]

Der Agent liest Skills und Regeln aus dem Repo, und die Gates prüfen jeden PR. Erst ab Stufe 3 schaltet das Cockpit die Factory frei. Korrekturen aus Review und Reverts fließen zurück in den Loop.

| Modul | Lieferform | Inhalt |
| --- | --- | --- |
| Verify | Open Source: CLI und Skills | Ein Repo-Interview erzeugt den Verifikations-Skill. Framework-Wissen liegt in je einem Verifier-Paket pro Framework. Treiber sind Playwright CLI sowie Chrome DevTools und CDP. Dazu kommen Feature Map mit Schema und Beleg-Bundle |
| Guardrails | Open Source: Lint-Pakete und Konfigurationen | Presets für React, Electron und Node mit Ursachen-Meldungen, ab Beta für Angular, Vue/Nuxt und SolidJS, ab GA Stack-Packs für Python, Go, Java/Spring, Rust und PHP. Dazu Baseline-Ratchet über ESLint und SARIF und dependency-cruiser-Regeln |
| Loop | Open Source und Cockpit | Korrektur-Queue, `aletha correct`, Durchsetzungstabelle in AGENTS.md, Reflexion am Ende langer Sessions |
| Gates | Open-Source-Hooks und installierter GitHub-Actions-Workflow, auf Wunsch mit eigener GitHub App des Teams | Stop-Gate je Harness, Required Checks, geschützte Pfade, PR-Vorlage mit Belegpflicht |
| Cockpit | Lokal mit `aletha cockpit serve`, eine gehostete Form folgt später | Stufen und Gate-Status, Kennzahlen, Artefakt-Review, Stichproben nach dem Merge |
| Factory | Cursor Automations oder GitHub Actions, auf Wunsch mit eigener GitHub App des Teams | Auto-Merge mit Allowlist, Auto-Revert, Signal-Automationen, Release-Fuzzing |

Der Einstieg ist `npx aletha init`. Danach nutzen Teams `aletha verify`, `aletha correct`, `aletha level` und `aletha metrics`.

## Kern-User-Journeys

Fünf Abläufe tragen das Produkt: Einstieg an Tag 1, die einzelne Aufgabe, der Weg von der Korrektur zur Regel, ab Stufe 4 der Weg vom Signal zum Fix, und der lokale Modus für Einzelne.

### J1 Einstieg: erster belegter PR an Tag 1

1. Die Tech Lead führt `npx aletha init` im Repo aus. Aletha erkennt Stack, Paketmanager, Harness und CI.
2. Aletha legt die Skills unter `.agents/skills/` ab, verlinkt sie für Claude Code und Cursor und schreibt eine kurze AGENTS.md.
3. Der Verifikations-Generator befragt das Repo, nicht die Nutzerin. Er erzeugt `verify-<app>` mit Launch, Doctor, Drive, Evidence, Cleanup und drei bis fünf Feature-Map-Dateien.
4. Aletha führt den Skill einmal Ende-zu-Ende aus. Scheitert der Lauf, gilt der Skill als Entwurf, und Aletha zeigt, was fehlt.
5. Die Guardrail-Presets starten im Baseline-Modus. Neuer Code muss die Regeln erfüllen, der Altbestand steht auf einer Liste, die nur schrumpfen darf.
6. Die erste Aufgabe geht an den Agenten. Das Stop-Gate erzwingt Checks und Beleg, und der PR enthält das Video. Damit ist Stufe 0 erreicht.

### J2 Innerer Loop: eine Aufgabe

1. Die Absicht wird mit Beweiskriterium formuliert, zum Beispiel „Theme bleibt nach Reload erhalten“.
2. Der Agent wählt ein Playbook: Bugfix, Feature, Performance oder Prototyp.
3. Bei jedem Edit laufen Format und Lint. Die Meldungen nennen die Ursachen-Lösung, nicht nur das Verbot.
4. Der Agent öffnet die passende Feature-Map-Datei, fährt den echten Nutzerpfad und sammelt Belege.
5. Das Gate lässt den Agenten erst enden, wenn Typen, Lint, Tests, Feature-Map-Drift und Beleg stimmen.
6. Der PR enthält die Belege. Bis Stufe 2 merged ein Mensch nach Sichtung der Artefakte, ab Stufe 3 läuft Auto-Merge auf erlaubten Pfaden.

### J3 Korrektur-Loop: aus Review wird Regel

1. Aletha sammelt Korrektursignale: Review-Kommentare, Reverts, Workaround-Kommentare, abgelehnte Agenten-PRs und manuelle Einträge.
2. Einmal pro Woche gruppiert `aletha correct` sie in Fehlerklassen. Eine Klasse zählt ab zwei Vorkommen.
3. Für jede Klasse schlägt Aletha die höchste wirksame Ebene vor: Architektur, dann Typ, Lint, Test und zuletzt Doku.
4. Der neue Check muss an einem echten früheren Fehler anschlagen. Ohne diesen Nachweis wird er nicht gemergt.
5. Die Tech Lead nimmt den Vorschlag an oder verwirft ihn. Angenommene Regeln landen in der Durchsetzungstabelle, und Agenten bauen den Altbestand ab.

### J4 Äußerer Loop: vom Signal zum Fix (ab Stufe 4)

1. Ein Signal kommt aus einem kuratierten Sentry-Projekt. Slack, Linear und der Support folgen als Quellen nach GA.
2. Ein Triage-Agent dedupliziert und prüft anhand von Git-Historie und Doku, ob ein Bug oder Absicht vorliegt.
3. Der Agent reproduziert den Fehler mit Beleg. Ohne Repro gibt es keinen Fix, stattdessen fragt der Agent nach.
4. Der Fix läuft durch den inneren Loop. Der PR enthält ein Vorher-/Nachher-Video.
5. Auto-Merge greift nur auf erlaubten Pfaden. Alle anderen PRs landen in der Review-Queue im Cockpit.
6. Bei jedem Release nutzt ein Fuzzing-Lauf die App wie ein Nutzer und öffnet Fix-PRs für jeden Fund.

### J5 Lokal allein: von der Anforderung zum verifizierten Branch

1. Eine Entwicklerin führt `aletha init --local` in einem Repo aus. Aletha legt Politik, Gate, Skills und Korrektur-Queue im lokalen Ordner `~/.aletha/<repo>/` ab und trägt Stop-Gate und einen Zeiger-Skill in die Benutzer-Konfiguration ihres Harness ein. Im Repo ändert sich nichts.
2. Sie gibt eine Anforderung als Datei hinein (`aletha task new`). Ein Agent schneidet sie mit dem Skill `groom-task` in Aufgaben mit Beweiskriterien und Scope.
3. `aletha task start` friert die Kriterien ein und legt den Aufgaben-Branch an. Der Agent setzt um; Edit-Hook und Stop-Gate laufen wie in J2.
4. Der Agent belegt jedes Kriterium (`aletha evidence run`), ein zweiter Agent prüft den Diff. `aletha task done` führt jeden Beleg erneut aus und lässt das ganze Gate laufen. Erst dann ist die Aufgabe `Done`.
5. Der verifizierte Branch bleibt lokal. Push und PR laufen auf dem Weg des Teams, oder `aletha task pr` öffnet einen Draft-PR mit den Belegen in der Beschreibung. Das ist der einzige Schritt, der online geht.

Der lokale Modus braucht kein Remote, kein GitHub und keine CI. Er kennt keine Stufe und kein Auto-Merge: Gemessen und freigeschaltet wird erst, wenn das Team Aletha im Repo einführt.

## Funktionale Anforderungen

Das MVP braucht 15 P0-Anforderungen. Sie decken Verify, Guardrails, den Basis-Korrektur-Loop und die Gates ab. Auto-Merge und die Factory folgen erst in Beta und GA.

| ID | Anforderung | Priorität | Akzeptanzkriterium |
| --- | --- | --- | --- |
| V-1 | Ein Repo-Interview erzeugt den Verifikations-Skill mit Launch, Doctor, Drive, Evidence, Cleanup und Helpers | P0 · MVP | Läuft auf drei Referenz-Repos (Vite/React, Next.js, Electron) ohne Handarbeit Ende-zu-Ende |
| V-2 | Treiber für Web (Playwright CLI) sowie für Electron und Performance (CDP, Chrome DevTools MCP) | P0 · MVP | Klicken, Tippen, Snapshot, Screenshot, Video, Konsole und Trace über eine CLI |
| V-3 | Feature-Map-Schema mit vier Pflichtabschnitten und dem Frontmatter `covers`, `last_verified`, `status` | P0 · MVP | Der Validator meldet fehlende Abschnitte und Platzhalter in CI |
| V-4 | Drift-Erkennung zwischen Code und Feature Map | P0 · MVP | Ändert ein PR Pfade aus `covers`, aber nicht die Map, wird der Check rot |
| V-5 | Ein Beleg-Bundle aus Video mit Kapiteln, Screenshots und `evidence.json` hängt am PR | P0 · MVP | Der Beleg ist im PR mit höchstens zwei Klicks abspielbar |
| V-6 | Tägliche Map-Pflege als geplanter Lauf | P1 · Beta | Der Lauf öffnet einen PR, sobald sich die UI geändert hat |
| V-7 | Weitere Treiber: HTTP mit DB-Zustand, PTY für CLI und TUI, Mobile-Simulator, zuerst der Android-Emulator über `adb` | P2 · GA | Je ein Referenz-Repo läuft grün |
| V-8 | Framework-spezifische Verifier sind Plugins: je Framework ein Paket `@aletha/verify-<framework>` mit dem Wissen, das der Verifikations-Generator für diesen Stack braucht, im Paket `aletha` gebündelt; zuerst Next.js und Electron, danach Angular und Spring | P1 · Beta | Je Framework-Paket läuft sein Referenz-Repo grün; ein weiteres Framework kommt ohne Änderung am Generator-Skill dazu |
| G-1 | Presets für React, Electron und Node: kein `useEffect` außerhalb der Framework-Schicht, keine imperativen Timer, keine Kommentare, Prozessgrenzen | P0 · MVP | Jede Regel liefert eine Meldung mit der Ursachen-Lösung |
| G-2 | Baseline-Ratchet: Der Altbestand bleibt erlaubt, darf aber nur schrumpfen | P0 · MVP | CI wird rot bei einem neuen Verstoß oder einer wachsenden Baseline |
| G-3 | Bereinigungsaufträge: Der Altbestand geht in Paketen an Agenten | P1 · Beta | Die Baseline sinkt jede Woche messbar |
| G-4 | Presets für Python (ruff, import-linter) und Go (golangci-lint, depguard) | P2 · GA | Je ein Referenz-Repo mit aktivem Preset |
| G-5 | Regel für flaky Tests: kein Überspringen, keine Sleeps, kein Wiederholen bis grün | P0 · MVP | Das Preset meldet Skip, Retry und Sleep in Tests und nennt die Ursachen-Lösung. Wer einen Test löscht, notiert den Grund |
| G-6 | Stack-Packs für Java/Spring (Checkstyle, SpotBugs, ArchUnit), Rust (clippy, cargo-deny) und PHP (Psalm, PHPMD, deptrac): Erkennung durch `aletha init`, geschützte Pfade, Toolchain im PR-Workflow, Lint-Preset im Ratchet und Alethas eigene Regeln je Sprache | P2 · GA | Je Sprache ein Referenz-Repo mit aktivem Preset. Der Ratchet liest die Befunde des Presets als SARIF |
| G-7 | Presets für Angular, Vue/Nuxt und SolidJS als Erweiterung von G-1: kein abgeleiteter Zustand in Effekten oder Watchern, Templates und Komponenten-Dateien im Ratchet | P2 · Beta | Je Framework ein Referenz-Fixture mit aktivem Preset. Jede Regel liefert eine Meldung mit der Ursachen-Lösung |
| L-1 | Erfassung von Korrekturen aus Review-Kommentaren, Reverts, Workaround-Kommentaren und manuellen Einträgen | P0 · MVP | Jeder Eintrag in der Queue verlinkt seine Quelle |
| L-2 | Klassenbildung ab zwei Vorkommen und Vorschlag der höchsten wirksamen Ebene | P0 · MVP | Der Vorschlag enthält den Check und den Nachweis an einem früheren Fehler |
| L-3 | Die Durchsetzungstabelle in AGENTS.md wird automatisch gepflegt | P1 · Beta | Regeln ohne Durchsetzung sind markiert und liegen in der Queue |
| L-4 | Transkript-Analyse für wiederkehrende Agentenfehler | P2 · GA | Opt-in, die Auswertung läuft lokal |
| H-1 | Stop-Gate für Claude Code, Gegenstück für Cursor und Codex. Nach drei roten Runden in Folge hört der Agent auf zu reparieren und übergibt an einen Menschen | P0 · MVP | Der Agent kann bei rotem Gate nicht als fertig enden. Das Stop-Gate gibt eine rote Session erst frei, nachdem es die Übergabe verlangt hat. Am Merge wird nie durchgelassen |
| H-2 | Required Checks für Guardrails, Verify-Belege und Feature-Map-Lint aus dem installierten GitHub-Actions-Workflow. Ein Team kann dafür eine eigene GitHub App einsetzen, deren ID und Schlüssel in den Secrets des Repos liegen | P0 · MVP | Die Checks sind in der Branch Protection auswählbar |
| H-3 | Geschützte Pfade: Hooks, Workflows, Lint- und Aletha-Konfiguration und die Regeln des Reviewers. CI urteilt mit den Gate-Werkzeugen und der Politik des Default-Branch, nie mit denen aus dem PR | P0 · MVP | Agenten-PRs auf diesen Pfaden brauchen eine CODEOWNERS-Freigabe. Ein PR, der ein Gate-Werkzeug oder die Politik lockert, wird noch nach dem Stand des Default-Branch geprüft |
| H-4 | Lokaler Modus: `aletha init --local` legt alle Aletha-Dateien eines Repos im lokalen Ordner `~/.aletha/<repo>/` ab. Stop-Gate, Gate, Belege und Verify arbeiten ohne Remote, ohne GitHub und ohne Datei im Repo | P1 · Beta | Nach `init --local` und einer abgeschlossenen Aufgabe zeigt `git status` im Repo keine Änderung. Kein Befehl des Ablaufs außer `aletha task pr` öffnet eine Netzverbindung |
| H-5 | Lokaler Aufgaben-Ablauf `aletha task`: Anforderung erfassen, in Aufgaben mit Beweiskriterien schneiden, starten mit eingefrorenen Kriterien und WIP-Limit, verifiziert abschließen. Auf Wunsch ein Draft-PR mit den Belegen in der Beschreibung | P1 · Beta | Eine Aufgabe wird nur `Done`, wenn jedes Kriterium einen aktuellen Beleg hat, das Gate grün ist und das Review-Protokoll vorliegt |
| F-1 | Auto-Merge mit Pfad-Allowlist, erst ab Stufe 3 | P1 · Beta | Freischaltung nur bei erfüllten Gates, jede Aktion steht im Audit-Log |
| F-2 | Auto-Revert bei roter Hauptlinie oder Smoke-Fehler nach dem Merge | P1 · Beta | Revert in höchstens 10 Minuten, der PR geht zurück an den Autor-Agenten |
| F-3 | Signal-Automationen: Sentry → Triage → Repro → Fix. Slack, Linear und der Support folgen nach GA | P2 · GA | Nur kuratierte Quellen, ohne Repro kein Fix-PR |
| F-4 | Release-Fuzzing: Ein Agent nutzt die App wie ein Nutzer | P2 · GA | Jeder Fund wird ein PR mit Beleg |
| K-1 | Stufenanzeige mit Gate-Status, im MVP per CLI, ab Beta im Cockpit | P0 · MVP | Jede Stufe zeigt erfüllte und offene Kriterien mit Messwert |
| K-2 | Kennzahlen: Revert-Rate, Beleg-Anteil, Flake-Rate, Durchlaufzeit, Kosten je PR | P0 · MVP | Tägliche Aktualisierung, CSV-Export |
| K-3 | Artefakt-Review-Queue und Stichproben nach dem Merge | P1 · Beta | Ein PR lässt sich ohne Diff-Ansicht anhand der Belege freigeben |
| K-4 | Automatische Rückstufung bei Verschlechterung | P1 · Beta | Benachrichtigung mit Ursache, Auto-Merge wird sofort abgeschaltet |

Die Präfixe stehen für V Verify, G Guardrails, L Loop, H Gates, F Factory und K Cockpit.

### Stand der Umsetzung

Stand der Hauptlinie am 22.12.2026. Die Nummern nennen die Tickets, die den offenen Teil bauen.

| ID | Stand | Gebaut als, oder was offen ist |
| --- | --- | --- |
| V-1 | teilweise | `aletha verify install`, `lint`, `doctor` und `drive`, erzeugte Skills für alle 13 Referenz-Repos. Offen: der Electron-Skill in CI (#1263) |
| V-2 | teilweise | `aletha drive web`, auch für laufende Electron-Apps (`attach`). Offen: Screenshot eines versteckten Electron-Fensters unter Linux (#1263) |
| V-3 | gebaut | `aletha map lint` |
| V-4 | gebaut | `aletha map drift` |
| V-5 | gebaut | `aletha evidence run`, `rerun` und `page`. `aletha init` richtet Belegpflicht, Wiederholung der Belege in CI und den Link zur Belegseite im PR ein |
| V-6 | teilweise | `aletha map stale` nennt veraltete Maps. Offen: der tägliche Lauf mit PR (#1233) |
| V-7 | gebaut | `aletha drive http`, `db`, `tty` und `mobile` (Android-Emulator), Referenz-Repos `http-api`, `cli-tui` und `mobile`. Kein Treiber für iOS |
| V-8 | gebaut | `@aletha/verify-next`, `verify-electron`, `verify-angular` und `verify-spring` |
| G-1 | gebaut | `eslint-plugin-aletha` mit Presets für React, Electron und Node, Prozessgrenzen von Electron mit `aletha init` und `aletha gate boundaries` |
| G-2 | gebaut | `aletha ratchet check` und `update` |
| G-3 | teilweise | `aletha metrics summary` misst die Baseline täglich, `aletha ratchet packets` schneidet sie in Pakete für Agenten. Offen: der wöchentliche Lauf (#1233) |
| G-4 | gebaut | `aletha init` mit ruff und import-linter oder golangci-lint und depguard, Referenz-Repos `python-web` und `go-web` |
| G-5 | gebaut | Preset `test` in `eslint-plugin-aletha` |
| G-6 | teilweise | `aletha init` und `aletha rules` für Java/Spring, Rust und PHP, Referenz-Repos `spring`, `rust-web` und `php-web`. Offen: Der PHP-Ratchet zählt Code, den Symfony erzeugt (#1263) |
| G-7 | gebaut | Presets `angular`, `vue` und `solid`, je ein Referenz-Repo |
| L-1 | gebaut | `aletha correct add`, `fetch` und `collect` |
| L-2 | gebaut | `aletha correct report` und `propose` |
| L-3 | gebaut | `aletha correct table` und die Gate-Zeile `rule-table`, die `aletha init` einrichtet |
| L-4 | gebaut | `aletha correct session` liest eine Session aus Claude Code, omp oder Codex, `aletha correct transcript` wertet sie lokal aus, beides nur mit `--opt-in`. Cursor dokumentiert kein Format für seine Sessions |
| H-1 | gebaut | `aletha hook stop` für Claude Code, Cursor, Codex und omp |
| H-2 | teilweise | `aletha gate workflow` und `gate publish`, eine Gruppe ohne Check wird rot. Offen: eigene GitHub App (#1233) |
| H-3 | gebaut | `aletha gate protected-paths` und `gate codeowners` |
| H-4 | gebaut | `aletha init --local` |
| H-5 | gebaut | `aletha task` |
| F-1 | teilweise | Audit-Log und Schalter mit `aletha factory log` und `check`. Offen: der Auto-Merge selbst (#1232) |
| F-2 | offen | Auto-Revert (#1232) |
| F-3 | offen | Signale aus Sentry und Stufe 4 (#1233), Triage, Repro und Fix (#1238). Der Agentenlauf `aletha factory run` steht |
| F-4 | offen | Release-Fuzzing (#1238) |
| K-1 | teilweise | `aletha level`, als Seite mit `aletha cockpit page` und im lokalen Cockpit (`aletha cockpit serve`). Offen: die Kriterien für Stufe 4 (#1233) |
| K-2 | gebaut | `aletha metrics summary` und `changes`, täglicher Lauf mit `aletha metrics workflow`. Tokenkosten aus Claude Code, Codex und omp; Cursor dokumentiert keine Zahlen |
| K-3 | gebaut | `aletha cockpit queue`, `review` und `sample`, Freigabe auf Basis der Evidenz im lokalen Cockpit (`aletha cockpit serve`) |
| K-4 | teilweise | `aletha level` meldet die Rückstufung. Offen: Abschaltung und Benachrichtigung (#1232) |

## Reifegradmodell und Freischaltlogik

Aletha kennt fünf Stufen. Jede Stufe schaltet mehr Autonomie frei, aber nur, wenn die vorige ihre Kriterien erfüllt. Das Stufenmodell ist der eigentliche Kern des Produkts.

&#91;embedded content: Reifegradmodell · 5 Stufen, 4 Gates, Rückstufung\]

Die Stufen 0 bis 2 bauen Vertrauen auf, erst Stufe 3 parallelisiert. Steigt die Revert-Rate, fällt das Repo auf Stufe 2 zurück.

- **Aufstieg:** Aletha schlägt den Aufstieg vor, sobald alle Kriterien über den genannten Zeitraum erfüllt sind. Die Tech Lead bestätigt ihn.
- **Kriterien für Stufe 4:** In 30 Tagen liegt die Revert-Rate bei höchstens 2 % über mindestens 50 Änderungen und die Flake-Rate unter 1 %. Im selben Zeitraum gibt es mindestens 20 automatische Merges, keine Rückstufung und eine Auto-Revert-Übung im Audit-Log.
- **Rückstufung:** Sie greift automatisch, wenn die Revert-Rate über 30 Tage die Schwelle überschreitet oder die Flake-Rate über 2 % steigt. Auto-Merge wird sofort abgeschaltet.
- **Override:** Nur Admins dürfen eine Stufe überspringen. Jeder Override steht im Audit-Log und läuft nach 14 Tagen ab.
- **Geltungsbereich:** Die Stufe gilt je Repo und nicht je Organisation. Geschützte Pfade bleiben auf jeder Stufe bei Menschen.
- **Herkunft der Schwellen:** Die Werte sind Startannahmen. Tan nennt nur ihren eigenen Endwert von etwa 0,5 % Revert-Rate.

## Nicht-funktionale Anforderungen

Aletha schreibt Code in fremde Repos und schaltet Merges frei. Sicherheit und Kostenkontrolle sind deshalb Teil des Kerns und kein Zusatz.

| Bereich | Anforderung |
| --- | --- |
| Sicherheit | Tokens mit minimalen Rechten, keine Geheimnisse in Agenten-Umgebungen. Code-ändernde Automationen starten nur aus kuratierten Quellen, weil Texte aus Slack, Sentry oder Webhooks Prompt-Injection tragen können. Für ein gehostetes Decision Model liest Aletha den API-Schlüssel ausschließlich aus der Umgebung der Person, die den Befehl ausführt, und speichert ihn nicht. |
| Selbstschutz | Agenten dürfen Hooks, Workflows, Lint-Konfiguration und Aletha-Politik nicht ändern. Jeder Override einer Stufe braucht eine Admin-Freigabe und steht im Audit-Log. |
| Datenschutz | Das Cockpit speichert Metadaten, Kennzahlen und Belege, aber keinen Quellcode. Transkripte verlassen die Maschine nur per Opt-in. Telemetrie von Fremdtools ist standardmäßig aus, bei Chrome DevTools MCP etwa per `--no-usage-statistics` und `--no-performance-crux`. Das Cockpit läuft lokal mit dem GitHub-Token der prüfenden Person. Eine gehostete Form mit EU-Hosting-Option folgt später. Ein gehostetes Decision Model erhält nur den im jeweiligen Anwendungsfall benannten Text; bei einem lokalen Modell bleibt der Text auf dem Gerät. |
| Browser-Isolation | Verifikationsläufe nutzen ein eigenes Browserprofil ohne echte Logins und Seed-Daten statt Produktionsdaten. |
| Kosten | Token-Budget je Automation und je Tag, harte Abschaltung bei Überschreitung. Kosten je gemergtem PR sind sichtbar. Laut Tan geht der Großteil der Tokens in die Verifikation. Aufrufe des Decision Models zählen zu den Kosten je gemergtem PR. |
| Kompatibilität | Claude Code, Cursor und Codex über den Agent-Skills-Standard und AGENTS.md. GitHub ab MVP, GitLab nach GA. Node 24+ für die CLI. Der lokale Modus (H-4) braucht weder GitHub noch ein Remote. |
| Performance | Stop-Gate auf geänderten Dateien lokal in höchstens 2 Minuten, CI-Gates in höchstens 10 Minuten, Doctor in höchstens 30 Sekunden. |
| Zuverlässigkeit | Gate-Flakes werden gezählt. Eine Flake-Rate über 2 % sperrt den Aufstieg in die nächste Stufe. |
| Kein Lock-in | Der Open-Source-Kern funktioniert ohne Cockpit. Skills, Map, Regeln und Kennzahlen liegen als Dateien im Repo und lassen sich exportieren. |
| Barrierefreiheit | Das Cockpit erfüllt WCAG 2.1 AA. |

## Erfolgsmessung

North Star ist die **Vertrauensquote**. Sie misst den Anteil gemergter PRs, die ohne Diff-Review durchgingen und 14 Tage später nicht revertiert sind.

```latex
\text{Vertrauensquote} = \frac{\text{gemergte PRs ohne Diff-Review und ohne Revert binnen 14 Tagen}}{\text{alle gemergten PRs}}
```

Die Quote steigt nur, wenn Autonomie und Qualität zugleich wachsen. Mit mehr Volumen allein lässt sie sich nicht treiben. Die Zielwerte der Produktziele stehen im Abschnitt Ziele. Hier stehen die Aktivierungs- und Schutzmetriken.

| Metrik | Definition | Zielwert (Vorschlag) | Rolle |
| --- | --- | --- | --- |
| Aktivierung Stufe 1 | Anteil der Teams auf Stufe 1 nach 7 Tagen | ≥ 80 % | Aktivierung |
| Stufe 2 nach 30 Tagen | Anteil der Teams auf Stufe 2 nach 30 Tagen | ≥ 40 % | Aktivierung |
| Aktive Repos in Woche 8 | Repos mit mindestens einem Gate-Lauf pro Woche, Anteil der aktivierten | ≥ 60 % | Bindung |
| Baseline-Abbau | Verstöße im Altbestand gegenüber dem Start | −50 % nach 4 Wochen | Qualität |
| Flake-Rate | Reruns, die ohne Codeänderung grün werden, geteilt durch alle Läufe | unter 2 % | Schutz |
| Rückstufungen | Teams mit Rückstufung je Monat | Trend fallend | Schutz |
| Kosten je gemergtem PR | Tokens plus Compute | wird in der Beta festgelegt | Schutz |

PR-Volumen und Agenten-Anteil zeigt das Cockpit als Kontext an. Beides ist bewusst kein Ziel.

## Positionierung und Abgrenzung

Aletha ist die Vertrauensschicht zwischen Harness und Merge-Button. Die vorhandenen Angebote liefern jeweils Einzelteile, aber keines erzwingt die Reihenfolge oder misst, wann mehr Autonomie sicher ist.

| Angebot | Was es liefert | Was für den Tan-Prozess fehlt | Verhältnis zu Aletha |
| --- | --- | --- | --- |
| [pstack](https://github.com/cursor/plugins/blob/main/pstack/README.md) (MIT) | Skills und Playbooks, `/create-verification-skill`, `/correct` | Keine Gates, keine Kennzahlen, keine Freischaltlogik. Tan selbst sagt, die Installation reproduziere ihr Setup nicht | Wird integriert: Aletha bündelt oder installiert pstack-Skills als Grundlage |
| [Cursor Automations](https://cursor.com/docs/cloud-agent/automations) und Cloud Agents | Trigger aus Slack, Sentry, Linear, GitHub und Zeitplänen, Ausführung in der Cloud | Keine Vertrauensstufen, nur in Cursor nutzbar | Dient als Ausführungs-Backend der Factory |
| Cursor Bugbot | KI-Review von PRs | Prüft auf Diff-Ebene, liefert keine Laufzeitbelege | Ergänzt Aletha, seine Funde fließen in die Korrektur-Queue |
| Claude Code (Hooks, Subagents, GitHub Actions) | Stop-Hooks und Agentenläufe in CI | Keine Feature Map, keine Kennzahlen | Ist ein Harness, Aletha liefert die Hook-Skripte |
| Grok Bot (SpaceXAI) | Always-on-Agenten mit Routinen und Konnektoren | Arbeitet auf Produktebene, ohne repo-eigene Verifikation | Möglicher Harness für den äußeren Loop, Integration offen |
| [Playwright CLI](https://playwright.dev/docs/getting-started-cli) und Chrome DevTools MCP | Treiber für Klicks, Snapshots, Videos und Traces | Kein Skill-Format, keine Feature Map | Sind als Treiber eingebaut |

**Geschäftsmodell (Hypothese):** Der Kern ist Open Source, also CLI, Skills, Presets und Hooks. Bezahlt wird für die GitHub App mit Cockpit, Stufenlogik, Auto-Merge, Auto-Revert und Factory, abgerechnet je aktivem Repo. Der Burggraben ist nicht ein einzelnes Tool, sondern Stufenmodell, Korrektur-Engine und Kennzahlen über alle Harnesses hinweg.

## Release-Plan

Aletha kommt in drei Phasen. Jede endet mit einem Gate, das an echten Teams gemessen wird und nicht an einem Datum. Die Termine legt das Team fest, sobald die Design-Partner ausgewählt sind.

&#91;embedded content: Release-Plan · 3 Phasen, 2 Gates\]

Das MVP deckt die Stufen 0 bis 2 ab. Auto-Merge kommt erst mit der Beta, die Factory erst mit GA. So durchläuft das Produkt selbst die Reihenfolge, die es verkauft.

## Risiken, Annahmen, offene Fragen

Das größte Risiko ist, dass Harness-Anbieter Stufen und Gates selbst einbauen. Das zweitgrößte ist falsche Sicherheit durch einen schwachen Verifikations-Skill.

| Risiko | Wirkung | Gegenmaßnahme |
| --- | --- | --- |
| Cursor, SpaceXAI oder Anthropic bauen Stufen und Gates nativ ein | Die Kategorie wird zum Feature einer Plattform | Harness-Neutralität, Open-Source-Kern und Kennzahlen über alle Harnesses hinweg |
| Der generierte Verifikations-Skill prüft zu wenig | Grüne Gates trotz kaputter App | Pflichtlauf Ende-zu-Ende, Drift-Erkennung, Stichproben nach dem Merge, Revert-Rate als Gegenprobe |
| Teams wollen sofort Auto-Merge | Slop wird automatisiert | Harte Gates, Override nur durch Admins mit Audit-Log |
| Prompt-Injection über Signale | Fremder Text steuert Code-Änderungen | Kuratierte Quellen, keine Geheimnisse, geschützte Pfade |
| Verifikation treibt die Tokenkosten | Hohe Kosten je PR | Budgets je Automation, Kosten je PR im Cockpit |
| Strenge Regeln wie Kommentar- und `useEffect`-Verbot stoßen auf Widerstand | Teams schalten Presets ab | Modulare Presets, Baseline-Modus, Begründung in jeder Meldung |
| Fremdtools ändern sich schnell (pstack-Versionen driften) | Skills brechen | Versionen pinnen, Adapterschicht, Referenz-Repos in CI |

**Annahmen**

- Tans Zahlen sind selbst berichtet und nicht unabhängig geprüft. Übertragbar ist die Reihenfolge, nicht das Volumen.
- Die Zielteams haben CI und eine App, die lokal mit einem Befehl startet.
- AGENTS.md und Agent Skills bleiben harness-übergreifende Standards.
- Alle Schwellenwerte in diesem PRD sind Startwerte. Tan nennt nur ihren eigenen Endwert von etwa 0,5 % Revert-Rate.

**Offene Fragen**

- [ ] Soll Aletha pstack bündeln oder nur als Abhängigkeit installieren? Die MIT-Lizenz erlaubt beides. Klären mit den Maintainern.
- [ ] Welches Preismodell passt: je Repo, je Seat oder je gemergtem PR?
- [ ] Welche Schwellen für Stufenwechsel sind richtig? In der Beta mit 10 oder mehr Teams kalibrieren.
- [x] Braucht das MVP schon Self-Hosting für regulierte Kunden? Nein. Das Cockpit läuft zuerst lokal auf dem Rechner der prüfenden Person, gehostet wird nichts. Eine gehostete Form kommt später.
- [ ] Ist der Name „Aletha“ markenrechtlich frei?

## Quellen

- Recherche-Zusammenfassung zu Lauren Tan und dem Grok-Bot-Team (Anhang dieses Gesprächs) und der darauf aufbauende Recherche-Bericht „Werkzeugkasten Trust first, then parallel“
- [Lauren Tan: All Code Is Slop (Except Mine), AI Engineer CODE, 11.11.2026](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine)
- [pstack README (cursor/plugins)](https://github.com/cursor/plugins/blob/main/pstack/README.md)
- [pstack: create-verification-skill](https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md)
- [pstack Guide: Make it yours (/correct)](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/09-make-it-yours.md)
- [poteto/verification-skill-example](https://github.com/poteto/verification-skill-example)
- [Playwright CLI](https://playwright.dev/docs/getting-started-cli)
- [Cursor Automations](https://cursor.com/docs/cloud-agent/automations)
- [eslint-plugin-react-you-might-not-need-an-effect](https://www.npmjs.com/package/eslint-plugin-react-you-might-not-need-an-effect)
- [Addy Osmani: How the Claude Code team thinks about verification, claude.dev, 16.11.2026](https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/)
