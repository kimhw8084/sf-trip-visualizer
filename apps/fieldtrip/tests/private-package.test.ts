import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import { importV11TripZip } from "../src/domain/fieldtrip-interchange"
import { appStoreSchema } from "../src/domain/schema"

const packagePath = process.env.FIELDTRIP_PRIVATE_PACKAGE

describe.skipIf(!packagePath)("private family trip acceptance package", () => {
  it("validates the local V11 package and keeps unverified routes and reservations conservative", async () => {
    let store: ReturnType<typeof appStoreSchema.parse>
    try {
      const trip = importV11TripZip(new Uint8Array(await readFile(packagePath!)))
      store = appStoreSchema.parse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] })
    } catch {
      throw new Error("The local private package failed import or schema validation; package details are redacted.")
    }
    const imported = store.trips[0]
    const baseline = imported.scenarios.find((item) => item.id === imported.baseScenarioId)!
    const activities = baseline.days.flatMap((day) => day.activities)
    const sourceRoutes = imported.legacySource?.files.find((file) => file.file === "routes.json")?.payload as { routes?: unknown[] } | unknown[] | undefined
    const routes = Array.isArray(sourceRoutes) ? sourceRoutes : sourceRoutes && "routes" in sourceRoutes ? sourceRoutes.routes ?? [] : []
    expect({ days: baseline.days.length, activities: activities.length, places: imported.places.length, sourceRoutes: routes.length, bookings: imported.bookings.length })
      .toEqual({ days: 5, activities: 133, places: 65, sourceRoutes: 85, bookings: 13 })
    expect(activities.filter((activity) => activity.transport).length).toBe(83)
    expect(baseline.days.every((day) => day.legs.length === 0)).toBe(true)
    expect(activities.every((activity) => !activity.transport || activity.transport.geometryQuality === "unknown")).toBe(true)
    expect(imported.bookings.every((booking) => booking.status === "planned" && booking.confirmationCode === null)).toBe(true)
    expect(imported.places.every((place) => Object.values(place.familyAccess).every((value) => value === null))).toBe(true)
  })
})
