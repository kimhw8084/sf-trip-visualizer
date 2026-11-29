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

## Sapporo and Hokkaido source audit

Checked 2026-11-28. The [Hokkaido Open Data Platform (HODA) transit catalog](https://ckan.hoda.jp/ja/dataset/gtfs-data) lists a [Sapporo City Transportation Bureau GTFS ZIP](https://ckan.hoda.jp/ja/dataset/gtfs-data/resource/3efff7e5-b604-4850-8888-38f0e60bb238). Its catalog metadata identifies Creative Commons Attribution and a last update of 2020-03-24. A local inspection of that public archive (SHA-256 `48b269845e844ec16483b8ee37de5b5fce81216417ec9906883d3d508eaabf6a`) found an explicit 2020-01-01–2020-12-31 feed calendar, eight route rows, 70 stops, 2,584 trips and **no `shapes.txt`**. Every row uses GTFS `route_type=3` even though its Japanese route names describe Sapporo rail lines and streetcar service. The stale calendar, mode mismatch and absent route shapes make it unsuitable for 2027 schedules or route geometry; it is not imported or shown as an active itinerary source.

HODA also lists [Hokkaido Chuo Bus](https://ckan.hoda.jp/en_GB/dataset/gtfs-data/resource/dbadfccc-670e-49b9-be77-c3f346ee3160) and [Jotetsu](https://ckan.hoda.jp/ja/dataset/gtfs-data/resource/fef98fef-6fe2-472f-bde3-9d4f0a509a4a) feeds updated 2026-11-05. Their HODA records request a usage form before using the platform data. Transitland's feed metadata reports a current Chuo Bus version for 2026-11-01–2027-04-30 under CC BY 4.0, but downloading a rehosted GTFS archive requires a paid Transitland plan. No use form was submitted and no restricted feed was downloaded. The [Sapporo City ekibus page](https://www.city.sapporo.jp/s363/45259.html), updated 2026-11-09, reports emergency maintenance; it is not a downloadable static feed. These sources warrant a future operator-compliant review, not a route or timetable claim today.

The supplied private Hokkaido V11 package contains 85 route references and zero route geometry points; all 85 geometry statuses are `not_verified`. Aggregate modes are 65 walk, 7 JR, 6 bus, 3 metro, 2 ropeway and 2 shuttle references. It has 10 sourced representative points, 2 sourced facility proxies, 1 candidate-only point, 22 legacy unverified centroids and 30 unresolved places. Only five transport endpoint pairs currently have both ends accepted under the source-status rules. No itinerary coordinates were sent to an external provider. Its current routes remain geometry-unknown until sourced geometry and required access conditions are available and matched locally.

## Acceptance evidence

- `tests/gtfs.test.ts`: UTF-8 and quoted CSV, nested archive root, service date and exception handling, overnight offsets, frequency-based trips, supported modes, shape cropping, and false-match rejection.
- `tests/e2e/workflows.spec.ts`: synthetic local feed import across Chromium, Firefox, desktop/tablet WebKit and mobile WebKit; no feed/license request, source and license evidence, static/non-live schedule, scenario-only mutation, and immutable-baseline check.
- Rendered desktop and mobile reviews: [`gtfs-route-reference-desktop.png`](./evidence/screenshots/gtfs-route-reference-desktop.png) and [`gtfs-route-reference-mobile.png`](./evidence/screenshots/gtfs-route-reference-mobile.png), using synthetic coordinates and stations only.
- The Sapporo feed archive inspection above is data-source discovery only. It does not make the 2020 feed a lawful current schedule source or a geometry source.
