# Offline regional map packs

Fieldtrip stores one user-selected PMTiles pack in the current browser's IndexedDB. The app checks the archive format, bounds, required vector layers, center tile, and SHA-256 before saving it in 4 MB chunks. The file remains on the device; the map does not use basemap tile requests while that pack is active. Remove or replace it from **More → Offline & maps**.

The installer accepts PMTiles up to 300 MiB when the current browser reports enough storage headroom. Its vector style expects the Protomaps `earth`, `water`, and `roads` source layers. Regional packs can be cut from an authorized PMTiles archive with the official CLI:

```sh
pmtiles extract INPUT.pmtiles OUTPUT.pmtiles --region=REGION.geojson --maxzoom=14
pmtiles verify OUTPUT.pmtiles
```

Choose a region boundary that does not include private itinerary coordinates. Each extra zoom level roughly doubles a regional archive, so check the resulting size before installation. The app uses basemap roads as map context only; it never turns them into itinerary route geometry.

Protomaps publishes its OSM basemap as an ODbL Produced Work and requires OpenStreetMap attribution. The current map style also draws the `landcover` layer, which Protomaps documents as derived from ESA WorldCover under CC BY 4.0. A suitable attribution for that layer combination is `© OpenStreetMap contributors; ESA WorldCover (CC BY 4.0)`. Check the pack's own terms and provide its HTTPS license or provider URL in the installer. See [Protomaps regional download guidance](https://docs.protomaps.com/basemaps/downloads), [Protomaps data licenses and attribution](https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md), and [OpenStreetMap copyright and license](https://www.openstreetmap.org/copyright).

No regional pack is bundled with the app. The locally generated test pack and user trip data are kept outside the repository.
