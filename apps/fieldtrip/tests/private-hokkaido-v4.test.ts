import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { calculateDay } from "../src/domain/schedule"
import {
  importMarkdownItinerary,
  inspectMarkdownItinerary,
} from "../src/domain/markdown-import"
import { appStoreSchema } from "../src/domain/schema"

const fixturePath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_V4

describe("private Hokkaido V4.0 acceptance fixture", () => {
  it.skipIf(!fixturePath)(
    "imports the supplied draft losslessly while leaving unverified facts unknown",
    () => {
      const source = readFileSync(resolve(fixturePath!), "utf8")
      const preview = inspectMarkdownItinerary(source)
      expect(preview.dayCount).toBe(5)
      expect(preview.activityCount).toBeGreaterThan(50)
      expect(preview.firstMonthDay).not.toBeNull()
      const first = preview.firstMonthDay!
      const trip = importMarkdownItinerary(source, {
        name: preview.suggestedName,
        firstDate: `2027-${String(first.month).padStart(2, "0")}-${String(first.day).padStart(2, "0")}`,
        timezone: preview.suggestedTimezone ?? "Asia/Tokyo",
        fileName: "private-acceptance-fixture.md",
      })
      const baseline = trip.scenarios.find(
        (scenario) => scenario.id === trip.baseScenarioId
      )!
      const activities = baseline.days.flatMap((day) => day.activities)
      const protectedWindows = baseline.days.flatMap(
        (day) => day.protectedWindows
      )
      expect(
        appStoreSchema.safeParse({
          schemaVersion: 1,
          activeTripId: trip.id,
          trips: [trip],
        }).success
      ).toBe(true)
      expect(baseline).toMatchObject({ immutable: true, name: "Maximum plan" })
      expect(baseline.days).toHaveLength(5)
      expect(activities).toHaveLength(preview.activityCount)
      expect(
        activities.every(
          (activity) =>
            activity.fixed === false &&
            activity.placeId === null &&
            activity.durationMinutes === null &&
            activity.openingWindow === null &&
            !activity.transport &&
            !activity.segments
        )
      ).toBe(true)
      expect(
        activities.every(
          (activity) =>
            activity.timeStatus === "planned" ||
            activity.timeStatus === "unknown"
        )
      ).toBe(true)
      expect(
        activities.some(
          (activity) =>
            activity.priority === "strong" && /flexible/i.test(activity.reason)
        )
      ).toBe(true)
      expect(
        protectedWindows.some(
          (window) =>
            window.kind === "nap" &&
            window.start !== null &&
            window.end !== null
        )
      ).toBe(true)
      const dayThreeReadiness = calculateDay(baseline.days[2])
      expect(dayThreeReadiness.issues.some((issue) => issue.code === "planned_window_buffer_unknown" && issue.severity === "unknown" && Number(issue.message) > 0)).toBe(true)
      expect(dayThreeReadiness.issues.some((issue) => issue.code === "route_unknown" && issue.severity === "unknown")).toBe(true)
      expect(dayThreeReadiness.issues.some((issue) => issue.code === "last_departure_unknown" && issue.severity === "unknown")).toBe(true)
      expect(dayThreeReadiness.issues.some((issue) => issue.severity === "blocking")).toBe(false)
      expect(trip.places).toEqual([])
      expect(trip.bookings).toEqual([])
      expect(trip.costs).toEqual([])
      expect(trip.legacySource?.files[0]).toMatchObject({ payload: source })
    }
  )
})
