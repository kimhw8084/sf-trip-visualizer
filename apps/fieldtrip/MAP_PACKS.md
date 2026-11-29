# Offline regional map packs

Fieldtrip stores one user-selected PMTiles pack in the current browser's IndexedDB. The app checks the archive format, bounds, required vector layers, center tile, and SHA-256 before saving it in 4 MB chunks. The file remains on the device; the map does not use basemap tile requests while that pack is active. Remove or replace it from **More → Offline & maps**.

The installer accepts PMTiles up to 300 MiB when the current browser reports enough storage headroom. Its vector style expects the Protomaps `earth`, `water`, and `roads` source layers. Regional packs can be cut from an authorized PMTiles archive with the official CLI:

```sh
pmtiles extract INPUT.pmtiles OUTPUT.pmtiles --region=REGION.geojson --maxzoom=14
pmtiles verify OUTPUT.pmtiles
```

Choose a region boundary that does not include private itinerary coordinates. Each extra zoom level roughly doubles a regional archive, so check the resulting size before installation. The app uses basemap roads as map context only; it never turns them into itinerary route geometry.

Protomaps publishes its OSM basemap as an ODbL Produced Work and requires OpenStreetMap attribution. The current map style also draws the `landcover` layer, which Protomaps documents as derived from ESA WorldCover under CC BY 4.0. A suitable attribution for that layer combination is `© OpenStreetMap contributors; ESA WorldCover (CC BY 4.0)`. Check the pack's own terms and provide its HTTPS license or provider URL in the installer. See [Protomaps regional download guidance](https://docs.protomaps.com/basemaps/downloads), [Protomaps data licenses and attribution](https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md), and [OpenStreetMap copyright and license](https://www.openstreetmap.org/copyright).

No regional pack is bundled with the app. User trip data and local map files remain outside the repository.

## Local Hokkaido pack qualification

A local Hokkaido PMTiles archive was tested without copying it into this repository. Its metadata reports PMTiles v3 vector tiles, zoom 0–14, 41,383 tile entries, Hokkaido bounds (137.9346, 41.1509799, 146.2476, 45.8153999), and the Protomaps layers `boundaries`, `buildings`, `earth`, `landcover`, `landuse`, `places`, `pois`, `roads`, and `water`. It is 123,745,726 bytes with SHA-256 `7ddf32f383d34a1a29d9ca4d2672ac135dca8f2debf48ee16f617810db60a1fa`.

The embedded metadata identifies “Protomaps Basemap” derived from OpenStreetMap and Natural Earth and includes OpenStreetMap attribution. Protomaps documents its basemap tiles as an ODbL Produced Work requiring visible OpenStreetMap credit; its data license notes that the `landcover` layer derives from ESA WorldCover under CC BY 4.0. The test install supplied `© OpenStreetMap contributors · Protomaps Basemap · ESA WorldCover (CC BY 4.0)` and the Protomaps data-license URL. The file contains no vendor build ID, download URL, or matching official BLAKE3 digest, so its upstream provenance and freshness are not independently verified. Do not bundle or publish this particular file until its source build can be verified.

At tested candidate source/test SHA `472fbadf762c615a91297a148dd9cb7ca7b35761` (tree `94331916d579f32cdd9aaaa9d5cfadf757549627`), the private Hokkaido map-point flow passed in Chromium, tablet WebKit, Firefox, desktop WebKit, and mobile WebKit. The network-disabled cold-reload flow verified all five trip dates and their locally stored place markers in Chromium (one pass; four intentional project skips because this check is Chromium-only). The focused run passed six checks and skipped four by design; an aggregate-only result is retained in [`evidence/hokkaido-pack-smoke-472fbad-2026-11-29.json`](./evidence/hokkaido-pack-smoke-472fbad-2026-11-29.json). These tests use the local archive path only and do not verify its upstream update date, full imagery/label completeness, physical-device storage, or any itinerary route geometry.
