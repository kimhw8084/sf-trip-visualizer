import type { Activity, DayPlan, DaySchedule, RouteLeg, ScheduleIssue } from "./model"

function addMinutes(value: string, minutes: number): string {
  const [hours, rest] = value.split(":").map(Number)
  const total = Math.round(hours * 60 + rest + minutes)
  const dayMinutes = ((total % 1440) + 1440) % 1440
  return `${String(Math.floor(dayMinutes / 60)).padStart(2, "0")}:${String(dayMinutes % 60).padStart(2, "0")}`
}

function minutes(value: string | null): number | null {
  if (!value) return null
  const [hours, mins] = value.split(":").map(Number)
  return hours * 60 + mins
}

export function nextTravelCheck(day: DayPlan, activity: Activity): "geometry_unknown" | "connection_unknown" | null {
  if (activity.transport?.geometryQuality === "unknown") return "geometry_unknown"
  const routeIssues = calculateDay(day).issues.filter((issue) => issue.activityId === activity.id)
  if (routeIssues.some((issue) => ["transport_endpoint_mismatch", "route_unknown", "missing_leg", "reconnect_required"].includes(issue.code))) {
    return "connection_unknown"
  }
  return null
}

export function calculateDay(day: DayPlan): DaySchedule {
  const issues: ScheduleIssue[] = []
  const rows = []
  let cursor = day.startTime
  let previous: Activity | null = null

  for (const activity of day.activities) {
    if (activity.status === "skipped") continue
    const leg = previous && day.legs.find((item) => item.fromActivityId === previous?.id && item.toActivityId === activity.id)
    const coveredByTransport = !leg && Boolean(activity.transport || previous?.transport)
    const previousPlace = previous?.transport?.toPlaceId ?? previous?.placeId
    const transportConnects = !previous || !coveredByTransport || (activity.transport
      ? previousPlace === activity.transport.fromPlaceId
      : previous?.transport?.toPlaceId === activity.placeId)
    const knownTravel = leg && !leg.reconnectRequired && leg.segments.every((segment) => segment.durationMinutes !== null)
      ? leg.segments.reduce((sum, segment) => sum + (segment.durationMinutes ?? 0), 0)
      : !leg && transportConnects && activity.transport
        ? activity.durationMinutes
        : !leg && transportConnects && previous?.transport
          ? 0
          : null
    const needsTravel = previous !== null
    if (needsTravel && coveredByTransport && !transportConnects) {
      issues.push({ id: `transport-gap:${previous?.id}:${activity.id}`, activityId: activity.id, severity: "blocking", code: "transport_endpoint_mismatch", message: `${previousPlace ?? "Unknown place"} does not connect to the source endpoint for ${activity.title}.` })
      cursor = null
    } else if (needsTravel && knownTravel === null) {
      issues.push({
        id: `route:${previous?.id}:${activity.id}`,
        activityId: activity.id,
        severity: "unknown",
        code: "route_unknown",
        message: `${previous?.title} → ${activity.title}: travel time or route is unknown.`,
      })
      cursor = null
    } else if (cursor && knownTravel !== null) {
      cursor = addMinutes(cursor, knownTravel)
    }
    if (cursor && activity.delayMinutes > 0) cursor = addMinutes(cursor, activity.delayMinutes)

    if (!leg && needsTravel && !coveredByTransport) {
      issues.push({ id: `gap:${activity.id}`, activityId: activity.id, severity: "blocking", code: "missing_leg", message: `No route record connects to ${activity.title}.` })
    } else if (leg?.reconnectRequired) {
      issues.push({ id: `reconnect:${leg.id}`, activityId: activity.id, severity: "blocking", code: "reconnect_required", message: `A new route from ${previous?.title} to ${activity.title} needs evidence.` })
    }

    const target = minutes(activity.targetStart)
    const actualArrival = cursor
    let arrival = cursor
    if (activity.fixed && target !== null) {
      if (actualArrival !== null && minutes(actualArrival)! > target) {
        issues.push({ id: `late:${activity.id}`, activityId: activity.id, severity: "blocking", code: "fixed_anchor_late", message: `${activity.title} would reach its fixed time late.` })
      }
      arrival = activity.targetStart
    } else if (activity.targetStart) {
      arrival = activity.targetStart
    }

    const dwell = activity.transport ? null : activity.durationMinutes
    const departure = activity.transport
      ? activity.targetEnd ?? (arrival && activity.durationMinutes !== null ? addMinutes(arrival, activity.durationMinutes) : null)
      : arrival && dwell !== null ? addMinutes(arrival, dwell) : activity.targetEnd
    if (activity.targetStart && activity.timeStatus !== "verified") {
      issues.push({ id: `time:${activity.id}`, activityId: activity.id, severity: "unknown", code: "time_not_verified", message: `${activity.title}: planned time needs verification.` })
    }
    if (!activity.transport && activity.durationMinutes === null) {
      issues.push({ id: `dwell:${activity.id}`, activityId: activity.id, severity: "unknown", code: "dwell_unknown", message: `${activity.title}: visit or activity duration is unknown.` })
    }

    if (day.endTime && departure && minutes(departure)! > minutes(day.endTime)!) {
      issues.push({ id: `end:${activity.id}`, activityId: activity.id, severity: "warning", code: "day_end_target", message: `${activity.title} extends past the day end target.` })
    }
    rows.push({ activity, arrival, departure, dwellMinutes: dwell, travelMinutes: activity.transport ? activity.durationMinutes : knownTravel, timingKnown: arrival !== null && (activity.transport ? activity.durationMinutes !== null : dwell !== null) && (!needsTravel || knownTravel !== null) })
    cursor = departure
    previous = activity
  }

  for (const window of day.protectedWindows) {
    if (!window.start || !window.end) {
      issues.push({ id: `protected:${window.kind}`, activityId: null, severity: "unknown", code: "protected_window_unknown", message: `${window.label}: time window is not set.` })
      continue
    }
    const overlapping = rows.find(({ arrival, departure }) => {
      const start = minutes(arrival)
      const end = minutes(departure)
      return start !== null && end !== null && start < minutes(window.end)! && end > minutes(window.start)!
    })
    if (overlapping) {
      issues.push({ id: `protect-conflict:${window.kind}`, activityId: overlapping.activity.id, severity: "blocking", code: "protected_window_conflict", message: `${overlapping.activity.title} overlaps protected ${window.kind} time.` })
    }
  }

  if (day.lastDeparture?.at && day.lastDeparture.source !== "verified") {
    issues.push({ id: `last:${day.id}`, activityId: null, severity: "unknown", code: "last_departure_unverified", message: `${day.lastDeparture.label}: last departure is not verified.` })
  }

  return { rows, issues }
}

export function connectionTiming(day: DayPlan, leg: RouteLeg) {
  const schedule = calculateDay(day)
  const from = schedule.rows.find((row) => row.activity.id === leg.fromActivityId)
  const to = schedule.rows.find((row) => row.activity.id === leg.toActivityId)
  const firstSegment = leg.segments[0]
  const lastSegment = leg.segments.at(-1)
  const durationKnown = leg.segments.length > 0 && !leg.reconnectRequired && leg.segments.every((segment) => segment.durationMinutes !== null)
  const durationMinutes = durationKnown ? leg.segments.reduce((sum, segment) => sum + (segment.durationMinutes ?? 0), 0) : null
  const scheduleWindowKnown = durationKnown && to?.travelMinutes !== null && to?.travelMinutes !== undefined
  return {
    departure: firstSegment?.departure ?? (scheduleWindowKnown ? from?.departure ?? null : null),
    arrival: lastSegment?.arrival ?? (scheduleWindowKnown ? to?.arrival ?? null : null),
    durationMinutes,
    timingSource: firstSegment?.departure || lastSegment?.arrival ? "segment" as const : scheduleWindowKnown ? "planned" as const : "unknown" as const,
  }
}

export function dropFirstActivities(day: DayPlan): Activity[] {
  return [...day.activities]
    .filter((activity) => activity.status === "planned" && !activity.fixed && activity.priority === "optional")
    .sort((a, b) => a.id.localeCompare(b.id))
}
