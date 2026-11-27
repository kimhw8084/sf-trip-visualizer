# Competitor capability and task benchmark

## Acceptance-data roles

The private Hokkaido V11 itinerary is the primary family-specific, forward-looking acceptance case. It is loaded only from a local package for private browser checks; its contents, coordinates, screenshots, and booking details are never included in public fixtures or benchmark tasks. The San Francisco trip is a historic migration and regression fixture used to prove lossless preservation. Cross-browser screenshots and public product comparisons use synthetic/public trips so they can be retained without exposing family plans.

## Capability scan

This documentation-only scan uses each vendor's current public help/product pages, checked 2026-11-27. It guides Fieldtrip's upgrade targets; it is not evidence of measured task speed or usability.

| Product | Publicly documented workflow | Fieldtrip coverage / intended advantage | Current gap |
| --- | --- | --- | --- |
| Google Maps | Build directions with up to nine destinations for driving, walking and cycling; public transit and flights do not support multi-destination directions. Stops can be reordered. [Directions and routes](https://support.google.com/maps/answer/144339?hl=en) | Whole-trip/day map remains synchronized with a family timeline, route evidence, dwell and transfer distinctions, and explicit unknowns. External Maps directions remain available from a selected activity. | No live traffic, transit departure lookup, or turn-by-turn navigation inside Fieldtrip. Route geometry requires a user-configured provider and an explicit request. |
| TripIt | Consolidate booking plans into an itinerary; public feature list includes offline access, map view, transportation options, weather and sharing. TripIt Pro adds flight alerts, alternate flights, gate guidance and airport departure reminders. [TripIt and TripIt Pro](https://help.tripit.com/en/support/solutions/articles/103000063396-tripit-or-tripit-pro-) | Local validated import, evidence/freshness labels, scenario branches, family access notes, and private manual booking/cost records. | No email forwarding/auto-ingestion, live flight alerts, airport map integrations, weather provider or family account sync. |
| Wanderlog | Unified dated itinerary and map, time/distance between stops, route optimization, booking import, budgeting, collaboration and packing lists. Its help page describes optimization as a Pro workflow; offline plan access is also Pro. [Planner overview](https://wanderlog.com/plan-a-trip), [route optimization](https://help.wanderlog.com/hc/en-us/articles/13545624787867-Optimize-route), [offline access](https://help.wanderlog.com/hc/en-us/articles/13545182856859-Download-trip-plan-for-offline-access) | Immutable maximum plan, branch-and-compare replanning, local offline map packs, and source-qualified family/operator evidence. | No route optimization yet when inputs are unknown, no shared real-time editing, reservation email parsing, packing checklists or live flight status. |

## Exploratory public UI observations

One public Google Maps task was completed on 2026-11-27 using public Chicago landmarks: start directions from Millennium Park, add Chicago Cultural Center and Lincoln Park Zoo, and display the resulting driving route. The visible result was 16 minutes / 4.6 miles via E Randolph St. The observed UI required six click actions and three text entries. Wall elapsed time from starting Directions through the rendered route was 84.519 seconds. No trip was saved.

This was a successful observation, not a benchmark: elapsed time includes computer-control and tool round trips, and the route result depends on Google's live routing/traffic state. No conclusion about relative speed or usability follows. No external trip was saved, shared, or booked. The Hokkaido package and its coordinates were not used.

A second public task was observed on 2026-11-27 with the same three public Chicago landmarks used in a local Fieldtrip test: Millennium Park, Lincoln Park Zoo, and Chicago Cultural Center, with the Zoo placed before the Cultural Center. Google Maps displayed a driving route of 25 minutes / 8.5 miles at observation time. The recorded interaction used five clicks, three text entries, and one drag. Its 50.668-second computer-control wall time is exploratory and includes browser-tool round trips.

## Measured task comparison

**Status: partial; Q6 is not verified.** A local Fieldtrip task at source SHA `ce6014527b62976308cde9506375d26f1aaad68e` was completed with the same three public places and final order. Starting at the itinerary editor (the trip shell already existed), the recorded workflow used ten clicks and twelve text entries to add three stops with user-sourced coordinates, then reorder the middle stop. Fieldtrip preserved both resulting route legs as unknown geometry and unknown duration because no matching route evidence/provider was configured. It does not fabricate a route line. Google Maps returned its current traffic-dependent driving estimate. Fieldtrip's duration also included 144.153 seconds of computer-control round trips, so it is not comparable to Google's 50.668 seconds; the start boundaries differ, and the products return different levels of information. The UI counts are exploratory, not a controlled usability result. This matched task improves the evidence but does not verify Q6: there is no repeated sample, controlled timing, error-rate comparison, or third-product task, and it does not compare feature-equivalent routing. No trip was saved or shared, and no private itinerary was used.

### Exploratory task record

| Product | Task outcome | UI actions recorded | Route information | Timing interpretation |
| --- | --- | --- | --- | --- |
| Google Maps | Completed; final order Millennium Park → Lincoln Park Zoo → Chicago Cultural Center | 5 clicks, 3 text entries, 1 drag | Traffic-dependent driving route displayed: 25 min / 8.5 mi | 50.668 s computer-control wall time; not product latency |
| Fieldtrip | Completed; same stop order and day map | 10 clicks, 12 text entries, 0 drags; trip shell existed before timing | Two route legs displayed with duration/geometry unknown; no route was fabricated | 144.153 s computer-control wall time; start boundary differs and elapsed time is not comparable |

Suggested common tasks:

1. Add three public synthetic stops to one date, reorder the middle stop, and return to the day map.
2. Find directions for one selected transport connection and identify whether its time and route are current, estimated, or unknown.
3. Skip an optional stop while preserving a baseline and inspect the new connection's uncertainty.

Task 3 may have no equivalent in competitor products; record that as unsupported rather than inventing an analogue. Do not create external trips, accounts, bookings or sharing links during the benchmark.
