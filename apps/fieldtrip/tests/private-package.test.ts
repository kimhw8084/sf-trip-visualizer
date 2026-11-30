import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import { attachHokkaidoReferencePackage, importV11TripZip } from "../src/domain/fieldtrip-interchange"
import { createConditionalScenario, createScenario, diffFromBaseline, setActivityStatus } from "../src/domain/scenarios"
import { nextTravelCheck } from "../src/domain/schedule"
import { appStoreSchema } from "../src/domain/schema"
import { decryptPrivateBackup, encryptPrivateBackup } from "../src/domain/private-backup"
import { parseRouteSourcePreview } from "../src/domain/route-source-preview"

const packagePath = process.env.FIELDTRIP_PRIVATE_PACKAGE
const latestResearchPackagePath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_LATEST_PACKAGE
const latestFieldBookPath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_FIELD_BOOK
const latestFieldBookPackagePath = latestFieldBookPath?.toLowerCase().endsWith(".zip") ? latestFieldBookPath : undefined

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
    const importedLegs = baseline.days.flatMap((day) => day.legs)
    expect(importedLegs.length).toBeGreaterThan(0)
    expect(importedLegs.every((leg) => leg.geometryQuality === "unknown" && leg.segments.every((segment) => segment.geometry === null && segment.durationMinutes === null))).toBe(true)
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

describe.skipIf(!latestResearchPackagePath)("latest private Hokkaido research package", () => {
  it("imports the current five-day plan and retains its selected field-research sources without upgrading unknowns", async () => {
    let imported: ReturnType<typeof importV11TripZip>
    try {
      const packageBytes = new Uint8Array(await readFile(latestResearchPackagePath!))
      expect(packageBytes.byteLength).toBeGreaterThan(10_000_000)
      imported = importV11TripZip(packageBytes)
      appStoreSchema.parse({ schemaVersion: 1, activeTripId: imported.id, trips: [imported] })
    } catch {
      throw new Error("The local latest Hokkaido package failed import or schema validation; package details are redacted.")
    }
    const baseline = imported.scenarios.find((item) => item.id === imported.baseScenarioId)!
    const activities = baseline.days.flatMap((day) => day.activities)
    const sourceFile = (name: string) => imported.legacySource?.files.find((file) => file.file === name)?.payload
    const sourcePlaces = sourceFile("places.json") as { id?: string; name_ko?: string; name_ja?: string; map_query?: string }[] | undefined
    const sourceItinerary = sourceFile("itinerary.json") as Record<string, { activities?: { id?: string; from_place?: string; to_place?: string }[] }> | undefined
    const sourceRoutes = sourceFile("routes.json") as { geometry_status?: string; geometry?: unknown }[] | undefined
    const fields = sourceFile("knowledge/output/current_fields.json") as unknown[] | undefined
    const prices = sourceFile("knowledge/output/prices.json") as unknown[] | undefined
    expect({
      days: baseline.days.length,
      activities: activities.length,
      places: imported.places.length,
      routes: sourceRoutes?.length,
      evidence: imported.evidence.length,
      bookings: imported.bookings.length,
      costs: imported.costs.length,
      alternatives: imported.conditionalPlans?.length,
      fieldRecords: fields?.length,
      priceRecords: prices?.length,
    }).toEqual({
      days: 5,
      activities: 133,
      places: 65,
      routes: 85,
      evidence: 348,
      bookings: 13,
      costs: 13,
      alternatives: 39,
      fieldRecords: 968,
      priceRecords: 455,
    })
    const placeReferences = new Map<string, Set<string>>()
    for (const place of sourcePlaces ?? []) for (const reference of [place.id, place.name_ko, place.name_ja, place.map_query]) {
      const key = String(reference ?? "").normalize("NFKC").replace(/\s+/gu, " ").toLowerCase()
      if (!key || !place.id) continue
      const placeIds = placeReferences.get(key) ?? new Set<string>()
      placeIds.add(place.id)
      placeReferences.set(key, placeIds)
    }
    const resolvePlaceId = (reference: string | undefined) => {
      const key = String(reference ?? "").normalize("NFKC").replace(/\s+/gu, " ").toLowerCase()
      const placeIds = placeReferences.get(key)
      return placeIds?.size === 1 ? [...placeIds][0] ?? null : null
    }
    const sourceActivities = Object.values(sourceItinerary ?? {}).flatMap((day) => day.activities ?? [])
    const expectedPlaceIds = new Map(sourceActivities.map((activity) => [String(activity.id), resolvePlaceId(activity.to_place) ?? resolvePlaceId(activity.from_place)]))
    expect(activities.every((activity) => activity.placeId === expectedPlaceIds.get(activity.id))).toBe(true)
    expect(activities.every((activity) => activity.placeId && imported.places.some((place) => place.id === activity.placeId))).toBe(true)
    expect(sourceRoutes?.every((route) => route.geometry_status === "not_measured" && !Array.isArray(route.geometry))).toBe(true)
    expect(imported.bookings.every((booking) => booking.status === "planned" && booking.confirmationCode === null)).toBe(true)
    expect(activities.filter((activity) => activity.kind === "transport").every((activity) => activity.transport?.geometryQuality === "unknown")).toBe(true)
    expect(imported.legacySource?.files.length).toBeLessThanOrEqual(100)
  })

  it("fits the full imported trip in the encrypted family backup and restores its research records", async () => {
    const imported = importV11TripZip(new Uint8Array(await readFile(latestResearchPackagePath!)))
    const source = JSON.stringify({ schemaVersion: 1, activeTripId: imported.id, trips: [imported] })
    expect(new TextEncoder().encode(source).byteLength).toBeGreaterThan(10_000_000)
    expect(new TextEncoder().encode(source).byteLength).toBeLessThanOrEqual(30_000_000)
    const envelope = await encryptPrivateBackup(source, "local-only-test-passphrase")
    expect((JSON.parse(envelope) as { compression?: string }).compression).toBe("gzip")
    const restored = JSON.parse(await decryptPrivateBackup(envelope, "local-only-test-passphrase")) as {
      trips: Array<{ legacySource?: { files: Array<{ file: string; payload: unknown }> } }>
    }
    const files = restored.trips[0].legacySource?.files ?? []
    expect(files.find((file) => file.file === "knowledge/output/current_fields.json")?.payload).toBeDefined()
    expect(new TextEncoder().encode(envelope).byteLength).toBeLessThan(15_000_000)
  })
})

describe.skipIf(!latestResearchPackagePath || !latestFieldBookPackagePath)("latest private Hokkaido field-book handoff", () => {
  it("attaches the PDF and route references privately without editing the imported plan", async () => {
    let trip: ReturnType<typeof importV11TripZip>
    let fieldBook: Uint8Array
    try {
      trip = importV11TripZip(new Uint8Array(await readFile(latestResearchPackagePath!)))
      fieldBook = new Uint8Array(await readFile(latestFieldBookPackagePath!))
    } catch {
      throw new Error("The local Hokkaido handoff inputs could not be read; package details are redacted.")
    }
    const baselineJson = JSON.stringify(trip.scenarios.find((item) => item.id === trip.baseScenarioId))
    const attached = attachHokkaidoReferencePackage(trip, fieldBook, "Hokkaido V16.42 field-book handoff.zip")
    const bundle = attached.trip.sourceBundles?.at(-1)
    const pdf = bundle?.files.find((file) => file.file === "original.pdf")
    const routes = bundle?.files.find((file) => file.file === "routes.json")?.payload as { geometry?: unknown; source_ids?: unknown }[] | undefined
    expect(attached.addedFiles).toBe(2)
    expect(attached.trip.scenarios.find((item) => item.id === attached.trip.baseScenarioId)).toBeDefined()
    expect(JSON.stringify(attached.trip.scenarios.find((item) => item.id === attached.trip.baseScenarioId))).toBe(baselineJson)
    expect(pdf?.mimeType).toBe("application/pdf")
    expect(typeof pdf?.payload).toBe("string")
    expect(atob(String(pdf?.payload)).slice(0, 5)).toBe("%PDF-")
    expect(routes).toHaveLength(32)
    expect(routes?.every((route) => !Array.isArray(route.geometry) && !route.source_ids)).toBe(true)
    const preview = parseRouteSourcePreview(routes)
    expect(preview?.rows).toHaveLength(32)
    expect(preview?.includesGeometry).toBe(false)
    expect(preview?.includesSourceDate).toBe(false)
    appStoreSchema.parse({ schemaVersion: 1, activeTripId: attached.trip.id, trips: [attached.trip] })
  })
})
