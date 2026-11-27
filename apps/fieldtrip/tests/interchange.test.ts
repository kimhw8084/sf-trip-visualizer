import { zipSync, strToU8 } from "fflate"
import { describe, expect, it } from "vitest"
import { importV11TripZip } from "../src/domain/fieldtrip-interchange"
import { appStoreSchema } from "../src/domain/schema"

function packageBytes(overrides: Record<string, unknown> = {}) {
  const files: Record<string, unknown> = {
    "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Fixture trip", timezone: "Asia/Tokyo", constraints: {} },
    "itinerary.json": { "2027-02-01": { date: "2027-02-01", activities: [{ id: "ride-1", mode: "jr", from_place: "station-a", to_place: "station-b", start: "09:10", end: "09:40", duration_min: 30, priority: "P0", timing_status: "planned_target", title_ko: "Sample train" }] } },
    "places.json": [
      { id: "station-a", name_ko: "Station A", name_ja: "駅A", coordinate_status: "not_sourced", coordinate: [139, 36] },
      { id: "station-b", name_ko: "Station B", name_ja: "駅B", coordinate_status: "not_sourced", coordinate: [140, 37] },
    ],
    "routes.json": [{ id: "route-1", from: "station-a", to: "station-b", mode: "jr", geometry_status: "not_verified", geometry: [[139, 36], [140, 37]] }],
    "transport.json": [{ id: "transport-1", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Platform unknown" }],
    "evidence.json": [{ id: "source-1", scope: "fixture schedule", url: "https://example.com/", status: "reference" }],
    "activity_runbook.json": [{ activity_id: "ride-1", action: "fixture" }],
    "family.json": { party: { adults: 2, infant_months: 12 }, policy: [] },
    "reservations.json": [{ id: "hotel-fixture", pre_request_candidate: "Fixture hotel", status: "not_booked" }],
    ...overrides,
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(JSON.stringify(value))])))
}

describe("interchange trip package import", () => {
  it("preserves unknown route and booking states without inventing map geometry", () => {
    const trip = importV11TripZip(packageBytes())
    const baseline = trip.scenarios.find((item) => item.id === trip.baseScenarioId)!
    const activity = baseline.days[0].activities[0]
    expect(activity.transport?.mode).toBe("rail")
    expect(activity.transport?.geometryQuality).toBe("unknown")
    expect(baseline.days[0].legs).toHaveLength(0)
    expect(trip.places.every((place) => place.coordinate === null)).toBe(true)
    expect(trip.bookings[0]).toMatchObject({ status: "planned", confirmationCode: null })
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("rejects packages with an unsupported interchange version", () => {
    expect(() => importV11TripZip(packageBytes({ "trip.json": { schema_version: "future-version" } }))).toThrow(/unsupported trip package version/i)
  })

  it("rejects packages without a valid time zone instead of assuming one", () => {
    expect(() => importV11TripZip(packageBytes({ "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Fixture trip" } }))).toThrow(/valid time zone/i)
  })

  it("rejects packages missing required source documents", () => {
    const files: Record<string, unknown> = {
      "trip.json": { schema_version: "hokkaido-interchange-1.1" },
      "itinerary.json": {}, "places.json": [], "routes.json": [], "transport.json": [], "evidence.json": [], "activity_runbook.json": [],
    }
    expect(() => importV11TripZip(zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(JSON.stringify(value))]))))).toThrow(/missing required files/i)
  })
})
