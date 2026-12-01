# Fieldtrip

Fieldtrip is a private, local-first family travel planner built as a clean React + TypeScript + Vite application. It is a migration candidate, not a replacement for the existing production site. It is intentionally kept under `apps/fieldtrip` on the `codex/fieldtrip-v3` branch.

## Run locally

```sh
npm ci
npm run dev
```

A new install starts with an empty local “New trip” draft dated in the device timezone. It contains no migrated itinerary or personal travel data. For the proposed Japan trip, import the Hokkaido V4 Markdown through **More → Backup & print → Import** to create the date-confirmed planning draft. While V4 is active, use **More → Current trip → Attach reference ZIP** to add V11's original source files and hashes to that trip's searchable library. This is a source-only attachment: it keeps the V4 schedule and typed records unchanged. The V11 ZIP can still be imported separately when you need its structured itinerary, places, costs, and reservation view. Trip data stays in that browser until you export a validated JSON backup. You can also export a passphrase-protected encrypted backup for manual transfer. The browser's IndexedDB copy remains unencrypted; imported booking details and confirmation codes must not be placed in public source or a public demo. The past San Francisco trip is retained as a lossless migration/regression source only.

The larger Hokkaido V16.71 execution release exceeds Fieldtrip's ZIP attachment limit. To retain its useful evidence without changing the plan, create a compact private source slice locally: `python3 scripts/curate-hokkaido-execution-reference.py /path/to/Hokkaido_V16_71_Execution_Release.zip /tmp/hokkaido-v16-71-reference.zip`. The script keeps the release README, booking actions, route-query rows, endpoint-source rows and a SHA-256 provenance manifest; it reads no other archive entries and makes no network requests. Attach the generated ZIP from **More → Current trip → Add source file**. Fieldtrip previews actions, route checks and endpoint candidates as source-only records; it does not create or confirm bookings, set place pins, or add route lines. Keep the generated ZIP outside the repository.

```sh
npm run build       # TypeScript project build and Vite production bundle
npm run lint
npm run typecheck
npm run test:unit
npm run test:e2e
npm run preview     # serve the last production build locally
```

`package-lock.json` pins the dependency tree; install with `npm ci`. The official shadcn CLI initialized this app with the Nova preset, Radix base, neutral palette, and Lucide icons. Configuration is in `components.json`.

On iPhone, Fieldtrip opts into the safe-area viewport and reserves the top inset for the app header. Safari's Add to Home Screen uses a dedicated 180px touch icon; the web manifest supplies 192px, 512px, and safe-area maskable PNG icons for standalone installs. The browser's theme-color follows the selected light/dark theme. Install metadata and declared icon dimensions are checked in the production-browser suite.

The enduring density, hierarchy, touch, focus, motion and screenshot rules are documented in [`DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) and enforced where practical by Playwright visual and interaction checks.

## Data and privacy

- Trips, scenarios, bookings, costs, field notes, and the optional map pack live in local IndexedDB.
- JSON import validates the full app-store schema. Supported interchange ZIPs are parsed locally, bounded to 10 MB, and stored as a separate trip. A rejected file does not replace the current store.
- Encrypted portable backups and family sync use Web Crypto PBKDF2-HMAC-SHA-256 (600,000 iterations) with AES-256-GCM; the passphrase never leaves the device. Backup import decrypts and validates the store before replacing local data. A lost passphrase cannot be recovered.
- Optional family sync uses a family-owned HTTPS WebDAV file: open **More → Encrypted family sync**, enter the same file URL and shared passphrase on each device, and sync manually. A WebDAV username/password is optional and memory-only. Fieldtrip uploads ciphertext and requires CORS GET/PUT, a visible strong ETag, and conditional writes. Edits to separate trips can merge; conflicting edits to the same trip stop for review without overwriting either side. This does not provide real-time collaboration or recover a lost passphrase. Test the server and family devices before relying on it.
- A trip export contains trip data and its preserved source payload. It intentionally does not include the regional map pack.
- No Fieldtrip account, analytics, booking provider, routing API, or paid API is required. Family sync is optional, manual, and uses storage the family chooses. It is not real-time shared editing; IndexedDB remains unencrypted at rest, and there is no key recovery.
- The San Francisco reference source is copied byte-for-byte to `src/data/legacy-sf-source.json` and `src/data/legacy-sf-geometry.json`; tests bind their original SHA-256 values. Its photos and map pack are not bundled into this candidate.
- No private trip itinerary, booking record, confirmation code, or credential is committed here. User-supplied Hokkaido V4/V11 files and the regional map pack are tested from local paths; they are never used for committed screenshots or public builds, and only aggregate validation results are reported. Browser screenshots use a clearly synthetic Portland fixture.

## Maps and offline use

The default map is local-only, with no external basemap requests. A user can explicitly load OpenStreetMap raster tiles with visible attribution; the current opt-in development source is `tile.openstreetmap.org`, which is for light, interactive viewing only. Do not use it to download or cache a region. Before any hosted/public deployment, select an online tile provider whose terms fit the deployment. See the current [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/).

Selecting an activity with a sourced coordinate centers the map, and a focus button remains available after the mobile inspector closes. The action is labeled as a point and warns when that point is only representative; it never implies a confirmed venue entrance. Zoom is capped by the installed offline pack. Dedicated venue entrance insets and coordinate correction are still pending.

For regional offline use, open **More → Offline & maps** and install a PMTiles file that you have permission to store offline. The UI verifies the header, readable center tile, file size (up to 300 MiB), and SHA-256; it keeps the pack in IndexedDB on this device, records the supplied attribution and terms URL, and does not upload it. The browser quota check may still reject a large pack when the current device cannot safely retain it. A vector pack needs Protomaps `earth`, `water`, and `roads` layers; raster packs use their own rendered tiles. The included Noto Sans glyph PBFs are hash-matched against the legacy public asset-rights manifest and ship under the SIL Open Font License (see `public/glyphs/OFL.txt`).

The PWA shell caches same-origin app files after first online load. In a cold offline session, the trip data and an already installed PMTiles pack can remain available. This does not make online raster tile sources available offline.

## Current scope limits

This is a functional migration candidate, not yet a complete travel operating system. It preserves the original SF source losslessly and imports the private Japan V4/V11 inputs locally. V4 names do not create pins, and V11 routes do not include verified geometry, so those connections remain unknown until sourced. An optional user-configured Valhalla endpoint can return reference geometry, not schedule or live-service facts; optional forecasts are user-requested and date-limited. Place photos can be attached locally after a rights declaration and are included in backups. Dedicated venue insets, editable legacy cost-cockpit conversion, family-provider and physical-device qualification, live transit, and complete airport/opening-hours validation remain incomplete.

See [`FEATURE_INVENTORY.md`](./FEATURE_INVENTORY.md), [`FEATURE_INVENTORY.json`](./FEATURE_INVENTORY.json), and [`MIGRATION_REPORT.md`](./MIGRATION_REPORT.md) for baseline evidence, feature decisions, test results, known gaps, preview status, and rollback notes.
