# Fieldtrip migration and qualification report

**Candidate branch:** `codex/fieldtrip-v3`
**Candidate root:** `apps/fieldtrip`
**Reference repository:** `https://github.com/kimhw8084/sf-trip-visualizer`
**Inspected upstream `main` SHA:** `b6be80c93c47a8d3341be9b15ed0d24e69508e4a`
**Date:** 2026-11-27 (America/Chicago)

The implementation is an independent React + TypeScript + Vite application. It uses the actual shadcn CLI Nova preset (`components.json`: Radix base, neutral palette, Lucide). The legacy app's UI, DOM wiring, CSS/layout, iframe shell, planner runtime and production workflow are not reused as the new architecture. The source inspection and per-feature decisions are in [`FEATURE_INVENTORY.json`](./FEATURE_INVENTORY.json) and [`FEATURE_INVENTORY.md`](./FEATURE_INVENTORY.md).

## Baseline and migration evidence

- Upstream main: `b6be80c93c47a8d3341be9b15ed0d24e69508e4a`; tree `8d7e632b3e502b5a6bcb40603730ff8807bf2b59`.
- Canonical SF trip JSON SHA-256: `e3573ad0890f7b0019d471984c8321cdd234c90ce69d70f011f0df27ac30bc16`.
- Canonical SF geometry SHA-256: `340879a7c59fce5fec3fcdac5c8e35ec2a6a791100b0001be8d7e8c6c964f878`.
- Legacy canonical dataset: 39 places, 117 photos, 93 cards, 24 route legs, 11 dates, 17 freshness records, 24 geometry entries.
- Legacy supported fast pipeline: PASS under Python 3.11. Legacy planner Node tests: 19 passed. Canonical trip-data validation: PASS.
- A separate full legacy qualification run in this combined dirty checkout reports “source files changed after checkout”; this is an environment/source-identity gate and is not counted as a clean legacy qualification pass.
- Candidate retains exact input source JSON and geometry JSON, while preserving their full source payload in trip data/backup. Candidate migration tests bind the hashes and check actual migrated record counts.
- The user-supplied private V11 ZIP was parsed locally, validated against the app schema, and imported through the browser into IndexedDB. Aggregate reconciliation: 5 dates, 133 activities, 65 places, 85 source-route records, 83 transport activities, and 13 reservation records. None of the 83 imported transport activities has verified geometry; no route line is fabricated. All 13 reservations remain unbooked and have no confirmation code. Source files and per-file SHA-256 hashes are retained in the local trip export. No package content or screenshots are committed.
- A third, unrelated trip is covered by the candidate unit test using synthetic, non-private content.

## Q1–Q8 and rebuild/design gates

| Gate | Status | Evidence / remaining work |
| --- | --- | --- |
| Q1 — build, reproducibility, import reconciliation | Partial pass | `npm ci` installed 470 locked packages with zero reported vulnerabilities; build, lint, typecheck and 20 unit tests pass with the local V11 package path. The actual private package passes schema/count checks, conditional-alternative scenario regression, explicit unknown-route checks, and an isolated Chromium import/persistence test. Undo history now persists up to 25 snapshots on this device. SF hashes and a synthetic third trip pass. Legacy qualification is limited as described above. Raw Markdown import and full field-by-field reconciliation remain incomplete. |
| Q2 — browser/device, screenshots, accessibility | Partial pass | At tested source SHA `5d0ee03b6638b861b9dfabc502a8ad392084f86f` (tree `e832d7916ffdb2a353886eb316f9e7265cdd6f83`): Chromium, tablet WebKit 810px, Firefox, desktop WebKit, and iPhone-sized WebKit matrix passed 30 tests with 20 intentional project/private-path skips. The conditional alternative and Today unknown-route warning were exercised in all five projects; local undo across reload passed in Chromium; actual private V11 import/persistence passed separately in Chromium. Main view, scenario, language/theme, mobile Today, offline and axe checks run. The synthetic Today and branch screenshots plus offline route geometry were visually inspected. No physical iPhone/iPad run, manual VoiceOver test, or independent 375×667/768×1024/1920×1080 qualification. |
| Q3 — private trip feasibility and route evidence | Partial pass | The V11 import preserves the supplied dates, activities, place records, source routes, alternatives, preflight items, open items, costs and reservations. A private local regression creates a branch from an imported conditional alternative, skips an eligible optional activity, confirms the immutable baseline and diff, and verifies the new connection remains geometry/time unknown. Today now surfaces an explicit pre-departure check for unknown route geometry. All 83 imported transport activities remain geometry-unknown and line-free; no verified route graph, current opening hours, last departures, or feasibility certificate is available. |
| Q4 — offline and failure recovery | Partial pass | Chromium installs and renders the checked-in licensed SF PMTiles pack after connectivity is disabled and cold reloads the app shell. Mobile WebKit verifies offline shell and stored-pack availability using a synthetic one-tile PMTiles fixture; it does not prove mobile rendering of a full regional pack. Corrupt-pack and offline-edit recovery remain unqualified. |
| Q5 — privacy | Partial pass | The private package is read only from a local environment path; the opt-in browser test disables traces and automatic screenshots, stores any error artifacts outside the repo, and asserts aggregate counts only. No private trip detail is in candidate source or reviewed screenshots. A redacted Gitleaks scan found one false positive on the public SF source's `logistics_key` operational identifier; the pinned upstream validator uses it as a data link, not a credential. No private trip secret was detected. Data stays in local IndexedDB without encryption. Encrypted storage, account and secure family sync remain absent. |
| Q6 — competitor task comparison | Not verified | No task-time/tap comparison against accessible Google Maps, TripIt, or Wanderlog sessions was run. |
| Q7 — performance | Partial measurement | Production build completes; the map renderer remains a 1.09 MB minified lazy chunk and the MapLibre worker is 550 KB. Representative-phone startup/interaction timing and an enforced performance budget remain. |
| Q8 — delivery, exact SHA, rollback | Partial pass | Build, lint, typecheck, 20 unit tests, and the five-project browser matrix were run against app/test commit `5d0ee03b6638b861b9dfabc502a8ad392084f86f`, tree `e832d7916ffdb2a353886eb316f9e7265cdd6f83`; the full matrix passed 30 with 20 intentional skips. The private V11 unit and isolated Chromium import/persistence checks also passed against this source tree. This inventory/report update is documentation-only. No HTTPS preview, remote push, main merge, or production cutover was performed. Rollback: `git switch main`. |
| R0 — source audit and feature traceability | Pass with limitation | Latest main, source/data/manifests/tests/release scripts/assets and supplied rebuild/product/acceptance contracts inspected; legacy fast and planner tests run; inventory is traceable. Legacy full qualify did not pass with dirty source state. |
| R1 — clean-slate architecture | Pass | New app entrypoint/layout/state/storage and runtime under `apps/fieldtrip`; no legacy HTML/CSS/iframe/DOM shell. |
| R2 — Nova and responsive design | Partial pass | Actual official shadcn Nova initialization, mono tokens, dark/light/system, responsive desktop/tablet/mobile screens, and inspected screenshots. No retained comparison set for two separate design explorations; physical-device and manual assistive-technology reviews remain. |
| R3 — beyond map/trip import baseline | Partial pass | Scenarios, Today, private manual booking/cost fields, evidence states, local offline packs, and route uncertainty are implemented. Many requested operational integrations remain. |
| R4 — exact candidate and release boundary | Partial pass | Tested source/test commit and tree are recorded in Q8; public legacy release and workflow were not modified for deployment. No private user data or credentials were published. |

## Browser and screenshot evidence

Current candidate E2E suite is in `tests/e2e/workflows.spec.ts`; the expected projects are Chromium, tablet WebKit at 810×1080, desktop Firefox, desktop WebKit, and iPhone 13 WebKit. The suite covers linked map/itinerary/inspector, scenario skip and baseline return, Korean/dark theme, mobile Today with 375/390px overflow checks, cold offline PMTiles, and axe checks. Final exact pass counts are recorded after qualification below.

Screenshots in `evidence/screenshots/` include desktop map/workflow, tablet layout, mobile Today at 375/390, dark Korean theme, scenario replan, offline regional map, `conditional-alternative-flow.png`, and `today-unknown-route.png`. The latter two use a synthetic fixture; all screenshots show no private acceptance itinerary. The general workflow screenshot has external tile requests disabled; `offline-regional-map.png` is the screenshot of the real locally installed map pack.

## Rollback and release boundary

Rollback before promotion: run `git switch main`; it remains at upstream `b6be80c93c47a8d3341be9b15ed0d24e69508e4a`. The candidate remains on `codex/fieldtrip-v3`. The existing main-branch Pages/deploy workflow has not been changed or run for a release. The local Vite preview is a test server, not an HTTPS deployment. No production cutover was performed.
