# Competitor capability and task benchmark

## Capability scan

This documentation-only scan uses each vendor's current public help/product pages, checked 2026-11-27. It guides Fieldtrip's upgrade targets; it is not evidence of measured task speed or usability.

| Product | Publicly documented workflow | Fieldtrip coverage / intended advantage | Current gap |
| --- | --- | --- | --- |
| Google Maps | Build directions with up to nine destinations for driving, walking and cycling; public transit and flights do not support multi-destination directions. Stops can be reordered. [Directions and routes](https://support.google.com/maps/answer/144339?hl=en) | Whole-trip/day map remains synchronized with a family timeline, route evidence, dwell and transfer distinctions, and explicit unknowns. External Maps directions remain available from a selected activity. | No live traffic, transit departure lookup, or turn-by-turn navigation inside Fieldtrip. Route geometry requires a user-configured provider and an explicit request. |
| TripIt | Consolidate booking plans into an itinerary; public feature list includes offline access, map view, transportation options, weather and sharing. TripIt Pro adds flight alerts, alternate flights, gate guidance and airport departure reminders. [TripIt and TripIt Pro](https://help.tripit.com/en/support/solutions/articles/103000063396-tripit-or-tripit-pro-) | Local validated import, evidence/freshness labels, scenario branches, family access notes, and private manual booking/cost records. | No email forwarding/auto-ingestion, live flight alerts, airport map integrations, weather provider or family account sync. |
| Wanderlog | Unified dated itinerary and map, time/distance between stops, route optimization, booking import, budgeting, collaboration and packing lists. Its help page describes optimization as a Pro workflow; offline plan access is also Pro. [Planner overview](https://wanderlog.com/plan-a-trip), [route optimization](https://help.wanderlog.com/hc/en-us/articles/13545624787867-Optimize-route), [offline access](https://help.wanderlog.com/hc/en-us/articles/13545182856859-Download-trip-plan-for-offline-access) | Immutable maximum plan, branch-and-compare replanning, local offline map packs, and source-qualified family/operator evidence. | No route optimization yet when inputs are unknown, no shared real-time editing, reservation email parsing, packing checklists or live flight status. |

## Exploratory public UI observation

One public Google Maps task was completed on 2026-11-27 using public Chicago landmarks: start directions from Millennium Park, add Chicago Cultural Center and Lincoln Park Zoo, and display the resulting driving route. The visible result was 16 minutes / 4.6 miles via E Randolph St. The observed UI required six click actions and three text entries. Wall elapsed time from starting Directions through the rendered route was 84.519 seconds. No trip was saved.

This is one successful observation, not a benchmark: elapsed time includes computer-control and tool round trips, the route result depends on Google's live routing/traffic state, and no equivalent Fieldtrip or competitor task was run under the same conditions. No conclusion about relative speed or usability follows. No external trip was saved, shared, or booked. The Hokkaido package and its coordinates were not used.

## Measured task comparison

**Status: not verified.** The observation above provides a concrete Google Maps baseline interaction, but there is no same-task comparison across products, task error count, completion-rate sample, or controlled duration. A follow-up must use a synthetic trip and identical task definition across products, record start/end criteria and taps, and identify any sign-in or paid-feature boundary. It must not use the private Hokkaido package or send its coordinates to a provider.

Suggested common tasks:

1. Add three public synthetic stops to one date, reorder the middle stop, and return to the day map.
2. Find directions for one selected transport connection and identify whether its time and route are current, estimated, or unknown.
3. Skip an optional stop while preserving a baseline and inspect the new connection's uncertainty.

Task 3 may have no equivalent in competitor products; record that as unsupported rather than inventing an analogue. Do not create external trips, accounts, bookings or sharing links during the benchmark.
