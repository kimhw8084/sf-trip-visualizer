import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import { importV11TripZip } from "../src/domain/fieldtrip-interchange"
import { createConditionalScenario, createScenario, diffFromBaseline, setActivityStatus } from "../src/domain/scenarios"
import { nextTravelCheck } from "../src/domain/schedule"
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
    const sourceItinerary = imported.legacySource?.files.find((file) => file.file === "itinerary.json")?.payload as Record<string, { activities?: { priority?: unknown }[] }> | undefined
    const sourceLockedCount = Object.values(sourceItinerary ?? {}).flatMap((day) => Array.isArray(day.activities) ? day.activities : []).filter((activity) => String(activity.priority ?? "").toUpperCase() === "LOCK").length
    const sourcePlaces = imported.legacySource?.files.find((file) => file.file === "places.json")?.payload as { id?: string; coordinate_status?: string }[] | undefined
    const sourceMappedPlaceIds = (sourcePlaces ?? []).filter((place) => /^sourced_(representative_point|facility_proxy)$/.test(String(place.coordinate_status))).map((place) => place.id).sort()
    const sourceRoutes = imported.legacySource?.files.find((file) => file.file === "routes.json")?.payload as { routes?: unknown[] } | unknown[] | undefined
    const routes = Array.isArray(sourceRoutes) ? sourceRoutes : sourceRoutes && "routes" in sourceRoutes ? sourceRoutes.routes ?? [] : []
    expect({ days: baseline.days.length, activities: activities.length, places: imported.places.length, sourceRoutes: routes.length, bookings: imported.bookings.length })
      .toEqual({ days: 5, activities: 133, places: 65, sourceRoutes: 85, bookings: 13 })
    expect(activities.filter((activity) => activity.fixed)).toHaveLength(sourceLockedCount)
    expect(imported.places.filter((place) => place.coordinate).map((place) => place.id).sort()).toEqual(sourceMappedPlaceIds)
    expect(imported.places.filter((place) => place.coordinate).every((place) => place.coordinateKind === "representative_point" || place.coordinateKind === "facility_proxy")).toBe(true)
    expect(imported.places.filter((place) => place.coordinate).every((place) => place.evidence.find((item) => item.field === "coordinate")?.status === "estimate" && place.evidence.find((item) => item.field === "coordinate")?.note.includes("not a confirmed venue entrance"))).toBe(true)
    expect(activities.filter((activity) => activity.transport).length).toBe(83)
    const importedSublegs = activities.flatMap((activity) => activity.segments ?? [])
    expect(importedSublegs).toHaveLength(2)
    expect(importedSublegs.every((segment) => segment.mode === "walk" && segment.durationMinutes === null && segment.geometry === null && segment.geometryQuality === "unknown")).toBe(true)
    expect(activities.some((activity) => activity.transport?.departureOptions?.length)).toBe(true)
    expect(baseline.days.every((day) => day.legs.length === 0)).toBe(true)
    expect(activities.every((activity) => !activity.transport || activity.transport.geometryQuality === "unknown")).toBe(true)
    expect(activities.some((activity) => Boolean(activity.operationalNotes?.onSite))).toBe(true)
    expect(activities.some((activity) => Boolean(activity.operationalNotes?.action || activity.operationalNotes?.decision))).toBe(true)
    expect(activities.some((activity) => activity.operationalNotes?.onSite && activity.evidenceIds?.some((id) => imported.evidence.some((fact) => fact.id === id)))).toBe(true)
    const nextTransport = activities.find((activity) => activity.transport)!
    const transportDay = baseline.days.find((day) => day.activities.some((activity) => activity.id === nextTransport.id))!
    expect(nextTravelCheck(transportDay, nextTransport)).toBe("geometry_unknown")
    expect(imported.bookings.every((booking) => booking.status === "planned" && booking.confirmationCode === null)).toBe(true)
    expect(imported.places.every((place) => Object.values(place.familyAccess).every((value) => value === null))).toBe(true)

    const candidate = baseline.days.flatMap((day) => day.activities.map((activity, index) => ({ day, activity, index })))
      .find(({ day, activity, index }) => index > 0 && index < day.activities.length - 1 && activity.priority === "optional" && !activity.fixed)
    if (!candidate) throw new Error("No eligible non-fixed activity exists for the local scenario regression.")
    const scenario = createScenario(imported, "Private scenario regression")
    const changed = setActivityStatus(scenario, candidate.activity.id, "skipped", "Local regression")
    const changedDay = changed.days.find((day) => day.id === candidate.day.id)!
    const previous = changedDay.activities.slice(0, candidate.index).reverse().find((activity) => activity.status !== "skipped")
    const next = changedDay.activities.slice(candidate.index + 1).find((activity) => activity.status !== "skipped")
    const reconnect = changedDay.legs.find((leg) => leg.fromActivityId === previous?.id && leg.toActivityId === next?.id)
    const baselineTarget = baseline.days.flatMap((day) => day.activities).find((activity) => activity.id === candidate.activity.id)
    const diff = diffFromBaseline(imported, changed)
    expect({
      editableBranch: !changed.immutable,
      baselinePreserved: baselineTarget?.status === "planned",
      candidateSkipped: changedDay.activities.find((activity) => activity.id === candidate.activity.id)?.status === "skipped",
      diffRecorded: diff.changed.some(({ baseline: original, current }) => original.id === candidate.activity.id && current.status === "skipped"),
      reconnectRequired: reconnect?.reconnectRequired === true,
      geometryUnknown: reconnect?.geometryQuality === "unknown" && reconnect.segments.every((segment) => segment.geometry === null),
      travelDurationUnknown: reconnect?.segments.every((segment) => segment.durationMinutes === null) === true,
    }).toEqual({ editableBranch: true, baselinePreserved: true, candidateSkipped: true, diffRecorded: true, reconnectRequired: true, geometryUnknown: true, travelDurationUnknown: true })

    const alternative = imported.conditionalPlans?.[0]
    if (!alternative) throw new Error("The local private package has no conditional alternative.")
    const conditional = createConditionalScenario(imported, alternative, [candidate.activity.id])
    expect(conditional.conditionalPlanId).toBe(alternative.id)
    expect(conditional.parentScenarioId).toBe(baseline.id)
    expect(conditional.days.flatMap((day) => day.legs).filter((leg) => leg.reconnectRequired).every((leg) => leg.segments.every((segment) => segment.geometry === null && segment.durationMinutes === null))).toBe(true)
  })
})
