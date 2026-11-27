# Fieldtrip

Fieldtrip is a private, local-first family travel planner built as a clean React + TypeScript + Vite application. It is a migration candidate, not a replacement for the existing production site. It is intentionally kept under `apps/fieldtrip` on the `codex/fieldtrip-v3` branch.

## Run locally

```sh
npm ci
npm run dev
```

The first run seeds the public San Francisco trip as a migration reference. To work with your current private itinerary, open **More → Backup & print → Import** and choose the V11 ZIP; it becomes the active trip in this browser without copying its contents into the app source. Edits stay in that browser until you export a validated JSON backup. Imported booking details and confirmation codes are stored as ordinary browser data; they are not encrypted and must not be placed in public source or a public demo.

```sh
npm run build       # TypeScript project build and Vite production bundle
npm run lint
npm run typecheck
npm run test:unit
npm run test:e2e
npm run preview     # serve the last production build locally
```

`package-lock.json` pins the dependency tree; install with `npm ci`. The official shadcn CLI initialized this app with the Nova preset, Radix base, neutral palette, and Lucide icons. Configuration is in `components.json`.

## Data and privacy

- Trips, scenarios, bookings, costs, field notes, and the optional map pack live in local IndexedDB.
- JSON import validates the full app-store schema. Supported interchange ZIPs are parsed locally, bounded to 10 MB, and stored as a separate trip. A rejected file does not replace the current store.
- A trip export contains trip data and its preserved source payload. It intentionally does not include the regional map pack.
- No account, analytics, family sync, booking provider, routing API, or paid API is required. Sync and key management are not implemented.
- The San Francisco reference source is copied byte-for-byte to `src/data/legacy-sf-source.json` and `src/data/legacy-sf-geometry.json`; tests bind their original SHA-256 values. Its photos and map pack are not bundled into this candidate.
- No private trip itinerary, booking record, confirmation code, or credential is committed here. A user-supplied V11 package is tested from an environment-provided local path; it is never used for screenshots or public builds, and only aggregate validation results are reported.

## Maps and offline use

The default is interactive OpenStreetMap raster tiles with visible attribution. The current development default is `tile.openstreetmap.org`; it is for light, interactive viewing only. Do not use it to download or cache a region. Before any hosted/public deployment, select an online tile provider whose terms fit the deployment. See the current [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/).

For regional offline use, open **More → Offline & maps** and install a PMTiles file that you have permission to store offline. The UI verifies the header, readable center tile, file size (up to 200 MB), and SHA-256; it keeps the pack in IndexedDB on this device, records the supplied attribution and terms URL, and does not upload it. A vector pack needs Protomaps `earth`, `water`, and `roads` layers; raster packs use their own rendered tiles. The included Noto Sans glyph PBFs are hash-matched against the legacy public asset-rights manifest and ship under the SIL Open Font License (see `public/glyphs/OFL.txt`).

The PWA shell caches same-origin app files after first online load. In a cold offline session, the trip data and an already installed PMTiles pack can remain available. This does not make online raster tile sources available offline.

## Current scope limits

This is a functional migration candidate, not yet a complete travel operating system. It preserves the original SF source losslessly and imports the private V11 trip package locally. Its supplied routes do not include verified geometry, so connections remain unknown until sourced. It does not yet provide route-provider integrations, live transit/weather, precise venue insets, editable legacy cost-cockpit conversion, private photo storage, family sync, conflict-safe cross-device editing, or complete airport/opening-hours validation.

See [`FEATURE_INVENTORY.md`](./FEATURE_INVENTORY.md), [`FEATURE_INVENTORY.json`](./FEATURE_INVENTORY.json), and [`MIGRATION_REPORT.md`](./MIGRATION_REPORT.md) for baseline evidence, feature decisions, test results, known gaps, preview status, and rollback notes.
