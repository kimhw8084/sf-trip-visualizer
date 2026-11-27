# Fieldtrip feature inventory

This inventory is based on the actual latest upstream `main` snapshot inspected for this rebuild: `b6be80c93c47a8d3341be9b15ed0d24e69508e4a` (tree `8d7e632b3e502b5a6bcb40603730ff8807bf2b59`). The machine-readable [`FEATURE_INVENTORY.json`](./FEATURE_INVENTORY.json) records every feature's source paths, baseline behavior, keep/improve/replace decision, migration status, and acceptance evidence. This is intentionally broader than the old README and handoff package.

The canonical SF inputs at that SHA are `data/phase7_app_data.json` (SHA-256 `e3573ad0890f7b0019d471984c8321cdd234c90ce69d70f011f0df27ac30bc16`) and `data/route_geometry_cache.json` (SHA-256 `340879a7c59fce5fec3fcdac5c8e35ec2a6a791100b0001be8d7e8c6c964f878`). They contain 39 places, 117 photos, 93 timeline cards, 24 route legs, 11 dates, 17 freshness records, and 24 geometry entries. The values are bound by tests; they supersede older documentation counts.

## Decision and implementation summary

| ID | Area | Decision | Candidate status |
| --- | --- | --- | --- |
| TRIP-001 | Trip library and dates | Replace | Partial; exact SF source retained, local trip library works, private V11 ZIP import is exercised locally |
| TRIP-002 | Timeline, ordering, priority | Improve | Partial; immutable maximum plan, scenario changes, fixed/core deletion confirmation, unknown reconnections, and ranked drop-first suggestions (optional before strong, while protecting recovery/fixed/core and down-ranking prerequisites) |
| TRIP-003 | Route reference geometry | Keep and improve | Partial; exact SF geometry source retained; optional user-requested Valhalla references require sourced coordinates for both ends, are attached to an undoable scenario branch, and keep timing/operator facts unknown; Hokkaido lookups stay blocked while endpoints are unsourced |
| TRIP-004 | Map providers and route styling | Replace | Partial; new MapLibre map, day identity, offset lines, arrows, local user-supplied PMTiles |
| TRIP-005 | Map/timeline/inspector/time sync | Improve | Partial; selection and planned-time scrubber are connected |
| TRIP-006 | Transfer segments and timing | Improve | Partial; imported V11 sublegs preserve walk/wait type and endpoint IDs; absent duration and geometry stay unknown; Today derives a planned board-by reference from imported cutoff and target time with midnight rollover, clearly labeled not live; unknown targets remain unknown |
| TRIP-007 | Day geometry and route labels | Improve | Partial; selected route label uses collision-aware variable anchor; all route summaries remain in the tray; venue insets pending |
| TRIP-008 | Place identity, zoom, coordinates | Keep and improve | Partial; V11 object coordinates are imported only for explicitly sourced representative/facility points, with the private browser test checking daily marker counts; candidate, legacy centroid, and unresolved coordinates stay unmapped; precise inset/editor pending |
| TRIP-009 | Hours, tickets, operational evidence | Improve | Partial; venue hours can be entered with an HTTPS source, checked date and optional expiry; schema rejects verified hours without linked evidence; stale hours and impossible timed visits are surfaced while unsupported or uncertain checks remain unknown. The private V11 package supplies no venue opening-hour fields, so Japan hours remain unknown until sourced. Ticket and operator-rule verification remain pending. |
| TRIP-010 | Family access and stroller logistics | Improve | Partial; each of eight access facts can be recorded separately with status, HTTPS source, checked date and optional expiry; expired facts display as stale, verified claims require linked evidence, and imported Japan guide notes stay separate from structured facility claims |
| TRIP-011 | Meals, naps, warming, weather, buffers | Improve | Partial; protected windows and buffer segments exist; integrations pending |
| TRIP-012 | Photos and rights | Keep rights checks; replace delivery | Not implemented; no unlicensed legacy photos copied |
| TRIP-013 | Cost center and reservations | Replace | Partial; private manual entities and source quote conversion exist; private reservations remain unconfirmed |
| TRIP-014 | Import/export and lossless preservation | Improve | Partial; source files and per-file hashes retained; validated JSON and V11 ZIP import pass locally and map available sublegs/timetable references into typed trip fields |
| TRIP-015 | Offline trip and regional maps | Improve | User-supplied licensed PMTiles stored in 4 MB IndexedDB chunks; real SF cold-offline render verified on Chromium; private regional pack loaded after offline reload with per-date markers; mobile WebKit checks shell/storage with a synthetic pack; map-pack workflow documented in [MAP_PACKS.md](./MAP_PACKS.md) |
| TRIP-016 | External navigation and route providers | Keep optional-provider pattern | Partial; external navigation works; opt-in Valhalla references store the configured HTTPS/local endpoint on-device and send both stop coordinates only after a user request; external CORS needs are disclosed; no credential or paid API is required; the synthetic flow passes all five browser projects |
| TRIP-017 | Mobile and one-handed use | Replace | Implemented candidate; responsive sheet and Today actions |
| TRIP-018 | Theme, language, design system | Replace | Implemented; actual shadcn Nova CLI preset and neutral tokens |
| TRIP-019 | Today execution and delays | Improve | Partial; manual progress/delay actions, explicit pre-departure warnings for unsourced geometry or broken connections, non-live board-by reference from sourced cutoffs, and an operator-confirmation prompt when the latest safe return departure is missing or unverified ([synthetic rendered evidence](./evidence/screenshots/today-return-check.png)); no live status |
| TRIP-020 | Scenario branches, undo, restore | Improve | Partial; skip/restore/reorder/replace, conditional-alternative branches, protected fixed/core stops, contextual diff, unknown reconnection, and up to 25 persistent local undo snapshots |
| TRIP-021 | Weather, airport cutoffs, deletion rules | Improve | Partial; fixed/protected windows validated; drop-first order prioritizes optional items, skips fixed/core/recovery, down-ranks prerequisites, and uses later schedule windows as a tie-breaker; missing or unverified latest departures appear as unknown, with actionable bilingual schedule findings in an expandable readiness list ([synthetic rendered evidence](./evidence/screenshots/readiness-issues.png)); weather, airport cutoffs and full feasibility checks pending |
| TRIP-022 | Deployment, privacy, release authority | Preserve legacy release; replace later | Legacy pipeline untouched; no candidate publication |
| TRIP-023 | Integrity, browser security, recovery | Improve | Partial; Zod import validation, local storage, map-pack hash checks |
| TRIP-024 | Design, localization, accessibility, QA | Replace | Partial; EN/KO, automated axe, three browser engines and device sizes; manual assistive-technology and physical-device review pending |
| TRIP-025 | Private family sync | Replace | Not implemented; local-first trip data and explicit export remain available without an account |

## Legacy behavior exercised

The upstream repository was cloned/fetched and pinned to the SHA above. The supported Python 3.11 legacy fast pipeline passed; the legacy planner's 19 Node tests and canonical trip-data validator passed. The legacy React-free browser/map code, source manifests, rights and offline-map manifests, geometry cache, planner logic, current tests, release workflows and map assets were inspected. The 150 MB San Francisco PMTiles asset and Noto glyph files were verified against the checked-in public rights manifest. The old full qualification script reports a dirty-checkout source-SHA failure when run beside the candidate; it is not reported as a clean upstream qualification pass.

## Asset reuse decisions

Only the public SF source JSON, its geometry-cache JSON, and the two exact-hash Noto Sans Regular glyph PBF ranges were carried into the candidate. The glyph provenance/license, exact hashes, and distribution decision are recorded in the upstream `manifests/public_asset_rights.json`; the OFL text ships at `public/glyphs/OFL.txt`. The old UI/layout/CSS, HTML/DOM wiring, iframe shell, JS planner, photos, vendor bundle, sprites, and PMTiles bundle are not imported as the new app architecture. PMTiles is accepted only as a user-supplied regional file with an explicit local license/permission attestation.

## Acceptance sources

- Rebuild/design gates and Q1–Q8 status: [`MIGRATION_REPORT.md`](./MIGRATION_REPORT.md).
- Candidate source checks: `tests/domain.test.ts` and `tests/e2e/workflows.spec.ts`.
- Browser screenshots: [`evidence/screenshots/`](./evidence/screenshots/).
- Conditional alternative branches have a unit contract, a private V11 scenario regression, and synthetic-trip browser coverage across Chromium, Firefox, desktop/tablet WebKit, and mobile WebKit. [`conditional-alternative-flow.png`](./evidence/screenshots/conditional-alternative-flow.png) is from a synthetic fixture, not the private Japan itinerary.
- Today checks actual transport/connection evidence before showing its next action; unknown geometry and missing connections get a text-labeled “check before departure” callout. `tests/domain.test.ts`, `tests/private-package.test.ts`, and all five browser projects cover the state. [`today-unknown-route.png`](./evidence/screenshots/today-unknown-route.png) is a synthetic fixture; it does not display Japan itinerary data.
- V11 import maps supplied sublegs to typed activity segments and matches timetable references by endpoint pair and mode. Unsupported modes, durations and geometry remain unknown; timetable data is marked stale/unknown and explicitly non-live. The actual local package check confirms aggregate subleg/timetable counts; synthetic-browser detail review is [`transport-breakdown.png`](./evidence/screenshots/transport-breakdown.png).
- Optional Valhalla routing is implemented in `src/domain/valhalla.ts` and the route controls in `src/App.tsx`: HTTPS/local endpoint validation, no credentials in endpoint URLs, opt-in coordinate POST, polyline6 decode, and explicit reference/estimate labels. Synthetic browser coverage runs across Chromium, Firefox, desktop/tablet WebKit, and mobile WebKit. The private Hokkaido check confirms five coordinate-qualified endpoint pairs, disables an unsourced pair, enables a sourced pair, and makes no provider request.
- Legacy source truth: `data/phase7_app_data.json`, `data/route_geometry_cache.json`, `manifests/`, `tests/`, `scripts/`, and `.github/workflows/` at the pinned upstream SHA.
- Private package tests require the local `FIELDTRIP_PRIVATE_PACKAGE` environment variable; they disable browser traces and automatic screenshots and report aggregate counts only.
