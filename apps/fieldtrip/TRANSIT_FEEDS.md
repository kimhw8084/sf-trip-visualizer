# Local transit-feed references

Fieldtrip can match a traveler-provided GTFS Schedule ZIP to a transport activity without downloading the feed or sending the itinerary to a routing service. The input stays in browser memory; only the route slice, feed hash, source metadata and chosen schedule facts are stored in the active local scenario.

## Import and review

1. Select a provider-published GTFS Schedule ZIP. A feed can put its `.txt` tables at the archive root or inside one top-level directory. The importer accepts the core agency, stop, route, trip, stop-time and shape tables, plus service calendars, exceptions, frequency windows, feed information and license metadata. It limits the archive to 30 MB compressed and 100 MB expanded.
2. Enter the provider's HTTPS source URL, license URL/name and required attribution. Confirm permission to retain the shape reference. The URLs are recorded as evidence; the importer does not fetch them or independently validate the license.
3. Review the route name, ordered boarding/alighting stop names, platforms, and distances from the activity's sourced endpoints. Each endpoint must be within 2 km. If multiple platforms are nearby, Fieldtrip shows alternatives instead of silently choosing a distant one.
4. Review the selected travel date. Published departures are applied only when the date falls within feed coverage and the calendar or exception says service is active. Times after midnight retain their service-day offset, for example `00:45 (+1d)`. Frequency-based services keep exact departure, arrival and duration unknown.
5. Save a reference into a scenario. The immutable maximum plan is preserved. Route geometry is labeled `reference`; static timetable evidence is explicitly not live. Recheck provider details before travel.

Mode mapping follows only the explicitly supported GTFS route types in the [official Schedule reference](https://gtfs.org/documentation/schedule/reference/#routestxt): tram/light rail, metro, rail, bus, ferry, cable tram, aerial lift, funicular, trolleybus and monorail are mapped to the closest Fieldtrip mode; unsupported types are excluded rather than guessed.

## Evidence boundary

GTFS shapes describe a provider's route line. A stop match and active static calendar do not prove that a specific vehicle is operating now, that the matched point is a station entrance, or that a transfer is accessible. This importer does not establish real-time service, fares, operator stroller/car-seat/seat-belt policies, elevator/toilet/feeding access, last departures, or weather. It does not parse GTFS Pathways, fare products, transfer rules, or accessibility claims. Those facts stay unknown until separately sourced. Static GTFS structure and the distinction between schedule data and live operation are defined by the [official GTFS Schedule specification](https://gtfs.org/documentation/schedule/reference/).

No provider transit feed was acquired for the private Hokkaido itinerary. Its imported transport activities continue to have unknown geometry until a lawful feed or another suitable source is provided and matched.

## Acceptance evidence

- `tests/gtfs.test.ts`: UTF-8 and quoted CSV, nested archive root, service date and exception handling, overnight offsets, frequency-based trips, supported modes, shape cropping, and false-match rejection.
- `tests/e2e/workflows.spec.ts`: synthetic local feed import across Chromium, Firefox, desktop/tablet WebKit and mobile WebKit; no feed/license request, source and license evidence, static/non-live schedule, scenario-only mutation, and immutable-baseline check.
- Rendered desktop and mobile reviews: [`gtfs-route-reference-desktop.png`](./evidence/screenshots/gtfs-route-reference-desktop.png) and [`gtfs-route-reference-mobile.png`](./evidence/screenshots/gtfs-route-reference-mobile.png), using synthetic coordinates and stations only.
