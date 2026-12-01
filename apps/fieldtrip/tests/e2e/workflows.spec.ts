import { expect, test, type Locator, type Page } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { readFileSync, statSync } from "node:fs"
import { deflateSync } from "node:zlib"
import { resolve } from "node:path"
import { strToU8, zipSync } from "fflate"
import { inspectMarkdownItinerary } from "../../src/domain/markdown-import"
import { seedLegacyRegressionTrip } from "./legacy-regression-fixture"
import { seedPortlandFamilyTrip } from "./portland-family-fixture"

const privatePackagePath = process.env.FIELDTRIP_PRIVATE_PACKAGE
const latestResearchPackagePath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_LATEST_PACKAGE
const privateExecutionReferencePath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_V16_71_REFERENCE
const latestFieldBookPath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_FIELD_BOOK
const latestFieldBookPackagePath = latestFieldBookPath?.toLowerCase().endsWith(".zip") ? latestFieldBookPath : undefined
const privateHokkaidoV4Path = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_V4
const privateHokkaidoStartDate = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_START_DATE
const localMapPackPath = process.env.FIELDTRIP_LOCAL_MAP_PACK
const basemapRequestCounts = new WeakMap<Page, () => number>()

function hokkaidoAcceptanceStartDate(preview: ReturnType<typeof inspectMarkdownItinerary>) {
  if (!preview.firstMonthDay) return privateHokkaidoStartDate ?? ""
  const year = privateHokkaidoStartDate?.match(/^\d{4}/)?.[0] ?? "2027"
  return `${year}-${String(preview.firstMonthDay.month).padStart(2, "0")}-${String(preview.firstMonthDay.day).padStart(2, "0")}`
}

function basemapRequestCount(page: Page) {
  return basemapRequestCounts.get(page)?.() ?? 0
}

async function activate(page: Page, locator: Locator) {
  const browser = page.context().browser()?.browserType().name()
  const mobileSafari = await page.evaluate(() => /iPhone|iPad|iPod/i.test(navigator.userAgent))
  if (browser === "webkit" && !mobileSafari) {
    await locator.focus()
    await locator.press("Enter")
  } else if (mobileSafari) await locator.tap()
  else await locator.click()
}

async function toggleCheckbox(page: Page, locator: Locator, checked: boolean) {
  const isWebKit = page.context().browser()?.browserType().name() === "webkit"
  if (isWebKit) {
    if (await locator.isChecked() !== checked) {
      await locator.focus()
      await locator.press("Space")
    }
  } else if (checked) await locator.check()
  else await locator.uncheck()
}

async function mockOpenMeteoInPage(page: Page, visitDate: string) {
  await page.evaluate((date) => {
    type WeatherTestWindow = Window & { __fieldtripWeatherRequests?: string[] }
    const testWindow = window as WeatherTestWindow
    testWindow.__fieldtripWeatherRequests = []
    const nativeFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      if (url.origin === "https://api.open-meteo.com") {
        testWindow.__fieldtripWeatherRequests?.push(url.href)
        return new Response(JSON.stringify({ daily: { time: [date], weather_code: [71], temperature_2m_max: [2], temperature_2m_min: [-5], precipitation_probability_max: [60], snowfall_sum: [3], wind_speed_10m_max: [20] } }), { status: 200, headers: { "Content-Type": "application/json" } })
      }
      return nativeFetch(input, init)
    }
  }, visitDate)
}

async function weatherRequestSummary(page: Page) {
  return page.evaluate(() => {
    type WeatherTestWindow = Window & { __fieldtripWeatherRequests?: string[] }
    const urls = (window as WeatherTestWindow).__fieldtripWeatherRequests ?? []
    const params = urls.length ? new URL(urls[urls.length - 1]).searchParams : null
    return {
      count: urls.length,
      keys: params ? [...params.keys()].sort() : [],
      locationAndForecastOnly: Boolean(params?.has("latitude") && params.has("longitude") && params.has("timezone") && !params.has("name") && !params.has("title") && !params.has("notes")),
    }
  })
}

async function mappedPlaceCounts(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const places = trip.places as Array<{ id: string; coordinate: [number, number] | null }>
    const mapped = new Set(places.filter((place) => place.coordinate).map((place) => place.id))
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    return (baseline.days as Array<{ activities: Array<{ placeId?: string | null; status: string }> }>).map((day) =>
      new Set(day.activities.filter((activity) => activity.status !== "skipped" && activity.placeId && mapped.has(activity.placeId)).map((activity) => activity.placeId)).size,
    )
  })
}

async function localActivityStatus(page: Page, activityId: string) {
  return page.evaluate(async (targetId) => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const activities = (scenario.days as Array<{ activities: Array<{ id: string; status: string }> }>).flatMap((day) => day.activities)
    return activities.find((activity) => activity.id === targetId)?.status ?? null
  }, activityId)
}

async function privateStoreSnapshot(page: Page) {
  const json = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    return JSON.stringify(store)
  })
  const store = JSON.parse(json) as { trips: Array<Record<string, unknown>> }
  const summary = store.trips.map((trip) => {
    const scenarios = trip.scenarios as Array<{ id: string; immutable?: boolean; days: Array<{ activities: unknown[] }> }>
    const baseline = scenarios.find((scenario) => scenario.id === trip.baseScenarioId)
    const days = baseline?.days ?? []
    return {
      dayCount: days.length,
      activityCount: days.reduce((sum, day) => sum + day.activities.length, 0),
      placeCount: (trip.places as unknown[]).length,
      bookingCount: (trip.bookings as unknown[]).length,
      sourceBundleCount: (trip.sourceBundles as unknown[] | undefined)?.length ?? 0,
      baselineImmutable: baseline?.immutable === true,
    }
  }).sort((left, right) => left.activityCount - right.activityCount || left.placeCount - right.placeCount)
  return { json, hash: createHash("sha256").update(json).digest("hex"), summary }
}

async function privatePlanFingerprint(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const trip = await new Promise<Record<string, unknown>>((resolveTrip, rejectTrip) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => {
        const store = request.result as { activeTripId: string; trips: Array<Record<string, unknown>> }
        resolveTrip(store.trips.find((item) => item.id === store.activeTripId)!)
      }
      request.onerror = () => rejectTrip(request.error)
    })
    db.close()
    const activePlan = { ...trip }
    delete activePlan.sourceBundles
    const bytes = new TextEncoder().encode(JSON.stringify(activePlan))
    const digest = await crypto.subtle.digest("SHA-256", bytes)
    return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("")
  })
}

function varint(value: number) {
  const bytes: number[] = []
  while (value > 127) { bytes.push((value & 127) | 128); value >>>= 7 }
  bytes.push(value)
  return bytes
}

function encodeValhallaPolyline6(points: [number, number][]) {
  let previousLatitude = 0
  let previousLongitude = 0
  let shape = ""
  const appendDelta = (delta: number) => {
    let value = delta < 0 ? -delta * 2 - 1 : delta * 2
    while (value >= 0x20) {
      shape += String.fromCharCode((0x20 | (value & 0x1f)) + 63)
      value = Math.floor(value / 32)
    }
    shape += String.fromCharCode(value + 63)
  }
  for (const [longitude, latitude] of points) {
    const scaledLatitude = Math.round(latitude * 1_000_000)
    const scaledLongitude = Math.round(longitude * 1_000_000)
    appendDelta(scaledLatitude - previousLatitude)
    appendDelta(scaledLongitude - previousLongitude)
    previousLatitude = scaledLatitude
    previousLongitude = scaledLongitude
  }
  return shape
}

function valhallaFixtureZip() {
  const packageRows: Record<string, unknown> = {
    "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Routing adapter fixture", timezone: "Asia/Tokyo", constraints: {} },
    "itinerary.json": { "2027-02-01": { date: "2027-02-01", activities: [
      { id: "synthetic-rail", mode: "jr", from_place: "station-a", to_place: "station-b", start: "09:10", duration_min: null, priority: "P1", timing_status: "unknown", title_ko: "Synthetic rail leg" },
    ] } },
    "places.json": [
      { id: "station-a", name_ko: "Synthetic origin", name_ja: "Synthetic origin", coordinate_status: "sourced_representative_point", coordinate: [0.001, 0.001] },
      { id: "station-b", name_ko: "Synthetic destination", name_ja: "Synthetic destination", coordinate_status: "sourced_representative_point", coordinate: [0.009, 0.008] },
    ],
    "routes.json": [],
    "transport.json": [{ id: "synthetic-operator-source", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Unknown", exit: "Unknown", status: "unverified" }],
    "evidence.json": [],
    "activity_runbook.json": [],
    "family.json": { party: { adults: 2, infant_months: null }, policy: [] },
  }
  return zipSync(Object.fromEntries(Object.entries(packageRows).map(([name, value]) => [name, strToU8(JSON.stringify(value))])))
}

function routeReferenceFixtureZip() {
  return zipSync({
    "original.pdf": strToU8("%PDF-1.7\nSynthetic source document\n%%EOF"),
    "routes.json": strToU8(JSON.stringify([
      {
        id: "source-row-1",
        title: "Synthetic station connection",
        t: "Source time label",
        mode: "rail",
        travelmode: "transit",
        origin: "Synthetic origin",
        destination: "Synthetic destination",
        plan: "Check the operator timetable before travel.",
        budget: "Fare not verified",
        notes: "No schedule confirmation.",
        url: "https://www.google.com/maps/dir/?api=1&origin=Synthetic+origin&destination=Synthetic+destination&travelmode=transit",
        official: "https://transit.example/route",
        embed: "<iframe>not rendered</iframe>",
      },
      {
        id: "source-row-2",
        title: "Synthetic return option",
        t: "Second source time label",
        mode: "rail",
        travelmode: "transit",
        origin: "Synthetic destination",
        destination: "Synthetic origin",
        notes: "Second route is also unverified.",
      },
    ])),
  })
}

function gtfsFixtureZip() {
  const tables: Record<string, string> = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\na1,Transit fixture,https://transit.example,Asia/Tokyo\n",
    "stops.txt": ["stop_id,stop_name,stop_lat,stop_lon,platform_code", "origin,Fixture origin,0.001,0.001,1", "middle,Fixture mid-stop,0.004,0.004,2", "destination,Fixture destination,0.009,0.008,3"].join("\n"),
    "routes.txt": "route_id,route_short_name,route_long_name,route_type\nr1,JR,Fixture rail line,2\n",
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\nr1,weekday,t1,Fixture destination,0,s1\n",
    "stop_times.txt": ["trip_id,arrival_time,departure_time,stop_id,stop_sequence", "t1,09:10:00,09:10:00,origin,1", "t1,09:20:00,09:21:00,middle,2", "t1,09:40:00,09:40:00,destination,3"].join("\n"),
    "shapes.txt": ["shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence", "s1,0.001,0.001,1", "s1,0.004,0.004,2", "s1,0.008,0.009,3"].join("\n"),
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,0,0,20270201,20270228\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\nTransit fixture,https://transit.example,ja,20270201,20270228,1.0\n",
    "licenses.txt": "license_id,license_url\nCC BY 4.0,https://creativecommons.org/licenses/by/4.0/\n",
  }
  return zipSync(Object.fromEntries(Object.entries(tables).map(([name, value]) => [name, strToU8(value)])))
}

function crc32(value: Buffer) {
  let crc = 0xffffffff
  for (const byte of value) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(type, 4, "ascii")
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length)
  return chunk
}

function syntheticRasterTile() {
  const width = 256
  const height = 256
  const scanlines = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y += 1) scanlines[y * (1 + width * 4)] = 0
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

function minimalRasterPack() {
  const image = syntheticRasterTile()
  const directory = Buffer.from([...varint(1), ...varint(0), ...varint(1), ...varint(image.byteLength), ...varint(1)])
  const metadata = Buffer.from(JSON.stringify({ name: "Synthetic PMTiles fixture", format: "png", bounds: [-180, -85.0511287, 180, 85.0511287] }))
  const rootOffset = 127
  const metadataOffset = rootOffset + directory.byteLength
  const tileDataOffset = metadataOffset + metadata.byteLength
  const result = Buffer.alloc(tileDataOffset + image.byteLength)
  result.write("PMTiles", 0, "ascii")
  result[7] = 3
  const header = new DataView(result.buffer, result.byteOffset, result.byteLength)
  const u64 = (offset: number, value: number) => header.setBigUint64(offset, BigInt(value), true)
  const i32 = (offset: number, value: number) => header.setInt32(offset, Math.round(value * 10_000_000), true)
  u64(8, rootOffset); u64(16, directory.byteLength); u64(24, metadataOffset); u64(32, metadata.byteLength)
  u64(40, 0); u64(48, 0); u64(56, tileDataOffset); u64(64, image.byteLength)
  u64(72, 1); u64(80, 1); u64(88, 1)
  result[96] = 1; result[97] = 1; result[98] = 1; result[99] = 2; result[100] = 0; result[101] = 0
  i32(102, -180); i32(106, -85.0511287); i32(110, 180); i32(114, 85.0511287)
  result[118] = 0; i32(119, 0); i32(123, 0)
  directory.copy(result, rootOffset); metadata.copy(result, metadataOffset); image.copy(result, tileDataOffset)
  return result
}

test.beforeEach(async ({ page }, testInfo) => {
  let basemapRequests = 0
  page.on("request", (request) => {
    if (request.url().startsWith("https://tile.openstreetmap.org/")) basemapRequests += 1
  })
  basemapRequestCounts.set(page, () => basemapRequests)
  await page.route("https://tile.openstreetmap.org/**", (route) => route.abort())
  await page.goto("/", { waitUntil: "domcontentloaded" })
  const isV4ReferenceAttachment = testInfo.title.includes("attaches the private V11 sources to the V4 planning draft")
  const isSapporoFamilyTransfer = testInfo.title.includes("Sapporo trip library")
  const isLatestResearchImport = testInfo.title.includes("latest private Hokkaido research ZIP")
  const isRouteSourcePreview = testInfo.title.includes("field-book route rows")
  if (isLatestResearchImport) return
  if (isRouteSourcePreview) {
    await expect(page.getByRole("heading", { name: "New trip" })).toBeVisible()
    return
  }
  if (testInfo.title === "install metadata and platform icons are complete") return
  if (privatePackagePath && testInfo.titlePath.includes("private local acceptance (package path only)") && !isV4ReferenceAttachment && !isSapporoFamilyTransfer) {
    await page.setViewportSize({ width: 390, height: 844 })
    await activate(page, page.locator(".mobile-nav button:nth-child(5)"))
    await page.locator('input[aria-label="Import data"]').setInputFiles(resolve(privatePackagePath))
    await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)
    expect(basemapRequestCount(page)).toBe(0)
    return
  }
  if (testInfo.title === "fresh install starts with a neutral empty trip") return
  if (isSapporoFamilyTransfer) return
  await seedPortlandFamilyTrip(page)
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
})

test("install metadata and platform icons are complete", async ({ page }) => {
  const install = await page.evaluate(async () => {
    const manifest = await fetch("/manifest.webmanifest").then((response) => response.json()) as {
      display: string
      theme_color: string
      icons: Array<{ src: string; sizes: string; type: string; purpose: string }>
    }
    const icons = await Promise.all(manifest.icons.map(async (icon) => {
      const response = await fetch(icon.src)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const png = icon.type === "image/png" && bytes.length > 24 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      return {
        src: icon.src,
        purpose: icon.purpose,
        ok: response.ok,
        type: response.headers.get("content-type")?.split(";")[0],
        width: png ? header.getUint32(16) : null,
        height: png ? header.getUint32(20) : null,
      }
    }))
    const apple = await fetch("/fieldtrip-apple-touch.png")
    const appleBytes = new Uint8Array(await apple.arrayBuffer())
    const appleHeader = new DataView(appleBytes.buffer, appleBytes.byteOffset, appleBytes.byteLength)
    return { display: manifest.display, themeColor: manifest.theme_color, icons, apple: { ok: apple.ok, width: appleHeader.getUint32(16), height: appleHeader.getUint32(20) } }
  })
  expect(install.display).toBe("standalone")
  expect(install.themeColor).toBe("#fafaf8")
  expect(install.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ src: "/fieldtrip-192.png", purpose: "any", ok: true, type: "image/png", width: 192, height: 192 }),
    expect.objectContaining({ src: "/fieldtrip-512.png", purpose: "any", ok: true, type: "image/png", width: 512, height: 512 }),
    expect.objectContaining({ src: "/fieldtrip-maskable-512.png", purpose: "maskable", ok: true, type: "image/png", width: 512, height: 512 }),
  ]))
  expect(install.apple).toEqual({ ok: true, width: 180, height: 180 })
})

test("fresh install starts with a neutral empty trip", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "New trip" })).toBeVisible()
  await expect(page.getByTestId("empty-itinerary")).toContainText("Add a first stop or import a plan you already have")
  await expect(page.locator(".plan-heading p")).toContainText("1 day · America/Chicago")
  await expect(page.locator(".scenario-select")).toHaveCount(0)
  await expect(page.locator(".date-chip.all-days")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add first stop" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Import itinerary" })).toBeVisible()
  await expect(page.locator(".map-empty-note")).toHaveCount(0)
  await expect(page.locator(".time-scrubber")).toHaveCount(0)
  await expect(page.locator(".map-route-tray")).toHaveCount(0)
  await expect(page.locator(".activity-card")).toHaveCount(0)
  expect(basemapRequestCount(page)).toBe(0)
  const data = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<{ activeTripId: string; trips: Array<{ id: string; name: string; legacySource?: unknown; places: unknown[] }> }>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    return store
  })
  expect(data.activeTripId).toBe("first-run-trip")
  expect(data.trips).toHaveLength(1)
  expect(data.trips[0]).toMatchObject({ id: "first-run-trip", name: "New trip", places: [] })
  expect(data.trips[0].legacySource).toBeUndefined()
})

test("Markdown drafts import locally with route unknowns and editable fixed events", async ({ page }) => {
  const markdown = `# Synthetic family plan\n\nDate/time local Asia/Tokyo.\n\n| Day | Window | Activity | Priority |\n| --- | --- | --- | --- |\n| 1 Mar 10 | 08:00–08:30 | Synthetic train to museum | P0 |\n| 1 | 08:30–09:00 | Synthetic walk to entrance | P1 |\n| 2 Mar 11 | TBD | Synthetic family rest | P1 |`
  await page.locator('input[aria-label="Import data"]').setInputFiles({
    name: "synthetic-plan.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(markdown),
  })
  await expect(page.getByRole("heading", { name: "Review itinerary draft" })).toBeVisible()
  await expect(page.locator(".modal-form")).toContainText("2 days · 3 activities")
  await page.getByLabel("Trip start date").fill("2027-03-10")
  await activate(page, page.getByRole("button", { name: "Import draft" }))
  await expect(page.getByRole("heading", { name: "Synthetic family plan" })).toBeVisible()
  await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(2)
  await expect(page.getByTestId("map-no-sourced-geometry")).toContainText("Names alone do not create pins")
  await expect(page.locator(".activity-card")).toHaveCount(2)
  await expect(page.locator(".activity-card").filter({ hasText: "Synthetic train" })).toContainText("Travel · Unknown")
  await activate(page, page.locator('[data-activity-id="md-activity-1"] .activity-main'))
  const fixed = page.getByTestId("fixed-event-editor")
  await expect(fixed.getByLabel("Why is this fixed?")).toHaveCount(0)
  await toggleCheckbox(page, fixed.getByRole("checkbox", { name: "Fixed event" }), true)
  await expect(fixed.getByLabel("Why is this fixed?")).toBeVisible()
  await fixed.getByLabel("Why is this fixed?").fill("Synthetic timed entry")
  await activate(page, fixed.getByRole("button", { name: "Save fixed event" }))
  await expect(fixed.getByRole("checkbox", { name: "Fixed event" })).toBeChecked()
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Working plan")
  if ((page.viewportSize()?.width ?? 1440) <= 1020) await activate(page, page.locator(".inspector-head button"))
  await activate(page, page.locator(".date-chip:not(.all-days)").nth(1))
  await expect(page.locator(".activity-card")).toContainText("Synthetic family rest")
  expect(basemapRequestCount(page)).toBe(0)
})

test("a V11 reference package attaches to the current trip without changing its itinerary", async ({ page }, testInfo) => {
  const readTripState = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    return {
      id: trip.id,
      scenarios: JSON.stringify(trip.scenarios),
      places: JSON.stringify(trip.places),
      bookings: JSON.stringify(trip.bookings),
      sourceBundleCount: (trip.sourceBundles as unknown[] | undefined)?.length ?? 0,
      tripCount: (store.trips as unknown[]).length,
    }
  })

  const before = await readTripState()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await activate(page, page.getByRole("button", { name: "Add source file" }))
  await page.locator('input[aria-label="Add a source file"]').setInputFiles({
    name: "routing-fixture.zip", mimeType: "application/zip", buffer: Buffer.from(valhallaFixtureZip()),
  })
  await expect(page.locator(".toast-message")).toContainText("Attached 8 source files")
  const attached = await readTripState()
  expect(attached.sourceBundleCount).toBe(1)
  await page.reload()
  await expect(page.locator(".trip-select-wrap select option:checked")).toHaveText("Portland family weekend · test fixture")
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await expect(page.locator(".source-library-heading")).toContainText("8 files")
  await page.locator(".source-search input").fill("Synthetic rail leg")
  const sourceFile = page.locator(".source-file-toggle").filter({ hasText: "routing-fixture.zip / itinerary.json" })
  await expect(sourceFile).toBeVisible()
  await activate(page, sourceFile)
  await expect(page.locator(".source-file-content pre")).toContainText("Synthetic rail leg")
  const sourceAccessibility = await new AxeBuilder({ page }).include(".source-library").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(sourceAccessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/attached-reference-library-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/attached-reference-library-mobile.png", fullPage: false })
  const after = await readTripState()
  expect(after).toMatchObject({
    id: before.id,
    scenarios: before.scenarios,
    places: before.places,
    bookings: before.bookings,
    sourceBundleCount: 1,
    tripCount: before.tripCount,
  })
  expect(basemapRequestCount(page)).toBe(0)
  if (testInfo.project.name === "chromium") {
    await page.getByRole("button", { name: "Undo last change" }).click()
    await expect(page.locator(".toast-message")).toContainText("Last change undone")
    expect(await readTripState()).toMatchObject({ sourceBundleCount: 0, scenarios: before.scenarios, places: before.places, bookings: before.bookings })
  }
})

test("field-book route rows are readable source references and stay out of the plan", async ({ page }, testInfo) => {
  const before = await privateStoreSnapshot(page)
  if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await activate(page, page.getByRole("button", { name: "Add source file" }))
  await page.locator('input[aria-label="Add a source file"]').setInputFiles({
    name: "synthetic-field-book.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(routeReferenceFixtureZip()),
  })
  await expect(page.locator(".toast-message")).toContainText("Attached 2 source files on this device")

  const routeSource = page.locator(".source-file-toggle").filter({ hasText: "synthetic-field-book.zip / routes.json" })
  await expect(routeSource).toBeVisible()
  await activate(page, routeSource)
  const preview = page.getByTestId("route-source-preview")
  await expect(preview).toContainText("2 route references")
  await expect(preview).toContainText("not matched to a day or activity")
  await expect(preview).toContainText("No route geometry is included in these rows.")
  await expect(preview).toContainText("Source freshness is unknown.")
  await expect(preview.getByRole("heading", { name: "Synthetic station connection" })).toBeVisible()
  await expect(preview.locator(".route-source-list > li")).toHaveCount(2)
  const sourceSearch = page.locator(".source-search input")
  await sourceSearch.fill("return option")
  await expect(preview.locator(".route-source-list > li")).toHaveCount(1)
  await expect(preview.getByRole("heading", { name: "Synthetic return option" })).toBeVisible()
  await sourceSearch.fill("")
  await expect(preview.locator(".route-source-list > li")).toHaveCount(2)
  await expect(preview.getByRole("link", { name: "Open directions link" })).toHaveAttribute("href", /^https:\/\/www\.google\.com\/maps\/dir\//)
  await expect(preview.getByRole("link", { name: "Open source link" })).toHaveAttribute("href", "https://transit.example/route")
  await expect(preview.locator("iframe")).toHaveCount(0)

  const after = await privateStoreSnapshot(page)
  const itineraryFields = (snapshot: typeof before) => {
    const store = JSON.parse(snapshot.json) as { activeTripId: string; trips: Array<{ id: string; scenarios: unknown; places: unknown; bookings: unknown; costs: unknown }> }
    const trip = store.trips.find((item) => item.id === store.activeTripId)!
    return { scenarios: trip.scenarios, places: trip.places, bookings: trip.bookings, costs: trip.costs }
  }
  expect(itineraryFields(after)).toEqual(itineraryFields(before))

  const accessibility = await new AxeBuilder({ page }).include(".route-source-preview").analyze()
  expect(accessibility.violations).toEqual([])
  if (["chromium", "mobile-webkit"].includes(testInfo.project.name)) {
    await preview.evaluate((node) => node.scrollIntoView({ block: "start" }))
    await expect(page.locator(".toast-message")).toHaveCount(0)
    const screenshotPath = testInfo.project.name === "chromium"
      ? "evidence/screenshots/route-reference-source-desktop.png"
      : "evidence/screenshots/route-reference-source-mobile.png"
    await page.screenshot({ path: screenshotPath, fullPage: false })
  }
  await activate(page, preview.locator(".route-source-details summary").first())
  await expect(preview).toContainText("Check the operator timetable before travel.")
  await activate(page, preview.locator(".route-source-original summary"))
  await expect(preview.locator(".route-source-original pre")).toContainText("Synthetic origin")
})

test("the supplied Hokkaido V4 itinerary stays private and unverified on import", async ({ page }) => {
  test.skip(!privateHokkaidoV4Path, "Requires the private Hokkaido V4 path.")
  const source = readFileSync(privateHokkaidoV4Path!, "utf8")
  const sourceHash = createHash("sha256").update(source).digest("hex")
  const preview = inspectMarkdownItinerary(source)
  const startDate = hokkaidoAcceptanceStartDate(preview)
  test.skip(!startDate, "The private V4 fixture needs a test-only date anchor.")
  await page.locator('input[aria-label="Import data"]').setInputFiles(privateHokkaidoV4Path!)
  await expect(page.getByRole("heading", { name: "Review itinerary draft" })).toBeVisible()
  await expect(page.locator(".modal-form")).toContainText(`${preview.dayCount} days · ${preview.activityCount} activities`)
  await page.getByLabel("Trip start date").fill(startDate)
  await page.getByLabel("Time zone").fill(preview.suggestedTimezone ?? "Asia/Tokyo")
  await activate(page, page.getByRole("button", { name: "Import draft" }))
  await expect(page.getByRole("heading", { name: preview.suggestedName })).toBeVisible()
  await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)
  await expect(page.getByTestId("map-status")).toContainText("No basemap loaded · trip data stays on this device", { timeout: 30_000 })
  await expect(page.getByTestId("map-status").getByRole("button", { name: "Offline maps" })).toBeVisible()
  await expect(page.getByTestId("map-no-sourced-geometry")).toContainText("Names alone do not create pins")
  const facts = await page.evaluate(async (expectedSourceHash) => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const days = baseline.days as Array<{ protectedWindows: Array<{ kind: string; start: string | null; end: string | null }>; activities: Array<Record<string, unknown>> }>
    const activities = days.flatMap((day) => day.activities)
    const sourceFiles = (trip.legacySource as { files?: Array<{ sha256?: string; payload?: unknown }> } | undefined)?.files ?? []
    const sourceFile = sourceFiles[0]
    const sourcePayload = typeof sourceFile?.payload === "string" ? sourceFile.payload : ""
    const sourceDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sourcePayload))
    const sourcePayloadHash = Array.from(new Uint8Array(sourceDigest), (byte) => byte.toString(16).padStart(2, "0")).join("")
    return {
      immutable: baseline.immutable,
      days: days.length,
      activities: activities.length,
      unverified: activities.every((activity) => activity.fixed === false && activity.placeId === null && activity.durationMinutes === null && activity.openingWindow === null && !activity.transport && !activity.segments),
      flexibleP0: activities.some((activity) => activity.priority === "strong" && /flexible/i.test(String(activity.reason))),
      protectedNap: days.flatMap((day) => day.protectedWindows).some((window) => window.kind === "nap" && window.start && window.end),
      sourcePreserved: sourceFile?.sha256 === expectedSourceHash && sourcePayloadHash === expectedSourceHash,
    }
  }, sourceHash)
  expect(facts).toMatchObject({ immutable: true, days: 5, activities: preview.activityCount, unverified: true, flexibleP0: true, protectedNap: true, sourcePreserved: true })
  await activate(page, page.locator(".date-chip:not(.all-days)").nth(2))
  await activate(page, page.locator(".readiness-panel summary"))
  await expect(page.locator(".readiness-counts")).toContainText("0 blocking")
  await expect(page.locator(".readiness-panel li").first()).toContainText(/planned window transitions touch or overlap/i)
  await expect(page.locator(".readiness-panel")).toContainText(/travel and dwell feasibility remain unknown/i)
  expect(basemapRequestCount(page)).toBe(0)
})

test("map, timeline and inspector stay linked; unknowns are stated", async ({ page }, testInfo) => {
  const targetDayChip = page.locator(".date-chip").nth(2)
  await targetDayChip.scrollIntoViewIfNeeded()
  const hitTarget = await targetDayChip.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return { rect: [rect.x, rect.y, rect.width, rect.height], targetReceivesHit: hit === element || (hit instanceof Element && element.contains(hit)) }
  })
  expect(hitTarget.targetReceivesHit).toBe(true)
  await activate(page, targetDayChip)
  const target = page.locator('.activity-card[data-status="planned"]').first()
  await expect(target).toBeVisible()
  const title = (await target.locator(".activity-copy strong").innerText()).trim()
  await activate(page, target.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await expect(inspector).toContainText(title)
  await expect(inspector.locator("dt").filter({ hasText: "Stroller" })).toBeVisible()
  await expect(inspector.locator(".access-grid > div").first().locator("dd")).toHaveText("Unknown")
  await expect(inspector.locator(".access-grid .evidence-pill")).toHaveCount(0)
  if (await inspector.locator(".opening-hours-section").count()) await expect(inspector.locator(".opening-hours-section .evidence-pill")).toHaveCount(0)
  await expect(inspector).toContainText("Unknown")
  if ((page.viewportSize()?.width ?? 1440) < 600) {
    await activate(page, page.getByRole("button", { name: "Close" }))
    await expect(page.getByRole("complementary", { name: "Selected" })).toHaveCount(0)
    await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  }
  const mapFocus = page.getByRole("button", { name: "Focus point" })
  await expect(mapFocus).toBeVisible()
  const expectedCenter = await mapFocus.getAttribute("data-focus-coordinate")
  await activate(page, mapFocus)
  await expect.poll(() => page.locator(".map-frame").getAttribute("data-map-center")).toBe(expectedCenter)
  await expect(page.locator(".map-status")).toBeVisible()
  await expect(page.locator(".map-route-tray")).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) <= 1020 && (page.viewportSize()?.width ?? 1440) >= 721) {
    await activate(page, inspector.locator(".inspector-head button"))
    await expect(page.locator(".plan-pane")).toBeVisible()
  }
  await activate(page, page.getByRole("button", { name: "All dates" }))
  await expect(page.getByRole("button", { name: "Trip map" })).toHaveClass(/active/)
  await expect(page.locator(".map-status")).toBeVisible()
  const path = `evidence/screenshots/${testInfo.project.name}-desktop-light.png`
  await page.screenshot({ path, fullPage: false })
})

test("timeline design stays legible, connected, and touch-ready", async ({ page }, testInfo) => {
  await expect(page.locator(".map-status")).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('.plan-actions button[aria-label="Review changes"]')).toHaveText("Changes")
  expect(await page.locator(".plan-title-row h1").evaluate((element) => getComputedStyle(element).webkitLineClamp)).toBe("2")
  const typeSizes = await page.evaluate(() => {
    const size = (selector: string) => Number.parseFloat(getComputedStyle(document.querySelector(selector)!).fontSize)
    return {
      microToken: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ft-type-micro")),
      activityTime: size(".activity-time"),
      activityTitle: size(".activity-copy strong"),
      activityMeta: size(".activity-meta"),
      routeMeta: size(".route-row small"),
    }
  })
  expect(typeSizes).toEqual({ microToken: 11, activityTime: 12, activityTitle: 14, activityMeta: 11, routeMeta: 11 })
  await expect(page.locator(".route-row").first()).toBeVisible()
  expect(await page.locator(".activity-card").first().evaluate((element) => getComputedStyle(element).borderRadius)).toBe("0px")
  const activityActions = page.locator(".activity-actions").first()
  const actionBounds = await activityActions.locator("button").first().boundingBox()
  expect(actionBounds?.height).toBeGreaterThanOrEqual((page.viewportSize()?.width ?? 1440) < 600 ? 40 : 34)

  await page.evaluate(() => document.fonts.ready)
  if (testInfo.project.name === "chromium") {
    await page.screenshot({ path: "evidence/screenshots/design-review-desktop.png", fullPage: false })
    await expect(page.locator(".plan-pane")).toHaveScreenshot("fieldtrip-plan-desktop.png", { animations: "disabled", maxDiffPixelRatio: 0.01 })
    const firstActivity = page.locator(".activity-main").first()
    await firstActivity.focus()
    await firstActivity.press("Enter")
    await expect(firstActivity).toHaveAttribute("aria-expanded", "true")
    expect(await firstActivity.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("solid")
    await expect(page.locator(".activity-card.is-selected")).toHaveScreenshot("fieldtrip-selected-stop-keyboard.png", { animations: "disabled", maxDiffPixelRatio: 0.01 })
  }
  if (testInfo.project.name === "mobile-webkit") {
    const originalViewport = page.viewportSize() ?? { width: 390, height: 844 }
    await expect(page.getByRole("button", { name: "fieldtrip", exact: true })).toBeVisible()
    expect((await page.locator(".trip-select-wrap").boundingBox())?.width ?? 0).toBeGreaterThan(220)
    expect(await page.locator(".date-chip.all-days").evaluate((element) => getComputedStyle(element).whiteSpace)).toBe("nowrap")
    await page.setViewportSize({ width: 320, height: 700 })
    expect(await page.locator(".topbar").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect((await page.locator(".trip-select-wrap").boundingBox())?.width ?? 0).toBeGreaterThan(150)
    await page.setViewportSize(originalViewport)
    await page.screenshot({ path: "evidence/screenshots/design-review-mobile.png", fullPage: false })
    await expect(page.locator(".plan-pane")).toHaveScreenshot("fieldtrip-plan-mobile.png", { animations: "disabled", maxDiffPixelRatio: 0.01 })
    await activate(page, page.locator(".activity-main").first())
    const coordinateEditor = page.locator(".inspector .place-coordinate-editor")
    await activate(page, coordinateEditor.locator("summary"))
    const coordinateField = await coordinateEditor.locator('input[name="coordinateLongitude"]').evaluate((element) => ({ fontSize: getComputedStyle(element).fontSize, minHeight: getComputedStyle(element).minHeight }))
    expect(coordinateField).toEqual({ fontSize: "16px", minHeight: "44px" })
    await expect(coordinateEditor).toHaveScreenshot("fieldtrip-map-point-editor-mobile.png", { animations: "disabled", maxDiffPixelRatio: 0.01 })
    await activate(page, page.getByRole("button", { name: "Close", exact: true }))
    await activate(page, page.getByRole("button", { name: "Today", exact: true }))
    const todayAction = await page.locator(".today-actions button").first().boundingBox()
    expect(todayAction?.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
    await activate(page, page.getByRole("button", { name: "Bookings", exact: true }))
    await expect(page.getByRole("heading", { name: "Bookings & trip costs" })).toBeVisible()
    await expect(page.locator(".map-top-controls")).toBeHidden()
    await expect(page.locator(".map-provider-note")).toBeHidden()
    await expect(page.locator(".map-focus-button")).toBeHidden()
    await expect(page.locator(".map-status")).toBeHidden()
    await expect(page.locator(".save-status")).toHaveCSS("display", "none")
    expect(await page.locator(".topbar").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await page.locator(".booking-empty").first().evaluate((element) => element.getBoundingClientRect().height)).toBeLessThanOrEqual(40)
    expect(await page.locator(".cost-total").evaluate((element) => getComputedStyle(element).borderRadius)).toBe("0px")
    await page.screenshot({ path: "evidence/screenshots/design-review-mobile-bookings.png", fullPage: false })
    await expect(page.locator(".booking-panel")).toHaveScreenshot("fieldtrip-bookings-mobile.png", { animations: "disabled", maxDiffPixelRatio: 0.01 })
    const bookingSheet = page.locator(".plan-pane").first()
    const expandedBookingHeight = (await bookingSheet.boundingBox())?.height ?? 0
    expect(expandedBookingHeight).toBeGreaterThan((page.viewportSize()?.height ?? 844) * 0.4)
    expect(expandedBookingHeight).toBeLessThan((page.viewportSize()?.height ?? 844) * 0.55)
    await activate(page, page.getByRole("button", { name: "Add booking" }))
    const bookingDialog = page.getByRole("dialog")
    const bookingTitle = await bookingDialog.locator('input[name="title"]').evaluate((element) => ({ fontSize: getComputedStyle(element).fontSize, minHeight: getComputedStyle(element).minHeight }))
    expect(bookingTitle).toEqual({ fontSize: "16px", minHeight: "44px" })
    await page.screenshot({ path: "evidence/screenshots/design-review-mobile-booking-form.png", fullPage: false })
    await expect(bookingDialog).toHaveScreenshot("fieldtrip-booking-form-mobile.png", { animations: "disabled", maxDiffPixelRatio: 0.01 })
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    const sheetGrip = page.getByRole("separator", { name: "Drag to resize itinerary sheet" })
    await sheetGrip.focus()
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "expanded")
    await sheetGrip.press("ArrowDown")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
    await sheetGrip.press("ArrowUp")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "expanded")
    await sheetGrip.press("ArrowUp")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "full")
    await expect.poll(async () => (await bookingSheet.boundingBox())?.height ?? 0).toBeGreaterThan((page.viewportSize()?.height ?? 844) * 0.8)
    await sheetGrip.press("ArrowDown")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "expanded")
    await sheetGrip.press("ArrowDown")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
    await expect.poll(async () => (await bookingSheet.boundingBox())?.height ?? 0).toBeLessThan((page.viewportSize()?.height ?? 844) * 0.4)
  }
})

test("online map tiles stay off until the user opts in", async ({ page }) => {
  await expect(page.getByTestId("map-status")).toContainText("No basemap loaded · trip data stays on this device")
  await expect(page.getByTestId("map-status")).toContainText("Offline maps")
  await expect(page.locator("#map-provider-note")).toContainText("visible map area")
  expect(basemapRequestCount(page)).toBe(0)

  const onlineMapButton = page.getByRole("button", { name: "Load online map" })
  await expect(onlineMapButton).toBeVisible()
  await activate(page, onlineMapButton)
  await expect.poll(() => basemapRequestCount(page)).toBeGreaterThan(0)
  await expect(page.getByTestId("map-status")).toContainText(/OpenStreetMap · route references|Map unavailable · trip data stays available/)
  await expect(page.locator("#map-provider-note")).toContainText("Trip details stay on this device")

  await activate(page, page.getByRole("button", { name: "OpenStreetMap · online" }))
  await expect(page.getByTestId("map-status")).toContainText("No basemap loaded · trip data stays on this device")
})

test("the missing basemap status opens offline map installation directly", async ({ page }, testInfo) => {
  const status = page.getByTestId("map-status")
  await expect(status).toContainText("No basemap loaded · trip data stays on this device")
  expect(basemapRequestCount(page)).toBe(0)
  if (testInfo.project.name === "chromium") {
    const offlineMaps = status.getByRole("button", { name: "Offline maps" })
    await expect(offlineMaps).toBeVisible()
    const statusBounds = await status.boundingBox()
    const trayBounds = await page.locator(".map-route-tray").boundingBox()
    expect(statusBounds).not.toBeNull()
    expect(trayBounds).not.toBeNull()
    const overlapsTray = statusBounds!.x < trayBounds!.x + trayBounds!.width && statusBounds!.x + statusBounds!.width > trayBounds!.x && statusBounds!.y < trayBounds!.y + trayBounds!.height && statusBounds!.y + statusBounds!.height > trayBounds!.y
    expect(overlapsTray).toBe(false)
    await page.screenshot({ path: "evidence/screenshots/offline-map-no-basemap-desktop.png", fullPage: false })
  }
  if (testInfo.project.name === "mobile-webkit") {
    await activate(page, page.locator(".mobile-nav button").nth(0))
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
      await expect(page.locator(".scrubber-label-short")).toBeVisible()
      await expect(page.locator(".scrubber-label-full")).not.toBeVisible()
      const readBounds = async () => {
        const [statusBounds, trayBounds, scrubberBounds, sheetBounds] = await Promise.all([
          status.boundingBox(),
          page.locator(".map-route-tray").boundingBox(),
          page.locator(".time-scrubber").boundingBox(),
          page.locator("#plan-pane").boundingBox(),
        ])
        return { statusBounds, trayBounds, scrubberBounds, sheetBounds }
      }
      await expect.poll(async () => {
        const { statusBounds, trayBounds, scrubberBounds, sheetBounds } = await readBounds()
        return Boolean(statusBounds && trayBounds && scrubberBounds && sheetBounds
          && statusBounds.y + statusBounds.height <= sheetBounds.y
          && trayBounds.y + trayBounds.height <= sheetBounds.y
          && scrubberBounds.y + scrubberBounds.height <= sheetBounds.y)
      }).toBe(true)
      const { statusBounds, trayBounds, scrubberBounds, sheetBounds } = await readBounds()
      expect(statusBounds).not.toBeNull()
      expect(trayBounds).not.toBeNull()
      expect(scrubberBounds).not.toBeNull()
      expect(sheetBounds).not.toBeNull()
      expect(statusBounds!.height, `Compact status must stay on one row at ${width}px: ${JSON.stringify(statusBounds)}`).toBeLessThan(60)
      const overlaps = (first: NonNullable<typeof statusBounds>, second: NonNullable<typeof trayBounds>) => first.x < second.x + second.width && first.x + first.width > second.x && first.y < second.y + second.height && first.y + first.height > second.y
      expect(overlaps(statusBounds!, trayBounds!)).toBe(false)
      expect(overlaps(statusBounds!, scrubberBounds!), JSON.stringify({ width, statusBounds, scrubberBounds, sheetBounds })).toBe(false)
      expect(overlaps(trayBounds!, scrubberBounds!)).toBe(false)
      if (width === 390) await page.screenshot({ path: "evidence/screenshots/offline-map-no-basemap-mobile.png", fullPage: false })
    }
    await page.setViewportSize({ width: 390, height: 844 })
    const offlineMaps = page.locator(".map-route-tray .map-tray-offline-action")
    await expect(offlineMaps).toBeVisible()
    await activate(page, offlineMaps)
  } else {
    const offlineMaps = status.getByRole("button", { name: "Offline maps" })
    await expect(offlineMaps).toBeVisible()
    await activate(page, offlineMaps)
  }
  await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "more")
  const section = page.getByTestId("offline-map-section")
  await expect(section).toBeVisible()
  await expect(section).toContainText("Install a PMTiles regional pack")
  const sectionHeading = section.getByRole("heading", { name: /Offline & maps|오프라인 및 지도/ })
  await expect(sectionHeading).toBeInViewport({ ratio: 1 })
  await expect.poll(async () => (await section.boundingBox())?.y ?? Number.POSITIVE_INFINITY, { timeout: 5_000 }).toBeLessThan((page.viewportSize()?.height ?? 844) * 0.85)
  const bounds = await section.boundingBox()
  expect(bounds).not.toBeNull()
  expect(basemapRequestCount(page)).toBe(0)
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/offline-map-installation-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/offline-map-installation-mobile.png", fullPage: false })
})

test("a failed online map can be retried without toggling the provider or losing the plan", async ({ page }, testInfo) => {
  if (testInfo.project.name === "tablet-webkit") test.skip()
  if (testInfo.project.name === "mobile-webkit") {
    await activate(page, page.locator(".mobile-nav button").nth(0))
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    const grip = page.getByRole("separator", { name: "Drag to resize itinerary sheet" })
    await grip.focus()
    await grip.press("ArrowUp")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "expanded")
  }
  await page.context().setOffline(true)
  const onlineMapButton = page.getByRole("button", { name: "Load online map" })
  await activate(page, onlineMapButton)
  await expect.poll(() => basemapRequestCount(page)).toBeGreaterThan(0)
  const status = page.getByTestId("map-status")
  await expect(status).toContainText("Map unavailable · trip data stays available", { timeout: 30_000 })
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/map-recovery-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/map-recovery-mobile.png", fullPage: false })
  let mapViewBeforeRetry: { center: string | null; zoom: string | null } | null = null
  if (testInfo.project.name === "chromium") {
    const zoomIn = page.getByRole("button", { name: "Zoom in" })
    const frame = page.locator(".map-frame")
    const initialZoom = await frame.getAttribute("data-map-zoom")
    await activate(page, zoomIn)
    await expect.poll(async () => frame.getAttribute("data-map-zoom")).not.toBe(initialZoom)
    mapViewBeforeRetry = await frame.evaluate((element) => ({ center: element.getAttribute("data-map-center"), zoom: element.getAttribute("data-map-zoom") }))
  }
  const beforeRetry = basemapRequestCount(page)
  const retry = page.getByRole("button", { name: "Retry map" }).first()
  if (testInfo.project.name === "mobile-webkit") {
    const trayRetry = page.locator(".map-tray-retry-action")
    await expect(trayRetry).toBeVisible()
    await expect(trayRetry).toHaveAccessibleName("Retry map")
    await activate(page, trayRetry)
  } else {
    await expect(retry).toBeVisible()
    await activate(page, retry)
  }
  await expect.poll(() => basemapRequestCount(page)).toBeGreaterThan(beforeRetry)
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  await expect(page.locator(".map-provider-pill")).toContainText("OpenStreetMap · online")
  if (mapViewBeforeRetry) {
    const frame = page.locator(".map-frame")
    await expect(frame).toHaveAttribute("data-map-center", mapViewBeforeRetry.center ?? "")
    await expect(frame).toHaveAttribute("data-map-zoom", mapViewBeforeRetry.zoom ?? "")
  }
})

test("readiness opens with issue messages and severity labels", async ({ page }) => {
  const readiness = page.locator(".readiness-panel")
  await expect(readiness.locator("summary")).toContainText("Readiness")
  await expect(readiness.locator("summary")).toContainText("unknown")
  await activate(page, readiness.locator("summary"))
  await expect(readiness.locator("> ul > li").first()).toBeVisible()
  await expect(readiness.locator("> ul")).toContainText(/Blocker|Unknown|Note/)
  await expect(readiness.locator("> ul")).toContainText(/opening|route|departure|time/i)
})

test("opening hours require evidence and save into a branch without changing the baseline", async ({ page }) => {
  const cards = page.locator(".activity-card")
  const inspector = page.getByRole("complementary", { name: "Selected" })
  let venueIndex = -1
  for (let index = 0; index < await cards.count(); index += 1) {
    await activate(page, cards.nth(index).locator(".activity-main"))
    if (await inspector.getByRole("heading", { name: "Opening hours", exact: true }).count()) { venueIndex = index; break }
  }
  expect(venueIndex).toBeGreaterThanOrEqual(0)
  await activate(page, inspector.getByText("Edit hours and source", { exact: true }))
  const editor = inspector.locator(".opening-hours-section .opening-hours-form")
  await editor.getByLabel("Opens").fill("09:00")
  await editor.getByLabel("Closes").fill("17:00")
  await editor.locator("select").first().selectOption("verified")
  await activate(page, editor.getByRole("button", { name: "Save hours" }))
  await expect(editor.getByRole("alert")).toContainText("Verified hours need")
  await editor.locator('input[type="url"]').first().fill("https://example.com/synthetic-opening-hours")
  await editor.locator('input[type="date"]').nth(0).fill("2026-11-27")
  await editor.locator('input[type="date"]').nth(1).fill("2027-04-01")
  await activate(page, editor.getByRole("button", { name: "Save hours" }))
  await expect(inspector.locator(".opening-hours-section .evidence-pill")).toHaveText("verified")
  await expect(inspector.locator(".opening-hours-section")).toContainText("09:00–17:00")
  const toast = inspector.locator(".toast-message")
  await expect(toast).toBeVisible()
  const [toastRect, inspectorBodyRect] = await Promise.all([
    toast.evaluate((node) => node.getBoundingClientRect().toJSON()),
    inspector.locator(".inspector-body").evaluate((node) => node.getBoundingClientRect().toJSON()),
  ])
  expect(toastRect.top).toBeGreaterThanOrEqual(inspectorBodyRect.bottom - 1)
  await expect(page.locator(".scenario-select option", { hasText: "Working plan" })).toHaveCount(1)
  await activate(page, inspector.getByRole("button", { name: "Close" }))
  await activate(page, page.getByRole("button", { name: "Review changes" }))
  await expect(page.locator(".diff-row")).toContainText("Opening hours: Unknown → 09:00–17:00 · verified")
  await page.locator(".scenario-select").selectOption({ label: "Maximum plan" })
  await activate(page, cards.nth(venueIndex).locator(".activity-main"))
  await expect(inspector.locator(".opening-hours-section")).toContainText("Unknown")
})

test("operator timetable facts are sourced per field and never become route geometry or live status", async ({ page }) => {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    const trips = store.trips as Array<{ id: string; activeScenarioId: string; scenarios: Array<{ id: string; days: Array<{ activities: Array<Record<string, unknown>> }> }>; places: Array<{ id: string }> }>
    const trip = trips.find((item) => item.id === store.activeTripId)!
    const scenario = trip.scenarios.find((item) => item.id === trip.activeScenarioId)!
    const activities = scenario.days[0].activities
    const activity = activities[0]
    activity.title = "Synthetic operator timetable leg"
    activity.localTitle = null
    activity.kind = "transport"
    activity.placeId = null
    activity.targetStart = "09:40"
    activity.targetEnd = "10:10"
    activity.durationMinutes = 30
    activity.transport = {
      mode: "bus", fromPlaceId: trip.places[0].id, toPlaceId: trip.places[1].id,
      geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null,
      sourceUrl: null, sourceName: null, navigationUrl: null,
    }
    const transaction = db.transaction("stores", "readwrite")
    transaction.objectStore("stores").put({ ...store, id: "root" })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload()
  const cards = page.locator(".activity-card")
  const target = cards.filter({ hasText: "Synthetic operator timetable leg" }).first()
  await expect(target).toBeVisible()
  await activate(page, target.locator(".activity-main"))
  const inspector = page.locator(".inspector")
  const editorDetails = inspector.getByTestId("operator-schedule-editor")
  await activate(page, editorDetails.locator("summary").first())
  const editor = editorDetails.locator(".operator-schedule-form")
  await editor.getByLabel("Departure").fill("09:40")
  await editor.getByLabel("Boarding stop / stand").fill("North Harbor Transit Center · bay 4")
  await editor.getByLabel("Exit stop").fill("Riverside Market")
  await editor.getByLabel("Fare note").fill("$4 each way; household total not calculated.")
  await editor.getByLabel("Operator rule / note").fill("Static timetable reference; recheck before travel.")
  await editor.getByLabel("Evidence status").selectOption("verified")
  await editor.getByLabel("Source name", { exact: true }).fill("Synthetic Transit Authority · fixture timetable")
  await editor.getByLabel("Official or reference source (HTTPS)", { exact: true }).fill("https://transit.example.org/timetable-winter.pdf")
  await activate(page, editor.getByText("Different fare source", { exact: true }))
  await editor.getByLabel("Fare source name", { exact: true }).fill("Synthetic Transit Authority · fixture fare table")
  await editor.getByLabel("Fare source (HTTPS)", { exact: true }).fill("https://transit.example.org/fare-table.pdf")
  await editor.getByLabel("Checked on").fill("2026-11-30")
  await editor.getByLabel("Recheck after").fill("2027-02-10")
  await activate(page, editor.getByRole("button", { name: "Save timetable facts" }))
  await expect(page.locator(".scenario-select option", { hasText: "Working plan" })).toHaveCount(1)
  await expect(editor).toBeHidden()
  await expect(editorDetails.getByTestId("operator-schedule-edit")).toContainText("Edit timetable facts")
  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trips = store.trips as Array<{ id: string; baseScenarioId: string; activeScenarioId: string; scenarios: Array<{ id: string; days: Array<{ activities: Array<Record<string, unknown>> }> }>; evidence: Array<{ id: string; field: string; status: string; sourceUrl: string | null }> }>
    const trip = trips.find((item) => item.id === store.activeTripId)!
    const getActivity = (scenarioId: string) => trip.scenarios.find((item) => item.id === scenarioId)!.days[0].activities.find((item) => item.title === "Synthetic operator timetable leg")!
    const baseline = getActivity(trip.baseScenarioId)
    const active = getActivity(trip.activeScenarioId)
    const transport = active.transport as { geometryQuality: string; serviceStatus?: string; operatorSchedule?: { departure: string | null; arrival: string | null; durationMinutes: number | null; boardAt: string | null; exitAt: string | null; fareNote: string | null } }
    const facts = trip.evidence.filter((item) => item.field.startsWith("transport.schedule."))
    const unknownFields = new Set(["transport.schedule.arrival", "transport.schedule.durationMinutes"])
    return {
      baselineUnchanged: !((baseline.transport as { operatorSchedule?: unknown } | undefined)?.operatorSchedule),
      activeValues: transport.operatorSchedule,
      geometryQuality: transport.geometryQuality,
      serviceStatus: transport.serviceStatus ?? null,
      evidenceFields: facts.map((item) => item.field).sort(),
      knownFactsSourcedAsVerified: facts.filter((item) => !unknownFields.has(item.field)).every((item) => item.status === "verified" && item.sourceUrl?.startsWith("https://")),
      unknownFactsStayUnknown: facts.filter((item) => unknownFields.has(item.field)).every((item) => item.status === "unknown" && item.sourceUrl === null),
      fareHasIndependentSource: facts.find((item) => item.field === "transport.schedule.fareNote")?.sourceUrl === "https://transit.example.org/fare-table.pdf",
      targetWindow: [active.targetStart, active.targetEnd],
    }
  })
  expect(stored).toMatchObject({
    baselineUnchanged: true,
    activeValues: { departure: "09:40", arrival: null, durationMinutes: null, boardAt: "North Harbor Transit Center · bay 4", exitAt: "Riverside Market" },
    geometryQuality: "unknown",
    serviceStatus: null,
    knownFactsSourcedAsVerified: true,
    unknownFactsStayUnknown: true,
    fareHasIndependentSource: true,
    targetWindow: ["09:40", "10:10"],
  })
  expect(stored.evidenceFields).toEqual([
    "transport.schedule.arrival", "transport.schedule.boardAt", "transport.schedule.departure", "transport.schedule.durationMinutes",
    "transport.schedule.exitAt", "transport.schedule.fareNote", "transport.schedule.operatorPolicy",
  ])
  await activate(page, editorDetails.locator("summary").first())
  await expect(editorDetails.locator(".operator-schedule-saved")).toContainText("09:40")
  await expect(editorDetails.locator(".operator-schedule-saved")).toContainText("Unknown")
  await expect(editorDetails).toContainText(/route geometry/i)
})

test("scenario skip keeps the baseline and inserts an unknown reconnection", async ({ page }, testInfo) => {
  await activate(page, page.locator(".date-chip").nth(4))
  await activate(page, page.getByRole("button", { name: "Explore a scenario" }))
  await page.getByLabel("Scenario name").fill("Low energy day")
  await activate(page, page.getByRole("button", { name: "Create scenario" }))
  const first = page.locator('.activity-card[data-status="planned"]').nth(1)
  await expect(first).toBeVisible()
  await activate(page, first.getByRole("button", { name: "Skip" }))
  const dialog = page.getByRole("dialog")
  if (await dialog.count()) await activate(page, dialog.getByRole("button").last())
  await expect(page.locator(".route-row.is-unknown").first()).toBeVisible()
  await expect(page.getByText(/route geometry is marked unknown|unknown/i).first()).toBeVisible()
  const toast = page.locator(".toast-message")
  await expect(toast).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) <= 720) {
    const [toastRect, sheetRect] = await Promise.all([
      toast.evaluate((node) => node.getBoundingClientRect().toJSON()),
      page.locator(".plan-body").evaluate((node) => node.getBoundingClientRect().toJSON()),
    ])
    expect(toastRect.top).toBeGreaterThanOrEqual(sheetRect.bottom - 1)
  }
  await expect(toast).toHaveText("Plan updated. Reconnected route stays unknown.")
  await page.screenshot({ path: `evidence/screenshots/${testInfo.project.name}-scenario.png`, fullPage: false })
  await page.locator(".scenario-select").selectOption({ label: "Maximum plan" })
  await expect(page.locator('.activity-card[data-status="planned"]').first()).toBeVisible()
})

test("fixed optional activities ask before skipping and keep the baseline", async ({ page }) => {
  const baselineCount = await page.locator(".activity-card").count()
  await activate(page, page.getByRole("button", { name: "Explore a scenario" }))
  await page.getByLabel("Scenario name").fill("Fixed event protection")
  await activate(page, page.getByRole("button", { name: "Create scenario" }))
  await activate(page, page.getByRole("button", { name: "Add activity" }).first())
  const addDialog = page.getByRole("dialog")
  await addDialog.getByLabel("Title").fill("Synthetic fixed appointment")
  await toggleCheckbox(page, addDialog.getByLabel("Fixed event"), true)
  await activate(page, addDialog.getByRole("button", { name: "Save" }))
  const fixedActivity = page.locator(".activity-card").filter({ hasText: "Synthetic fixed appointment" })
  await expect(fixedActivity).toHaveAttribute("data-status", "planned")
  if ((page.viewportSize()?.width ?? 1440) <= 1020) await activate(page, page.locator(".inspector-head button"))
  await expect(fixedActivity).toBeVisible()
  await activate(page, fixedActivity.getByRole("button", { name: "Skip" }))
  await expect(page.getByRole("dialog")).toContainText("fixed event or core experience")
  await activate(page, page.getByRole("button", { name: "Cancel" }))
  await expect(fixedActivity).toHaveAttribute("data-status", "planned")
  await activate(page, fixedActivity.getByRole("button", { name: "Skip" }))
  await activate(page, page.getByRole("dialog").getByRole("button", { name: "Skip this activity" }))
  await expect(fixedActivity).toHaveAttribute("data-status", "skipped")
  await page.locator(".scenario-select").selectOption({ label: "Maximum plan" })
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Maximum plan")
  await expect(page.locator(".activity-card")).toHaveCount(baselineCount)
})

test("new map locations require sourced paired coordinates and stay unverified", async ({ page }) => {
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
  await activate(page, page.locator(".add-activity-button"))
  const dialog = page.getByRole("dialog")
  await dialog.locator('[name="title"]').fill("Synthetic source pin")
  await activate(page, dialog.locator(".place-evidence-fields summary"))
  await dialog.locator('[name="longitude"]').fill("-122.68")
  await dialog.locator('[name="latitude"]').fill("45.52")
  await activate(page, dialog.getByRole("button", { name: "Save" }))
  await expect(dialog.getByRole("alert")).toContainText("HTTPS")
  await dialog.locator('[name="coordinateSource"]').fill("http://example.org/coordinate-test")
  await activate(page, dialog.getByRole("button", { name: "Save" }))
  await expect(dialog.getByRole("alert")).toContainText("HTTPS")
  await dialog.locator('[name="coordinateSource"]').fill("https://example.org/coordinate-test")
  await activate(page, dialog.getByRole("button", { name: "Save" }))

  await expect(page.locator(".inspector")).toContainText("unverified")
  if ((page.viewportSize()?.width ?? 1440) <= 1020) await activate(page, page.locator(".inspector-head button"))
  await expect(page.locator(".activity-card").filter({ hasText: "Synthetic source pin" })).toBeVisible()
  await expect(page.locator(".route-row.is-unknown").first()).toBeVisible()
  const savedPlace = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const added = (scenario.days as Array<{ activities: Array<{ id: string; title: string; placeId: string | null }> }>).flatMap((day) => day.activities).find((activity) => activity.title === "Synthetic source pin")!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === added.placeId)!
    return { coordinate: place.coordinate, coordinateKind: place.coordinateKind, evidence: place.evidence }
  })
  expect(savedPlace).toMatchObject({
    coordinate: [-122.68, 45.52],
    coordinateKind: "representative_point",
    evidence: [expect.objectContaining({ field: "coordinate", status: "unverified", sourceUrl: "https://example.org/coordinate-test" })],
  })
})

test("verified entrance points need dated HTTPS evidence and keep the map focus precise", async ({ page }, testInfo) => {
  const card = page.locator(".activity-card").first()
  await activate(page, card.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  const editor = inspector.locator(".place-coordinate-editor")
  await activate(page, editor.locator("summary"))
  await editor.locator('[name="coordinateLongitude"]').fill("-122.6805")
  await editor.locator('[name="coordinateLatitude"]').fill("45.5205")
  await editor.locator('[name="coordinateKind"]').selectOption("venue_entrance")
  await editor.locator('[name="coordinateStatus"]').selectOption("verified")
  await activate(page, editor.getByRole("button", { name: "Save map point" }))
  await expect(editor.getByRole("alert")).toContainText("Verified coordinates need a point type, HTTPS source and checked date")
  await editor.locator('[name="coordinateSourceUrl"]').fill("https://example.org/synthetic-entrance")
  await editor.locator('[name="coordinateCheckedOn"]').fill("2026-11-28")
  await activate(page, editor.getByRole("button", { name: "Save map point" }))
  await expect(inspector.locator(".place-coordinate-section .evidence-pill")).toHaveText("verified")
  await activate(page, editor.locator("summary"))
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/coordinate-evidence-editor.png", fullPage: false })
  const mapFocus = page.getByRole("button", { name: "Focus point" })
  if ((page.viewportSize()?.width ?? 1440) < 600) {
    await activate(page, inspector.getByRole("button", { name: "Close" }))
    await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  }
  await expect(mapFocus).toHaveAttribute("data-focus-zoom", "17")
  await activate(page, mapFocus)
  await expect.poll(async () => Number(await page.locator(".map-frame").getAttribute("data-map-zoom"))).toBeGreaterThan(16.9)
  await expect(mapFocus).toHaveAttribute("title", "Focus the source-verified venue entrance")
  const savedPoint = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => (item.evidence as Array<Record<string, unknown>>).some((evidence) => evidence.sourceUrl === "https://example.org/synthetic-entrance"))!
    const evidence = (place.evidence as Array<Record<string, unknown>>).find((item) => item.field === "coordinate")!
    return { coordinate: place.coordinate, kind: place.coordinateKind, evidenceStatus: evidence.status, sourceUrl: evidence.sourceUrl, observedAt: evidence.observedAt, validUntil: evidence.validUntil }
  })
  expect(savedPoint).toMatchObject({ coordinate: [-122.6805, 45.5205], kind: "venue_entrance", evidenceStatus: "verified", sourceUrl: "https://example.org/synthetic-entrance", observedAt: "2026-11-28T12:00:00.000Z", validUntil: null })

  if ((page.viewportSize()?.width ?? 1440) < 600) {
    await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
    await activate(page, card.locator(".activity-main"))
  }
  if (await editor.getAttribute("open") === null) await activate(page, editor.locator("summary"))
  await editor.locator('[name="coordinateValidUntil"]').fill("2027-02-28")
  await activate(page, editor.getByRole("button", { name: "Save map point" }))
  await expect(inspector.locator(".place-coordinate-section .evidence-pill")).toHaveText("stale")
  await expect(mapFocus).toHaveAttribute("data-focus-zoom", "13.5")
  await expect(mapFocus).toHaveAttribute("title", "Focus point with stale source evidence")
})

test("mobile map point picking keeps estimates explicit and place targets collision-safe", async ({ page }, testInfo) => {
  test.skip(["tablet-webkit", "webkit"].includes(testInfo.project.name), "Map picking uses a true mobile WebKit touch context and a Chromium pointer context; resizing desktop Safari does not provide either input model reliably.")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.unroute("https://tile.openstreetmap.org/**")
  await page.route("https://tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: syntheticRasterTile() }))
  await activate(page, page.locator(".activity-card .activity-main").first())
  const inspector = page.locator(".inspector")
  await activate(page, inspector.getByRole("button", { name: "Pick on map" }))
  const pickBanner = page.getByRole("region", { name: "Pick a map point" })
  await activate(page, pickBanner.getByRole("button", { name: "Load online map" }))
  await expect.poll(async () => page.locator(".map-frame").getAttribute("data-map-center")).toMatch(/,/)
  await expect(pickBanner.getByRole("button", { name: "Choose map center" })).toBeVisible()
  await expect(pickBanner).toContainText("Tap the map")
  if (testInfo.project.name === "chromium") await expect(pickBanner).toHaveScreenshot("fieldtrip-map-pick-banner-mobile.png", { animations: "disabled", maxDiffPixelRatio: 0.01 })
  const canvas = page.locator(".maplibregl-canvas")
  const canvasBox = await canvas.boundingBox()
  expect(canvasBox).not.toBeNull()
  const point = { x: Math.round(canvasBox!.x + canvasBox!.width / 2) + 24, y: Math.round(canvasBox!.y + canvasBox!.height * 0.4) }
  if (testInfo.project.name === "mobile-webkit") await page.touchscreen.tap(point.x, point.y)
  else await canvas.click({ position: { x: point.x - canvasBox!.x, y: point.y - canvasBox!.y } })
  await expect(pickBanner).toContainText("Estimated representative point · entrance not confirmed")
  await expect(page.locator(".map-pick-preview-marker")).toBeVisible()
  await expect(pickBanner.getByRole("button", { name: "Save estimate" })).toBeVisible()
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id)).toEqual([])
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/map-point-pick-mobile.png", fullPage: false })
  await activate(page, pickBanner.getByRole("button", { name: "Save estimate" }))
  await expect(page.locator(".place-coordinate-section .evidence-pill")).toHaveText("estimate")
  await expect(page.locator(".map-place-hit").first()).toHaveCSS("width", "44px")
})

test("a source PDF stays on this device and leaves the plan unchanged", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "PDF attachment is exercised once in Chromium; schema and hashing are unit tested.")
  await page.setViewportSize({ width: 390, height: 844 })
  const before = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    return { baseline: JSON.stringify(baseline), places: JSON.stringify(trip.places), bookings: JSON.stringify(trip.bookings), bundleCount: (trip.sourceBundles as unknown[] | undefined)?.length ?? 0 }
  })
  await activate(page, page.locator(".mobile-nav button").nth(4))
  await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "more")
  await page.locator('input[aria-label="Add a source file"]').setInputFiles({
    name: "synthetic-routebook.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nSynthetic source document\n%%EOF"),
  })
  const source = page.locator(".source-file").filter({ hasText: "synthetic-routebook.pdf" })
  await expect(source).toBeVisible()
  await activate(page, source.locator(".source-file-toggle"))
  await expect(source.getByRole("link", { name: "Open original PDF" })).toHaveAttribute("href", /^data:application\/pdf;base64,/)
  await expect(page.locator(".toast-message")).toContainText("Attached 1 source files on this device")
  const after = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const bundle = (trip.sourceBundles as Array<Record<string, unknown>>).at(-1)!
    const file = (bundle.files as Array<Record<string, unknown>>)[0]!
    return { baseline: JSON.stringify(baseline), places: JSON.stringify(trip.places), bookings: JSON.stringify(trip.bookings), bundleCount: (trip.sourceBundles as unknown[]).length, file: { name: file.file, mimeType: file.mimeType, payload: file.payload } }
  })
  expect(after).toMatchObject({ ...before, bundleCount: before.bundleCount + 1, file: { name: "synthetic-routebook.pdf", mimeType: "application/pdf", payload: expect.any(String) } })
  expect(Buffer.from(String(after.file.payload), "base64").toString("utf8")).toBe("%PDF-1.7\nSynthetic source document\n%%EOF")
  expect(basemapRequestCount(page)).toBe(0)
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  await page.locator(".toast-message").waitFor({ state: "hidden" })
  await source.evaluate((element) => element.scrollIntoView({ block: "center" }))
  await page.screenshot({ path: "evidence/screenshots/pdf-source-attachment.png", fullPage: false })
})

test("private place photos require a rights declaration and stay inside the local backup", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Photo processing and backup round-trip are exercised once in Chromium.")
  await activate(page, page.locator(".add-activity-button"))
  const activityDialog = page.getByRole("dialog")
  await activityDialog.locator('[name="title"]').fill("Synthetic private photo stop")
  await activate(page, activityDialog.locator(".place-evidence-fields summary"))
  await activityDialog.locator('[name="placeAddress"]').fill("Synthetic local photo fixture")
  await activate(page, activityDialog.getByRole("button", { name: "Save" }))

  const photoEditor = page.locator(".private-photo-editor")
  await expect(photoEditor).toBeVisible()
  await photoEditor.locator("summary").click()
  const pngBase64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 2
    canvas.height = 2
    const context = canvas.getContext("2d")!
    context.fillStyle = "#52745e"
    context.fillRect(0, 0, 2, 2)
    return canvas.toDataURL("image/png").split(",")[1]
  })
  await photoEditor.locator('[name="photo"]').setInputFiles({
    name: "fixture.png",
    mimeType: "image/png",
    buffer: Buffer.from(pngBase64, "base64"),
  })
  await photoEditor.locator('[name="caption"]').fill("Synthetic test image")
  await photoEditor.locator('[name="rights"]').selectOption("permission")
  await photoEditor.locator('[name="rightsConfirmed"]').check()
  await activate(page, photoEditor.getByRole("button", { name: "Save photo" }))
  const photoCard = page.getByTestId("private-photo-item")
  await expect(photoCard).toContainText("Synthetic test image")
  await expect(photoCard.locator("img")).toHaveAttribute("src", /^data:image\/jpeg;base64,/)
  await page.screenshot({ path: "evidence/screenshots/private-photo-attachment.png", fullPage: false })

  const photoStore = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    return { photos: trip.photos as Array<Record<string, unknown>>, placePhotoIds: (trip.places as Array<Record<string, unknown>>).flatMap((place) => place.photoIds as string[]) }
  })
  expect(photoStore.photos).toHaveLength(1)
  expect(photoStore.photos[0]).toMatchObject({ caption: "Synthetic test image", rights: "permission" })
  expect(photoStore.photos[0].dataUrl).toEqual(expect.stringMatching(/^data:image\/jpeg;base64,/))
  expect(photoStore.placePhotoIds).toContain(photoStore.photos[0].id)

  await activate(page, page.locator(".plan-title-row button"))
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".more-panel").getByRole("button", { name: "Export backup" }).click(),
  ])
  const downloadPath = await download.path()
  expect(downloadPath).not.toBeNull()
  const exported = JSON.parse(readFileSync(downloadPath!, "utf8")) as { activeTripId: string; trips: Array<{ id: string; photos?: { id: string; dataUrl: string }[] }> }
  const exportedTrip = exported.trips.find((trip) => trip.id === exported.activeTripId)!
  expect(exportedTrip.photos).toHaveLength(1)
  expect(exportedTrip.photos?.[0].dataUrl).toMatch(/^data:image\/jpeg;base64,/)

  await activate(page, page.getByRole("button", { name: "Remove photo" }))
  await expect(page.getByTestId("private-photo-item")).toHaveCount(0)
})

test("encrypted backup exports and imports only on this device", async ({ page }, testInfo) => {
  if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await expect(page.locator(".map-status")).not.toHaveText("Loading map", { timeout: 15_000 })
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/encrypted-private-backup.png", fullPage: false })
  const backupForm = page.locator(".more-panel form").filter({ has: page.getByLabel("Encrypted backup passphrase (12+ characters)") })
  await backupForm.getByLabel("Encrypted backup passphrase (12+ characters)").fill("winter-train-and-snow")
  await backupForm.getByLabel("Confirm passphrase").fill("winter-train-and-snow")
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    activate(page, backupForm.getByRole("button", { name: "Export encrypted backup" })),
  ])
  expect(download.suggestedFilename()).toMatch(/\.fieldtrip\.enc\.json$/)
  const downloadPath = await download.path()
  expect(downloadPath).not.toBeNull()
  const encryptedText = readFileSync(downloadPath!, "utf8")
  expect(encryptedText).not.toContain("Portland family weekend")

  await page.locator('input[aria-label="Import data"]').setInputFiles(downloadPath!)
  const importDialog = page.getByRole("dialog", { name: "Open encrypted backup" })
  await expect(importDialog).toBeVisible()
  await importDialog.getByLabel("Backup passphrase").fill("winter-train-and-snow")
  await activate(page, importDialog.getByRole("button", { name: "Decrypt & import" }))
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Encrypted private backup decrypted and imported on this device." })).toBeVisible()
})

test("family sync uploads an encrypted snapshot through an explicit conditional WebDAV write", async ({ page }, testInfo) => {
  const remoteMethods: string[] = []
  let uploaded = ""
  let authorizationHeader = ""
  let conditionalHeader = ""
  const server = createServer((request, response) => {
    remoteMethods.push(request.method ?? "")
    response.setHeader("Access-Control-Allow-Origin", request.headers.origin ?? "*")
    response.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
    response.setHeader("Access-Control-Allow-Headers", request.headers["access-control-request-headers"] ?? "authorization, content-type, if-match, if-none-match")
    response.setHeader("Access-Control-Expose-Headers", "ETag")
    response.setHeader("Access-Control-Allow-Private-Network", "true")
    response.setHeader("Vary", "Origin")
    if (request.method === "OPTIONS") { response.writeHead(204).end(); return }
    if (request.method === "GET") { response.writeHead(404).end(); return }
    if (request.method !== "PUT") { response.writeHead(405).end(); return }
    conditionalHeader = String(request.headers["if-none-match"] ?? "")
    authorizationHeader = String(request.headers.authorization ?? "")
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      uploaded = Buffer.concat(chunks).toString("utf8")
      response.setHeader("ETag", '"family-v1"')
      response.writeHead(204).end()
    })
  })
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen)
    server.listen(0, "127.0.0.1", resolveListen)
  })
  const address = server.address() as AddressInfo
  const endpoint = `http://127.0.0.1:${address.port}/family/fieldtrip.enc.json`

  try {
    if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
    else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
    const form = page.locator(".family-sync-form")
    await form.getByLabel("Shared file URL").fill(endpoint)
    const credentialsDisclosure = form.locator("details").first()
    await expect(credentialsDisclosure).not.toHaveAttribute("open", "")
    await activate(page, credentialsDisclosure.locator("summary"))
    await form.getByLabel("Username").fill("family-user")
    await form.getByLabel("Password · not saved").fill("webdav-secret")
    await form.getByLabel("Family passphrase (16+ characters)").fill("family-winter-train-and-snow")
    await activate(page, form.getByRole("button", { name: "Sync family trips" }))
    await expect(form.getByRole("status")).toHaveText("Created the encrypted family copy.")
    expect(remoteMethods).toContain("GET")
    expect(remoteMethods).toContain("PUT")
    expect(conditionalHeader).toBe("*")
    expect(uploaded).not.toContain("Portland family weekend")
    expect(uploaded).not.toContain("family-winter-train-and-snow")
    expect(authorizationHeader).toBe(`Basic ${Buffer.from("family-user:webdav-secret").toString("base64")}`)
    await expect(form.getByLabel("Password · not saved")).toHaveValue("")
    await expect(form.getByLabel("Family passphrase (16+ characters)")).toHaveValue("")
    await form.getByLabel("Shared file URL").fill("https://files.example/family/fieldtrip.enc.json")
    await activate(page, credentialsDisclosure.locator("summary"))
    await expect(credentialsDisclosure).not.toHaveAttribute("open", "")
    await expect(form.getByRole("button", { name: "Sync family trips" })).toHaveCSS("opacity", "1")
    const familySyncA11y = await new AxeBuilder({ page }).include(".family-sync-section").analyze()
    expect(familySyncA11y.violations).toEqual([])
    if (["chromium", "mobile-webkit"].includes(testInfo.project.name)) {
      const screenshotPath = process.env.FIELDTRIP_PRIVATE_PACKAGE
        ? `/tmp/fieldtrip-family-sync-${testInfo.project.name}.png`
        : `evidence/screenshots/family-sync-${testInfo.project.name === "chromium" ? "desktop" : "mobile"}.png`
      await page.locator(".family-sync-section").scrollIntoViewIfNeeded()
      await page.screenshot({ path: screenshotPath, fullPage: false })
    }
  } finally {
    await new Promise<void>((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()))
  }
})

test("undo snapshots survive a reload in the same local browser", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "Persistent history regression runs once against Chromium IndexedDB.")
  const dateChips = page.locator(".date-chip:not(.all-days)")
  const optionalStops = page.locator('.activity-card[data-priority="optional"][data-status="planned"]')
  let dateIndex = -1
  for (let index = 0; index < await dateChips.count(); index += 1) {
    await activate(page, dateChips.nth(index))
    if (await optionalStops.count()) { dateIndex = index; break }
  }
  expect(dateIndex).toBeGreaterThanOrEqual(0)
  await activate(page, page.getByRole("button", { name: "Explore a scenario" }))
  await page.getByLabel("Scenario name").fill("Persistent undo check")
  await activate(page, page.getByRole("button", { name: "Create scenario" }))
  const optionalStop = optionalStops.first()
  await expect(optionalStop).toBeVisible()
  const activityId = (await optionalStop.getAttribute("data-activity-id"))!
  await activate(page, optionalStop.getByRole("button", { name: "Skip" }))
  await expect(page.locator(`.activity-card[data-activity-id="${activityId}"]`)).toHaveAttribute("data-status", "skipped")
  await expect.poll(() => localActivityStatus(page, activityId)).toBe("skipped")

  await page.reload()
  await activate(page, dateChips.nth(dateIndex))
  await expect(page.locator(".scenario-select")).toHaveValue(/.+/)
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Persistent undo check")
  await expect(page.locator(`.activity-card[data-activity-id="${activityId}"]`)).toHaveAttribute("data-status", "skipped")
  await activate(page, page.getByRole("button", { name: "Undo last change" }))
  await expect(page.locator(`.activity-card[data-activity-id="${activityId}"]`)).toHaveAttribute("data-status", "planned")
  await expect(page.getByText("Last change undone.")).toBeVisible()
  await expect.poll(() => localActivityStatus(page, activityId)).toBe("planned")

  await page.reload()
  await activate(page, dateChips.nth(dateIndex))
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Persistent undo check")
  await expect(page.locator(`.activity-card[data-activity-id="${activityId}"]`)).toHaveAttribute("data-status", "planned")
})

test("supported trip ZIP imports privately and branches its conditional alternative", async ({ page }, testInfo) => {
  const packageRows: Record<string, unknown> = {
    "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Fixture trip", timezone: "Asia/Tokyo", constraints: {} },
    "itinerary.json": { "2027-02-01": { date: "2027-02-01", activities: [
      { id: "ride-1", mode: "jr", from_place: "station-a", to_place: "station-b", start: "09:10", end: "09:40", duration_min: 30, priority: "P0", timing_status: "planned_target", title_ko: "Sample train" },
      { id: "park-stop", mode: "stay", from_place: "station-b", to_place: "park", start: "10:00", duration_min: 45, priority: "P2", title_ko: "Park stop", sublegs: [
        { mode: "walk", from_place: "station-b", to_place: "park", duration_min: 5 },
        { mode: "wait", from_place: "station-b", to_place: "park", duration_min: null },
      ] },
      { id: "museum-stop", mode: "stay", to_place: "museum", start: "11:00", duration_min: 60, priority: "P1", title_ko: "Museum stop" },
    ] } },
    "places.json": [
      { id: "station-a", name_ko: "Station A", name_ja: "駅A", coordinate_status: "not_sourced", coordinate: [139, 36] },
      { id: "station-b", name_ko: "Station B", name_ja: "駅B", coordinate_status: "not_sourced", coordinate: [140, 37] },
      { id: "park", name_ko: "Park", name_ja: "公園", coordinate_status: "not_sourced" },
      { id: "museum", name_ko: "Museum", name_ja: "博物館", coordinate_status: "not_sourced" },
    ],
    "routes.json": [{ id: "route-1", from: "station-a", to: "station-b", mode: "jr", geometry_status: "not_verified", geometry: [[139, 36], [140, 37]] }],
    "places.geojson": { type: "FeatureCollection", attribution: "Synthetic fixture only", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [139, 36] }, properties: { status: "reference" } }] },
    "FIELD_BOOK.html": "<html><body><h1>Synthetic Field Book</h1><p>Family logistics notes</p><script>alert('must stay inert')</script></body></html>",
    "transport.json": [{ id: "transport-1", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Platform unknown", exit: "Exit unknown", departures: ["08:15", "09:15"], arrivals: ["08:45"], boarding_cutoff_min: 12, status: "prior timetable" }],
    "evidence.json": [{ id: "source-1", scope: "fixture schedule", url: "https://example.com/", status: "reference" }],
    "activity_runbook.json": [
      { activity_id: "ride-1", action: "Synthetic transfer action." },
      { activity_id: "park-stop", action: "Synthetic arrival note.", decision: "Synthetic keep decision.", place_guide_id: "park", source_ids: ["source-1"] },
    ],
    "place_guides.json": [{ place_id: "park", onsite: "Synthetic family facility note.", decision: "Synthetic field-guide decision.", status: "fixture source label", source_ids: ["source-1"] }],
    "family.json": { party: { adults: 2, infant_months: 12 }, policy: [] },
    "reservations.json": [{ id: "hotel-fixture", pre_request_candidate: "Fixture hotel", status: "not_booked", pre_request_note: "Ask for a crib.", required: "Email the property.", date: "2027-02-02", time: "09:30", price: "1000 JPY", deadline: "2027-01-01", target_sales_open: "2026-12-01", quote_ids: ["hotel-q1"], url: "https://book.example/stay", alternative_url: "https://alt.example/stay" }],
    "alternatives.json": [{ id: "rain-plan", day: "2027-02-01", trigger: "Heavy rain", action: "Choose indoor activities", preserve: ["Museum stop"] }],
  }
  const zipped = zipSync(Object.fromEntries(Object.entries(packageRows).map(([name, value]) => [name, strToU8(JSON.stringify(value))])))
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "fixture-trip.zip", mimeType: "application/zip", buffer: Buffer.from(zipped) })
  await expect(page.locator(".plan-heading h1")).toHaveText("Fixture trip")
  if (testInfo.project.name === "chromium") {
    const readiness = page.locator(".readiness-panel")
    await activate(page, readiness.locator("summary"))
    await expect(readiness.locator("> ul > li").first()).toBeVisible()
    await expect(page.locator(".map-status")).toBeVisible()
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/readiness-issues.png", fullPage: false })
    await activate(page, readiness.locator("summary"))
  }
  await expect(page.getByText("駅B", { exact: true })).toBeVisible()
  await expect(page.getByTestId("map-route-geometry-status")).toContainText(/0 of \d+ connections have geometry|경로 0\/\d+개 지도화/)
  await activate(page, page.locator('.activity-card[data-activity-id="ride-1"] .activity-main'))
  const rideInspector = page.locator(".inspector")
  await expect(rideInspector.locator(".transport-reference")).toContainText("stale")
  await activate(page, rideInspector.locator(".transport-reference summary"))
  await expect(rideInspector.locator(".transport-schedule-options")).toContainText("08:15")
  await expect(rideInspector.locator(".transport-reference")).toContainText("실시간 아님")
  await expect(rideInspector).toContainText("12 min")
  await activate(page, rideInspector.locator(".inspector-head button"))
  await activate(page, page.locator('.activity-card[data-activity-id="park-stop"] .activity-main'))
  const stopInspector = page.locator(".inspector")
  await expect(stopInspector.locator(".transport-subsegments")).toContainText("도보 · 도보")
  await expect(stopInspector.locator(".transport-subsegments")).toContainText("미확인 · 대기")
  await expect(stopInspector.locator(".transport-subsegments")).toContainText("소요 시간 미확인")
  await expect(stopInspector.locator(".operational-guidance")).toContainText("Synthetic family facility note.")
  await expect(stopInspector.locator(".operational-guidance")).toContainText("Synthetic arrival note.")
  await expect(stopInspector.locator(".operational-guidance")).toContainText("Synthetic field-guide decision.")
  await expect(stopInspector.locator(".evidence-item a")).toHaveAttribute("href", "https://example.com/")
  await activate(page, stopInspector.getByText("가족 접근 정보 및 출처 편집", { exact: true }))
  const accessEditor = stopInspector.locator(".family-access-form")
  await accessEditor.locator('[name="accessField"]').selectOption("stroller")
  await accessEditor.locator('[name="accessValue"]').fill("Synthetic stroller entry note.")
  await accessEditor.locator('[name="accessStatus"]').selectOption("verified")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(accessEditor.getByRole("alert")).toContainText("확인된 접근 정보에는 내용, HTTPS 출처, 확인 날짜가 필요합니다.")
  await accessEditor.locator('[name="accessSourceUrl"]').fill("https://example.com/synthetic-stroller-access")
  await accessEditor.locator('[name="accessCheckedOn"]').fill("2026-11-27")
  await accessEditor.locator('[name="accessValidUntil"]').fill("2027-03-01")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(stopInspector.locator(".access-grid > div").first()).toContainText("Synthetic stroller entry note.")
  await expect(stopInspector.locator(".access-grid > div").first().locator(".evidence-pill")).toHaveText("verified")
  await expect(stopInspector.locator(".evidence-item").filter({ hasText: "유모차" }).locator("a")).toHaveAttribute("href", "https://example.com/synthetic-stroller-access")
  await activate(page, stopInspector.getByText("가족 접근 정보 및 출처 편집", { exact: true }))
  const familyAccessA11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(familyAccessA11y.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/family-access-evidence.png", fullPage: false })
  }
  await accessEditor.locator('[name="accessValidUntil"]').fill("2026-12-01")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(stopInspector.locator(".access-grid > div").first().locator(".evidence-pill")).toHaveText("stale")
  await activate(page, stopInspector.getByText("가족 접근 정보 및 출처 편집", { exact: true }))
  await accessEditor.locator('[name="accessValidUntil"]').fill("2027-04-01")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(stopInspector.locator(".access-grid > div").first().locator(".evidence-pill")).toHaveText("verified")
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await stopInspector.locator(".operational-guidance").scrollIntoViewIfNeeded()
    await page.screenshot({ path: "evidence/screenshots/imported-field-guidance.png", fullPage: false })
    await page.screenshot({ path: "evidence/screenshots/transport-breakdown.png", fullPage: false })
  }
  await activate(page, stopInspector.locator(".inspector-head button"))
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  const conditionalAlternatives = page.locator(".package-section").filter({ hasText: "조건별 대안" })
  await activate(page, conditionalAlternatives.locator("summary"))
  await activate(page, page.getByRole("button", { name: "시나리오로 탐색" }))
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Museum stop")
  await expect(dialog).toContainText("公園")
  await expect(dialog.locator(".alternative-stop input").first()).toBeDisabled()
  await toggleCheckbox(page, dialog.locator(".alternative-stop").filter({ hasText: "公園" }).locator("input"), true)
  await activate(page, dialog.getByRole("button", { name: "대안 분기 만들기" }))
  await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "plan")
  await expect(page.locator(".scenario-select option").nth(1)).toHaveText("If: Heavy rain")
  await expect(page.locator('.activity-card[data-activity-id="park-stop"]')).toHaveAttribute("data-status", "skipped")
  await expect(page.locator(".scenario-context")).toContainText("Museum stop")
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(2))
  else await activate(page, page.locator(".desktop-today"))
  await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "today")
  const routeCheck = page.locator(".today-route-check").filter({ hasText: /출발 전 경로 확인|Check before departure/ })
  await expect(routeCheck).toBeVisible()
  await expect(routeCheck).toContainText("미확인")
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/today-return-check.png", fullPage: false })
  }
  await activate(page, page.locator(".brand"))
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/conditional-alternative-flow.png", fullPage: false })
  }
  await page.locator(".scenario-select").selectOption({ index: 0 })
  await expect(page.locator('.activity-card[data-activity-id="park-stop"]')).toHaveAttribute("data-status", "planned")
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  const sourceLibrary = page.locator(".source-library")
  await expect(sourceLibrary).toBeVisible()
  const sourceSearch = sourceLibrary.getByRole("searchbox", { name: /search source material|원본 자료 검색/i })
  await sourceSearch.fill("FeatureCollection")
  await expect(sourceLibrary.locator(".source-file")).toHaveCount(1)
  await activate(page, sourceLibrary.getByRole("button", { name: /places\.geojson/i }))
  await expect(sourceLibrary.locator(".source-file-content pre")).toContainText("FeatureCollection")
  await sourceSearch.fill("FIELD_BOOK.html")
  await expect(sourceLibrary.locator(".source-file")).toHaveCount(1)
  await activate(page, sourceLibrary.getByRole("button", { name: /FIELD_BOOK\.html/i }))
  await expect(sourceLibrary.locator(".source-file-content pre")).toContainText("Synthetic Field Book")
  await expect(sourceLibrary.locator(".source-file-content pre")).not.toContainText("must stay inert")
  await expect(page.locator(".toast-message")).toHaveCount(0)
  await sourceLibrary.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }))
  if (testInfo.project.name === "chromium") {
    const sourceLibraryA11y = await new AxeBuilder({ page }).include(".source-library").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(sourceLibraryA11y.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    await page.screenshot({ path: "evidence/screenshots/imported-source-library.png", fullPage: false })
  }
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/imported-source-library-mobile.png", fullPage: false })
  await page.setViewportSize({ width: 390, height: 844 })
  await activate(page, page.locator(".mobile-nav button").nth(3))
  const booking = page.locator(".booking-item").first()
  await expect(booking).toContainText("Fixture hotel")
  await activate(page, booking.locator("summary"))
  const bookingDetails = booking.locator(".booking-detail-content")
  await expect(bookingDetails).toContainText("Ask for a crib.")
  await expect(bookingDetails).toContainText("Email the property.")
  await expect(bookingDetails).toContainText("Target sales open: 2026-12-01.")
  await expect(bookingDetails).toContainText("Quote references: hotel-q1.")
  await expect(bookingDetails.getByRole("link", { name: /Open booking source|예약 출처 열기/i })).toHaveAttribute("href", "https://book.example/stay")
  await expect(bookingDetails.getByRole("link", { name: /Open alternative source|대체 출처 열기/i })).toHaveAttribute("href", "https://alt.example/stay")
  if (testInfo.project.name === "chromium") {
    const bookingA11y = await new AxeBuilder({ page }).include(".booking-panel").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(bookingA11y.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    await page.screenshot({ path: "evidence/screenshots/imported-booking-detail.png", fullPage: false })
  }
})

test.describe("Valhalla route reference provider flow", () => {
test.use({ serviceWorkers: "block" })

test("route references are explicit, sourced, and separate from schedule facts", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route("https://tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: syntheticRasterTile() }))
  const routeEndpoint = "http://127.0.0.1:4173/routing-fixture"
  let requestCount = 0
  let routeResponded = false
  let requestedLocations: { lon: number; lat: number }[] = []
  await page.context().route("**/routing-fixture/route**", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } })
      return
    }
    requestCount += 1
    const body = route.request().postDataJSON() as { locations: { lon: number; lat: number }[]; costing: string }
    requestedLocations = body.locations
    expect(body.costing).toBe("multimodal")
    const [from, to] = body.locations
    const midpoint: [number, number] = [(from.lon + to.lon) / 2, (from.lat + to.lat) / 2]
    const shape = encodeValhallaPolyline6([[from.lon, from.lat], midpoint, [to.lon, to.lat]])
    await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ trip: { legs: [{ shape, summary: { time: 1_800, length: 3.4 } }] } }) })
    routeResponded = true
  })

  await activate(page, page.getByRole("button", { name: "More", exact: true }))
  await page.getByLabel("Valhalla endpoint URL").fill(routeEndpoint)
  await activate(page, page.getByRole("button", { name: "Save endpoint" }))
  expect(requestCount).toBe(0)
  const syntheticZip = valhallaFixtureZip()
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "routing-fixture.zip", mimeType: "application/zip", buffer: Buffer.from(syntheticZip) })
  await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
  const languageButton = page.locator(".language-button")
  if ((await languageButton.innerText()).trim() === "EN") {
    await activate(page, languageButton)
    await expect(page.locator("html")).toHaveAttribute("lang", "en")
    await expect(languageButton).toContainText("KO")
  }
  await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
  await activate(page, page.locator(".date-chip:not(.all-days)").first())
  const activity = page.locator('.activity-card[data-activity-id="synthetic-rail"]')
  await expect(activity).toBeVisible()
  await activate(page, activity.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await expect(inspector.getByRole("region", { name: "Route reference request" })).toBeVisible()
  await expect(inspector.getByLabel("Routing model")).toHaveValue("multimodal")
  expect(requestCount).toBe(0)
  await activate(page, inspector.getByRole("button", { name: "Request route reference" }))
  await expect.poll(() => requestCount).toBe(1)
  await expect.poll(() => routeResponded).toBe(true)
  await expect(inspector).toContainText("Valhalla route engine")
  expect(requestCount).toBe(1)
  expect(requestedLocations).toEqual([{ lon: 0.001, lat: 0.001 }, { lon: 0.009, lat: 0.008 }])

  const savedRoute = await page.evaluate(async (expectedEndpoint) => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const original = (baseline.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const current = (active.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const route = (current.segments as Array<Record<string, unknown>>).find((item) => item.id === "valhalla-route:synthetic-rail")!
    const before = original.transport as Record<string, unknown>
    const after = current.transport as Record<string, unknown>
    return {
      baselineQuality: before.geometryQuality,
      activeQuality: after.geometryQuality,
      routeQuality: route.geometryQuality,
      durationStatus: route.durationStatus,
      durationMinutes: route.durationMinutes,
      timeFieldsRemainUnknown: route.departure === null && route.arrival === null && route.boardAt === null && route.exitAt === null,
      operatorFactsPreserved: after.boardAt === "Unknown" && after.exitAt === "Unknown" && after.serviceStatus === "unverified" && after.sourceName === before.sourceName,
      activityScheduleUnchanged: current.targetStart === original.targetStart && current.targetEnd === original.targetEnd && current.durationMinutes === original.durationMinutes,
      geometryPoints: (route.geometry as unknown[]).length,
      sourcePresent: route.sourceName === "Valhalla route engine" && route.sourceUrl === expectedEndpoint,
      workingBranch: active.id !== baseline.id,
    }
  }, `${routeEndpoint}/route`)
  expect(savedRoute).toEqual({ baselineQuality: "unknown", activeQuality: "reference", routeQuality: "reference", durationStatus: "estimate", durationMinutes: 30, timeFieldsRemainUnknown: true, operatorFactsPreserved: true, activityScheduleUnchanged: true, geometryPoints: 3, sourcePresent: true, workingBranch: true })
  await activate(page, page.locator(".mobile-nav button").nth(0))
  const activeRouteRow = page.locator(".route-tray-row.active")
  await expect(activeRouteRow).toBeVisible()
  await expect(activeRouteRow).toContainText("Route reference")
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/valhalla-route-reference.png", fullPage: false })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
    await activate(page, page.locator(".mobile-nav button").nth(0))
    await page.setViewportSize({ width: 1440, height: 900 })
    await activate(page, page.getByRole("button", { name: "Load online map" }))
    await expect(page.locator(".map-route-tray")).toContainText("Route reference")
    await expect(page.locator(".map-status")).toContainText("OpenStreetMap · route references")
    await page.screenshot({ path: "evidence/screenshots/valhalla-route-map-desktop.png", fullPage: false })
  }
})

test("local GTFS shapes stay on device and attach a dated schedule reference to a scenario", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const externalRequests: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.hostname === "transit.example" || url.hostname === "creativecommons.org") externalRequests.push(url.href)
  })
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "routing-fixture.zip", mimeType: "application/zip", buffer: Buffer.from(valhallaFixtureZip()) })
  await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
  const languageButton = page.locator(".language-button")
  if ((await languageButton.innerText()).trim() === "EN") await activate(page, languageButton)
  await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
  await activate(page, page.locator(".date-chip:not(.all-days)").first())
  const activity = page.locator('.activity-card[data-activity-id="synthetic-rail"]')
  await activate(page, activity.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await activate(page, inspector.getByText("Match a local GTFS feed", { exact: true }))
  await inspector.getByLabel("GTFS ZIP").setInputFiles({ name: "local-feed.zip", mimeType: "application/zip", buffer: Buffer.from(gtfsFixtureZip()) })
  await expect(inspector.getByText("Transit fixture", { exact: true })).toBeVisible()
  await expect(inspector.getByText(/Read on this device/)).toBeVisible()
  await toggleCheckbox(page, inspector.getByLabel("I have permission to retain this feed data and use its route shapes."), true)
  await activate(page, inspector.getByRole("button", { name: "Find services" }))
  const addReference = inspector.getByRole("button", { name: "Use JR from Fixture origin to Fixture destination" })
  await expect(addReference).toBeVisible()
  await expect(inspector).toContainText("2027-02-01 · Static 09:10–09:40 · not live")
  await activate(page, addReference)
  await expect(inspector).toContainText("Static GTFS route shape")
  await expect(inspector.getByLabel("Why is this fixed?")).toHaveCount(0)
  await expect(inspector).toContainText("Fixture origin · 1")
  expect(externalRequests).toEqual([])

  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const findActivity = (scenario: Record<string, unknown>) => (scenario.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const original = findActivity(baseline)
    const current = findActivity(active)
    const route = (current.segments as Array<Record<string, unknown>>).find((item) => item.id === "gtfs-route-reference:synthetic-rail")!
    const evidence = trip.evidence as Array<Record<string, unknown>>
    const routeEvidence = evidence.find((item) => item.id === (current.evidenceIds as string[]).find((id) => evidence.find((candidate) => candidate.id === id)?.field === "transport_geometry"))!
    const licenseEvidence = evidence.find((item) => (current.evidenceIds as string[]).includes(String(item.id)) && item.field === "transport_geometry_license")!
    return {
      baselineQuality: (original.transport as Record<string, unknown>).geometryQuality,
      routeQuality: route.geometryQuality,
      geometryPoints: (route.geometry as unknown[]).length,
      departure: route.departure,
      arrival: route.arrival,
      durationMinutes: route.durationMinutes,
      durationStatus: route.durationStatus,
      serviceStatus: (current.transport as Record<string, unknown>).serviceStatus,
      boardAt: (current.transport as Record<string, unknown>).boardAt,
      sourceUrl: route.sourceUrl,
      sourceEvidence: routeEvidence?.status,
      sourceValidity: routeEvidence?.validUntil,
      licenseEvidence: licenseEvidence?.status,
      immutableBaseline: baseline.id !== active.id && baseline.immutable === true,
    }
  })
  expect(stored).toMatchObject({
    baselineQuality: "unknown", routeQuality: "reference", geometryPoints: 3,
    departure: "09:10", arrival: "09:40", durationMinutes: 30, durationStatus: "verified",
    serviceStatus: "verified", boardAt: "Fixture origin · 1", sourceUrl: "https://transit.example/",
    sourceEvidence: "verified", sourceValidity: "2027-02-28T12:00:00.000Z", licenseEvidence: "unverified", immutableBaseline: true,
  })
  await activate(page, page.locator(".mobile-nav button").nth(0))
  await expect(page.locator(".map-route-tray")).toContainText("Route reference")
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/gtfs-route-reference-mobile.png", fullPage: false })
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator(".map-route-tray")).toContainText("Route reference")
    await page.screenshot({ path: "evidence/screenshots/gtfs-route-reference-desktop.png", fullPage: false })
  }
})
})

test.describe("private local acceptance (package path only)", () => {
  test("attaches V16.71 action and route-check rows without changing the Japan plan", async ({ page }, testInfo) => {
    test.skip(!privatePackagePath || !privateExecutionReferencePath, "Requires local V11 and V16.71 source-slice paths.")
    test.setTimeout(120_000)
    const before = await privateStoreSnapshot(page)
    const beforePlan = await privatePlanFingerprint(page)

    await activate(page, page.locator(".mobile-nav button").nth(4))
    await activate(page, page.getByRole("button", { name: "원본 파일 추가" }))
    await page.locator('input[aria-label="원본 자료 추가"]').setInputFiles(resolve(privateExecutionReferencePath!))
    await expect(page.locator(".toast-message")).toContainText(/원본 파일 4개.*첨부했습니다/)
    const viewport = testInfo.project.name === "mobile-webkit"
      ? { width: 390, height: 844 }
      : testInfo.project.name === "tablet-webkit"
        ? { width: 810, height: 1080 }
        : { width: 1440, height: 900 }
    await page.setViewportSize(viewport)

    const bookingFile = page.locator(".source-file-toggle").filter({ hasText: /booking_action71\.csv/ })
    await expect(bookingFile).toBeVisible()
    await activate(page, bookingFile)
    const bookingPreview = page.getByTestId("hokkaido-execution-preview-booking-actions")
    await expect(bookingPreview).toBeVisible()
    await expect(bookingPreview.locator(".execution-reference-list > li")).toHaveCount(6)
    await expect(bookingPreview).toContainText("Fieldtrip 예약과 확인 상태는 바뀌지 않았습니다.")
    const bookingAccessibility = await new AxeBuilder({ page }).include(".hokkaido-execution-preview").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(bookingAccessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    const capturePrivateReview = process.env.FIELDTRIP_PRIVATE_VISUAL_REVIEW === "1" && testInfo.project.name === "chromium"
    if (capturePrivateReview) {
      await expect(page.locator(".toast-message")).toHaveCount(0)
      await page.screenshot({ path: "/tmp/fieldtrip-v16-71-booking-actions-private-desktop.png" })
    }

    const routeFile = page.locator(".source-file-toggle").filter({ hasText: /route_query_queue71\.csv/ })
    await expect(routeFile).toBeVisible()
    await activate(page, routeFile)
    const routePreview = page.getByTestId("hokkaido-execution-preview-route-checks")
    await expect(routePreview.locator(".execution-reference-list > li")).toHaveCount(25)
    await expect(routePreview).toContainText("이 릴리스의 경로 선형 필드는 모두 없음으로 표시됩니다. 지도 경로를 추가하지 않았습니다.")
    await expect(routePreview).toContainText("일정, 시간, 지도 선형은 바뀌지 않았습니다.")
    const routeAccessibility = await new AxeBuilder({ page }).include(".hokkaido-execution-preview").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(routeAccessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    if (capturePrivateReview) {
      await expect(page.locator(".toast-message")).toHaveCount(0)
      await page.screenshot({ path: "/tmp/fieldtrip-v16-71-route-checks-desktop-private.png" })
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(routePreview).toBeVisible()
      await page.screenshot({ path: "/tmp/fieldtrip-v16-71-route-checks-mobile-private.png" })
    }

    const endpointFile = page.locator(".source-file-toggle").filter({ hasText: /route_endpoints69\.csv/ })
    await expect(endpointFile).toBeVisible()
    await activate(page, endpointFile)
    const endpointPreview = page.getByTestId("hokkaido-execution-preview-endpoint-candidates")
    await expect(endpointPreview.locator(".execution-reference-list > li")).toHaveCount(7)
    await expect(endpointPreview).toContainText("장소 핀, 출입구, 경로 선형은 바뀌지 않았습니다.")
    await activate(page, endpointPreview.locator(".execution-reference-row summary").first())
    const firstEndpointRow = endpointPreview.locator(".execution-reference-row").first()
    await expect(firstEndpointRow).toHaveAttribute("open", "")
    await expect(firstEndpointRow.locator(".execution-reference-fields")).toBeVisible()
    await expect(firstEndpointRow.locator(".execution-reference-fields dt").filter({ hasText: /^출발 위도$/ })).toBeVisible()
    if (capturePrivateReview) await page.screenshot({ path: "/tmp/fieldtrip-v16-71-endpoint-candidates-mobile-private.png" })
    const endpointAccessibility = await new AxeBuilder({ page }).include(".hokkaido-execution-preview").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(endpointAccessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])

    const accessibility = await new AxeBuilder({ page }).include(".hokkaido-execution-preview").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(accessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    const after = await privateStoreSnapshot(page)
    expect(await privatePlanFingerprint(page)).toBe(beforePlan)
    expect(after.summary[0]?.sourceBundleCount).toBe((before.summary[0]?.sourceBundleCount ?? 0) + 1)
    expect(basemapRequestCount(page)).toBe(0)
  })

  test("imports the latest private Hokkaido research ZIP and exposes its field index", async ({ page }, testInfo) => {
    test.skip(!latestResearchPackagePath, "Requires the latest local Hokkaido research package path.")
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 390, height: 844 })
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await page.locator('input[aria-label="Import data"]').setInputFiles(resolve(latestResearchPackagePath!))
    await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)
    expect(basemapRequestCount(page)).toBe(0)
    const imported = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<{ activeTripId: string; trips: Record<string, unknown>[] }>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = store.trips.find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Record<string, unknown>[]).find((item) => item.id === trip.baseScenarioId)!
      const days = baseline.days as Record<string, unknown>[]
      const activities = days.flatMap((day) => day.activities as Record<string, unknown>[])
      const files = (trip.legacySource as { files: { file: string; payload: unknown }[] }).files
      const sourceFile = (name: string) => files.find((file) => file.file === name)?.payload
      const routes = sourceFile("routes.json") as { geometry_status?: string; geometry?: unknown }[]
      const fields = sourceFile("knowledge/output/current_fields.json") as unknown[]
      const prices = sourceFile("knowledge/output/prices.json") as unknown[]
      const mealResearch = sourceFile("v1622/meal_dossier.json") as { candidates?: unknown[] }[] | undefined
      const bookings = trip.bookings as { status: string; confirmationCode: string | null }[]
      return {
        days: days.length,
        activities: activities.length,
        places: (trip.places as unknown[]).length,
        routes: routes.length,
        evidence: (trip.evidence as unknown[]).length,
        bookings: bookings.length,
        confirmedBookings: bookings.filter((item) => item.status === "confirmed" || item.status === "reserved" || item.confirmationCode !== null).length,
        fieldRecords: fields.length,
        priceRecords: prices.length,
        mealResearchSlots: mealResearch?.length ?? 0,
        mealResearchOptions: mealResearch?.reduce((total, slot) => total + (slot.candidates?.length ?? 0), 0) ?? 0,
        routesWithGeometry: routes.filter((route) => Array.isArray(route.geometry) && route.geometry.length > 1).length,
        transportWithGeometry: activities.filter((activity) => activity.kind === "transport" && (activity.transport as Record<string, unknown> | undefined)?.geometryQuality !== "unknown").length,
        sourceFileCount: files.length,
      }
    })
    expect(imported).toMatchObject({
      days: 5, activities: 133, places: 65, routes: 85, evidence: 348, bookings: 13,
      confirmedBookings: 0, fieldRecords: 968, priceRecords: 455,
      mealResearchSlots: 80, mealResearchOptions: 314,
      routesWithGeometry: 0, transportWithGeometry: 0,
    })
    expect(imported.sourceFileCount).toBeGreaterThan(30)
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await expect(page.getByTestId("hokkaido-meal-research")).toBeVisible()
    await expect(page.getByTestId("hokkaido-research-count")).toContainText("80")
    await expect(page.getByTestId("hokkaido-meal-research")).toContainText("258/314")
    const initialResearchSlotCount = await page.locator(".hokkaido-meal-slot").count()
    await page.getByRole("searchbox", { name: "원본 자료 검색" }).fill("D1")
    await expect(page.locator(".hokkaido-meal-slot")).not.toHaveCount(initialResearchSlotCount)
    await page.getByRole("searchbox", { name: "원본 자료 검색" }).clear()
    const firstSlot = page.locator(".hokkaido-meal-slot").first()
    await activate(page, firstSlot.locator(":scope > summary"))
    const firstCandidate = firstSlot.locator(".hokkaido-meal-option").first()
    await activate(page, firstCandidate.locator(":scope > summary"))
    if (testInfo.project.name === "mobile-webkit" && process.env.FIELDTRIP_PRIVATE_MOBILE_REVIEW_SCREENSHOT) {
      await page.locator(".hokkaido-meal-research").evaluate((element) => element.scrollIntoView({ block: "start" }))
      await page.screenshot({ path: process.env.FIELDTRIP_PRIVATE_MOBILE_REVIEW_SCREENSHOT, fullPage: false })
    }
    const referenceDisclosure = firstCandidate.locator(".hokkaido-meal-references > summary")
    const referencePanel = firstCandidate.locator(".hokkaido-meal-references")
    await expect(referencePanel).not.toHaveAttribute("open", "")
    const sourceLinks = referencePanel.getByRole("link")
    await expect(sourceLinks.first()).toBeHidden()
    await activate(page, referenceDisclosure)
    await expect(referencePanel).toHaveAttribute("open", "")
    await expect(sourceLinks.first()).toBeVisible()
    await expect(firstCandidate).not.toContainText("https://")
    const researchAccessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(researchAccessibility.violations.map((violation) => violation.id), JSON.stringify(researchAccessibility.violations, null, 2)).toEqual([])
    if (testInfo.project.name === "chromium" && process.env.FIELDTRIP_PRIVATE_REVIEW_SCREENSHOT) {
      await page.locator(".hokkaido-meal-research").evaluate((element) => element.scrollIntoView({ block: "start" }))
      await page.screenshot({ path: process.env.FIELDTRIP_PRIVATE_REVIEW_SCREENSHOT, fullPage: false })
      const desktopScreenshotPath = process.env.FIELDTRIP_PRIVATE_REVIEW_SCREENSHOT.replace("-mobile.png", "-desktop.png")
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.locator(".hokkaido-meal-research").evaluate((element) => element.scrollIntoView({ block: "start" }))
      await page.screenshot({ path: desktopScreenshotPath, fullPage: false })
      await page.setViewportSize({ width: 390, height: 844 })
    }
    await activate(page, page.locator(".mobile-nav button").nth(0))
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
    await expect.poll(async () => (await page.locator("#plan-pane").boundingBox())?.y ?? 0).toBeGreaterThan(500)
    await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true")
    await expect(page.locator(".map-route-tray")).toBeVisible()
    await expect(page.getByTestId("map-route-geometry-status")).toContainText(/0 of \d+ connections have geometry|경로 0\/\d+개 지도화/)
    await expect.poll(async () => {
      const [sheet, mapRegion, providerNote, scrubber, mapStatus, routeTray, mapControls] = await Promise.all([
        page.locator("#plan-pane").boundingBox(),
        page.locator(".map-region").boundingBox(),
        page.locator(".map-provider-note").boundingBox(),
        page.locator(".time-scrubber").boundingBox(),
        page.locator(".map-status").boundingBox(),
        page.locator(".map-route-tray").boundingBox(),
        page.locator(".maplibregl-ctrl-top-right").boundingBox(),
      ])
      const markers = await page.locator(".map-place-hit").all()
      if (process.env.FIELDTRIP_PRIVATE_MARKER_LAYOUT_SCREENSHOT && ["chromium", "mobile-webkit"].includes(testInfo.project.name)) {
        await page.screenshot({ path: process.env.FIELDTRIP_PRIVATE_MARKER_LAYOUT_SCREENSHOT.replace(".png", `-${testInfo.project.name}.png`), fullPage: false })
      }
      const canvasMetrics = await page.evaluate(() => {
        const region = document.querySelector(".map-region")?.getBoundingClientRect()
        const canvas = document.querySelector<HTMLCanvasElement>(".maplibregl-canvas")
        const canvasRect = canvas?.getBoundingClientRect()
        return {
          mapDimensions: document.querySelector(".map-frame")?.getAttribute("data-map-dimensions"),
          regionWidth: region?.width,
          regionHeight: region?.height,
          canvasCssWidth: canvasRect?.width,
          canvasCssHeight: canvasRect?.height,
          canvasBufferWidth: canvas?.width,
          devicePixelRatio: window.devicePixelRatio,
        }
      })
      const displacedMarkerLabels = await Promise.all(markers.map((marker) => marker.evaluate((element) => {
        const length = Number.parseFloat(element.style.getPropertyValue("--leader-length"))
        return length > 0 ? element.getAttribute("aria-label") ?? "" : null
      })))
      const offsetLabels = displacedMarkerLabels.filter((value): value is string => value !== null)
      expect(offsetLabels.length).toBeGreaterThan(0)
      expect(offsetLabels.every((value) => /small dot marks the stored coordinate|작은 점이 저장된 좌표입니다/.test(value))).toBe(true)
      let stableMarkerBoxes: Array<{ x: number; y: number; width: number; height: number }> = []
      const targetRectanglesClear = async () => {
        const layout = await page.evaluate(() => {
          const boxes = Array.from(document.querySelectorAll<HTMLElement>(".map-place-hit"), (element) => {
            const rect = element.getBoundingClientRect()
            return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          })
          const overlaps = [] as Array<{ first: number; second: number; xGap: number; yGap: number; a: { x: number; y: number; width: number; height: number }; b: { x: number; y: number; width: number; height: number } }>
          for (let first = 0; first < boxes.length; first += 1) {
            for (let second = first + 1; second < boxes.length; second += 1) {
              const a = boxes[first]!
              const b = boxes[second]!
              const xGap = Math.abs(a.x + a.width / 2 - (b.x + b.width / 2))
              const yGap = Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))
              if (xGap < 52 && yGap < 52) overlaps.push({ first, second, xGap, yGap, a, b })
            }
          }
          return { boxes, overlaps }
        })
        stableMarkerBoxes = layout.boxes
        return { clear: layout.overlaps.length === 0, overlaps: layout.overlaps }
      }
      await expect.poll(targetRectanglesClear, { timeout: 10_000, message: "map target rectangles should settle with an 8px gap" }).toMatchObject({ clear: true })
      for (let first = 0; first < stableMarkerBoxes.length; first += 1) {
        for (let second = first + 1; second < stableMarkerBoxes.length; second += 1) {
          const a = stableMarkerBoxes[first]
          const b = stableMarkerBoxes[second]
          const xGap = Math.abs(a!.x + a!.width / 2 - (b!.x + b!.width / 2))
          const yGap = Math.abs(a!.y + a!.height / 2 - (b!.y + b!.height / 2))
          expect(xGap >= 52 || yGap >= 52, `map targets ${first} and ${second} overlap: ${JSON.stringify({ a, b, xGap, yGap, viewport: page.viewportSize(), mapRegion, canvasMetrics })}`).toBe(true)
        }
      }
      const targetStates = await Promise.all(markers.map(async (marker) => {
        const box = await marker.boundingBox()
        const clearsProviderNote = !providerNote || !box
          || box.x + box.width <= providerNote.x || box.x >= providerNote.x + providerNote.width
          || box.y + box.height <= providerNote.y || box.y >= providerNote.y + providerNote.height
        const clearsScrubber = !scrubber || !box
          || box.x + box.width <= scrubber.x || box.x >= scrubber.x + scrubber.width
          || box.y + box.height <= scrubber.y || box.y >= scrubber.y + scrubber.height
        const clearsMapStatus = !mapStatus || !box
          || box.x + box.width <= mapStatus.x || box.x >= mapStatus.x + mapStatus.width
          || box.y + box.height <= mapStatus.y || box.y >= mapStatus.y + mapStatus.height
        const clearsRouteTray = !routeTray || !box
          || box.x + box.width <= routeTray.x || box.x >= routeTray.x + routeTray.width
          || box.y + box.height <= routeTray.y || box.y >= routeTray.y + routeTray.height
        const insideMap = Boolean(box && mapRegion
          && box.x >= mapRegion.x && box.x + box.width <= mapRegion.x + mapRegion.width
          && box.y >= mapRegion.y)
        const aboveSheet = Boolean(box && sheet && box.y + box.height <= sheet.y)
        return { box: box && { x: box.x, y: box.y, width: box.width, height: box.height }, insideMap, aboveSheet, clearsProviderNote, clearsScrubber, clearsMapStatus, clearsRouteTray }
      }))
      const routeTrayAboveSheet = Boolean(routeTray && sheet && routeTray.y + routeTray.height <= sheet.y)
      const scrubberAboveSheet = Boolean(scrubber && sheet && scrubber.y + scrubber.height <= sheet.y)
      const overlaps = (first: DOMRect | { x: number; y: number; width: number; height: number }, second: DOMRect | { x: number; y: number; width: number; height: number }) =>
        first.x < second.x + second.width && first.x + first.width > second.x && first.y < second.y + second.height && first.y + first.height > second.y
      const mapStatusClearOfControls = Boolean(mapStatus && mapControls && !overlaps(mapStatus, mapControls))
      const mapStatusClearOfDisclosure = Boolean(mapStatus && providerNote && !overlaps(mapStatus, providerNote))
      const allVisible = targetStates.length > 0 && routeTrayAboveSheet && scrubberAboveSheet && mapStatusClearOfControls && mapStatusClearOfDisclosure && targetStates.every((state) => state.insideMap && state.aboveSheet && state.clearsProviderNote && state.clearsScrubber && state.clearsMapStatus && state.clearsRouteTray)
      if (allVisible) return { allVisible: true }
      return {
        allVisible: false,
        routeTrayAboveSheet,
        scrubberAboveSheet,
        mapRegion: mapRegion && { x: mapRegion.x, y: mapRegion.y, width: mapRegion.width, height: mapRegion.height },
        sheetTop: sheet?.y,
        providerNote: providerNote && { x: providerNote.x, y: providerNote.y, width: providerNote.width, height: providerNote.height },
        scrubber: scrubber && { x: scrubber.x, y: scrubber.y, width: scrubber.width, height: scrubber.height },
        mapStatus: mapStatus && { x: mapStatus.x, y: mapStatus.y, width: mapStatus.width, height: mapStatus.height },
        mapControls: mapControls && { x: mapControls.x, y: mapControls.y, width: mapControls.width, height: mapControls.height },
        mapStatusClearOfControls,
        mapStatusClearOfDisclosure,
        routeTray: routeTray && { x: routeTray.x, y: routeTray.y, width: routeTray.width, height: routeTray.height },
        targetStates,
      }
    }).toEqual({ allVisible: true })
    if (testInfo.project.name === "mobile-webkit" && process.env.FIELDTRIP_PRIVATE_MAP_REVIEW_SCREENSHOT) {
      const screenshotPath = process.env.FIELDTRIP_PRIVATE_MAP_REVIEW_SCREENSHOT.replace("-desktop.png", "-mobile-webkit-no-basemap.png")
      await page.screenshot({ path: screenshotPath, fullPage: false })
    }
    await page.mouse.move(180, 300)
    await activate(page, page.locator(".mobile-nav button").nth(0))
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
    const grip = page.locator(".sheet-grip")
    const gripBox = await grip.boundingBox()
    expect(gripBox).not.toBeNull()
    if (testInfo.project.name.includes("webkit")) {
      await grip.focus()
      await grip.press("ArrowUp")
    } else {
      await page.mouse.move(gripBox!.x + gripBox!.width / 2, gripBox!.y + gripBox!.height / 2)
      await page.mouse.down()
      await page.mouse.move(gripBox!.x + gripBox!.width / 2, gripBox!.y - 90, { steps: 4 })
      await page.mouse.up()
    }
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "expanded")
    const expandedMapOverlays = [".map-provider-note", ".map-route-tray", ".time-scrubber"] as const
    for (const selector of expandedMapOverlays) await expect(page.locator(selector)).toBeVisible()
    const mapStatus = page.getByTestId("map-status")
    await expect(mapStatus).toContainText(/No basemap loaded · trip data stays on this device|배경 지도 없음 · 여행 정보는 이 기기에 저장됩니다/)
    const expandedStatusAction = mapStatus.locator(".map-status-action")
    const expandedStatusActionStyle = await expandedStatusAction.evaluate((button) => ({ display: getComputedStyle(button).display, sheet: button.closest(".app-shell")?.getAttribute("data-sheet"), section: button.closest(".app-shell")?.getAttribute("data-section"), narrowViewport: matchMedia("(max-width: 720px)").matches }))
    expect(expandedStatusActionStyle).toMatchObject({ display: "none", sheet: "expanded", section: "map", narrowViewport: true })
    const trayOfflineAction = page.locator(".map-tray-offline-action")
    await expect(trayOfflineAction).toBeVisible()
    await expect(trayOfflineAction).toHaveAccessibleName(/Offline maps|오프라인 지도/)
    const trayActionBox = await trayOfflineAction.boundingBox()
    const expandedTrayBox = await page.locator(".map-route-tray").boundingBox()
    expect(trayActionBox).not.toBeNull()
    expect(expandedTrayBox).not.toBeNull()
    expect(trayActionBox!.width).toBeGreaterThanOrEqual(40)
    expect(trayActionBox!.height).toBeGreaterThanOrEqual(40)
    expect(trayActionBox!.x).toBeGreaterThanOrEqual(expandedTrayBox!.x)
    expect(trayActionBox!.x + trayActionBox!.width).toBeLessThanOrEqual(expandedTrayBox!.x + expandedTrayBox!.width)
    const expandedOverlayBounds = await Promise.all(expandedMapOverlays.map(async (selector) => {
      const box = await page.locator(selector).boundingBox()
      expect(box, `${selector} should have a visible hit region in expanded Map`).not.toBeNull()
      return { selector, ...box! }
    }))
    const overlaps = (a: typeof expandedOverlayBounds[number], b: typeof expandedOverlayBounds[number]) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
    for (let first = 0; first < expandedOverlayBounds.length; first += 1) {
      for (let second = first + 1; second < expandedOverlayBounds.length; second += 1) {
        expect(overlaps(expandedOverlayBounds[first]!, expandedOverlayBounds[second]!), `${expandedOverlayBounds[first]!.selector} overlaps ${expandedOverlayBounds[second]!.selector}: ${JSON.stringify(expandedOverlayBounds)}`).toBe(false)
      }
    }
    const expandedSheet = await page.locator("#plan-pane").boundingBox()
    expect(expandedSheet).not.toBeNull()
    expect(expandedOverlayBounds.every((box) => box.y + box.height <= expandedSheet!.y)).toBe(true)
    const expandedMapA11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(expandedMapA11y.violations.map((violation) => violation.id)).toEqual([])
    const expandedScreenshotDirectory = process.env.FIELDTRIP_PRIVATE_SCREENSHOT_DIR
    if (expandedScreenshotDirectory) await page.screenshot({ path: `${expandedScreenshotDirectory}/fieldtrip-hokkaido-mobile-map-expanded.png`, fullPage: false })
    await activate(page, trayOfflineAction)
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "more")
    await expect(page.getByTestId("offline-map-section")).toContainText("PMTiles")
    await activate(page, page.locator(".mobile-nav button").nth(4))
    const sourceSearch = page.locator(".source-search input")
    await sourceSearch.fill("knowledge/output/current_fields.json")
    await expect(page.locator(".source-file-toggle").filter({ hasText: "knowledge/output/current_fields.json" })).toHaveCount(1)
    const screenshotDirectory = process.env.FIELDTRIP_PRIVATE_SCREENSHOT_DIR
    if (screenshotDirectory) {
      await activate(page, page.locator(".mobile-nav button").nth(0))
      await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
      await expect.poll(async () => (await page.locator("#plan-pane").boundingBox())?.y ?? 0).toBeGreaterThan(500)
      await page.screenshot({ path: `${screenshotDirectory}/fieldtrip-hokkaido-mobile-map.png`, fullPage: false })
      await activate(page, page.locator(".mobile-nav button").nth(1))
      await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "expanded")
      await expect.poll(async () => (await page.locator("#plan-pane").boundingBox())?.y ?? 0).toBeGreaterThan(250)
      await expect.poll(async () => (await page.locator("#plan-pane").boundingBox())?.y ?? 1000).toBeLessThan(330)
      await page.locator(".toast-message").waitFor({ state: "hidden" })
      await page.screenshot({ path: `${screenshotDirectory}/fieldtrip-hokkaido-mobile-plan.png`, fullPage: false })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.reload()
      await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)
      await expect(page.locator(".map-frame")).toHaveAttribute("data-map-center", /./)
      await page.screenshot({ path: `${screenshotDirectory}/fieldtrip-hokkaido-desktop.png`, fullPage: false })
    }
  })

  test("attaches the supplied Hokkaido routebook PDF as private source material without changing the plan", async ({ page }, testInfo) => {
    test.skip(!latestResearchPackagePath || !latestFieldBookPath || !latestFieldBookPath.toLowerCase().endsWith(".pdf"), "Requires the latest local Hokkaido trip and standalone routebook PDF.")
    test.skip(testInfo.project.name !== "chromium", "The private PDF attachment is exercised once in Chromium.")
    await page.setViewportSize({ width: 390, height: 844 })
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "more")
    await page.locator('input[type="file"][accept^="application/json"]').setInputFiles(resolve(latestResearchPackagePath!))
    await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)
    const before = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      const days = baseline.days as Array<{ activities: unknown[] }>
      return { dayCount: days.length, activityCount: days.reduce((total, day) => total + day.activities.length, 0), placeCount: (trip.places as unknown[]).length, bookingCount: (trip.bookings as unknown[]).length, baseline: JSON.stringify(baseline), places: JSON.stringify(trip.places), bookings: JSON.stringify(trip.bookings), bundleCount: (trip.sourceBundles as unknown[] | undefined)?.length ?? 0 }
    })
    expect(before).toMatchObject({ dayCount: 5, activityCount: 133, placeCount: 65, bookingCount: 13 })
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "more")
    const fileName = latestFieldBookPath!.split(/[\\/]/).at(-1)!
    await page.locator('input[aria-label="원본 자료 추가"]').setInputFiles(resolve(latestFieldBookPath!))
    await expect(page.locator(".toast-message")).toContainText("원본 파일 1개를 이 기기에 첨부했습니다")
    const pdfSource = page.locator(".source-file").filter({ hasText: fileName })
    await expect(pdfSource).toBeVisible()
    await activate(page, pdfSource.locator(".source-file-toggle"))
    const openPdf = pdfSource.getByRole("link", { name: "원본 PDF 열기 ↗" })
    await expect(openPdf).toHaveAttribute("href", /^data:application\/pdf;base64,/)
    const after = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      const days = baseline.days as Array<{ activities: unknown[] }>
      const bundle = (trip.sourceBundles as Array<Record<string, unknown>>).at(-1)!
      const file = (bundle.files as Array<Record<string, unknown>>)[0]!
      return { dayCount: days.length, activityCount: days.reduce((total, day) => total + day.activities.length, 0), placeCount: (trip.places as unknown[]).length, bookingCount: (trip.bookings as unknown[]).length, baseline: JSON.stringify(baseline), places: JSON.stringify(trip.places), bookings: JSON.stringify(trip.bookings), bundleCount: (trip.sourceBundles as unknown[]).length, file: { mimeType: file.mimeType, sha256: file.sha256, payload: file.payload } }
    })
    expect(after.dayCount).toBe(before.dayCount)
    expect(after.activityCount).toBe(before.activityCount)
    expect(after.placeCount).toBe(before.placeCount)
    expect(after.bookingCount).toBe(before.bookingCount)
    expect(after.baseline).toBe(before.baseline)
    expect(after.places).toBe(before.places)
    expect(after.bookings).toBe(before.bookings)
    expect(after.bundleCount).toBe(before.bundleCount + 1)
    expect(after.file).toMatchObject({ mimeType: "application/pdf", sha256: /^[a-f0-9]{64}$/, payload: expect.any(String) })
    expect(atob(String(after.file.payload)).slice(0, 5)).toBe("%PDF-")
    expect(basemapRequestCount(page)).toBe(0)
  })

  test("extends latest private Hokkaido research ZIP with a bundled field-book PDF and routes without changing the trip", async ({ page }, testInfo) => {
    test.setTimeout(120_000)
    test.skip(!latestResearchPackagePath || !latestFieldBookPackagePath, "Requires the local Hokkaido trip and bundled field-book ZIP paths.")
    test.skip(testInfo.project.name !== "chromium", "The actual private binary attachment is exercised once in Chromium; the source-only adapter is unit validated.")
    await page.setViewportSize({ width: 390, height: 844 })
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await page.locator('input[aria-label="Import data"]').setInputFiles(resolve(latestResearchPackagePath!))
    await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)
    const readPlan = () => page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<{ activeTripId: string; trips: Record<string, unknown>[] }>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = store.trips.find((item) => item.id === store.activeTripId)!
      return {
        plan: JSON.stringify({ scenarios: trip.scenarios, places: trip.places, bookings: trip.bookings, costs: trip.costs, legacySource: trip.legacySource }),
        bundles: trip.sourceBundles as { files: { file: string; payload: unknown; mimeType?: string }[] }[] | undefined,
      }
    })
    const before = await readPlan()
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await activate(page, page.getByRole("button", { name: "원본 파일 추가" }))
    await page.locator('input[aria-label="원본 자료 추가"]').setInputFiles(resolve(latestFieldBookPackagePath!))
    await expect(page.locator(".toast-message")).toContainText(/2개.*첨부했습니다/)
    const after = await readPlan()
    expect(after.plan).toBe(before.plan)
    expect(after.bundles?.at(-1)?.files.map((file) => file.file).sort()).toEqual(["original.pdf", "routes.json"])
    expect(after.bundles?.at(-1)?.files.find((file) => file.file === "original.pdf")?.mimeType).toBe("application/pdf")
    const pdfSource = page.locator(".source-file-toggle").filter({ hasText: "original.pdf" })
    await expect(pdfSource).toBeVisible()
    await activate(page, pdfSource)
    const openPdf = page.getByRole("link", { name: "원본 PDF 열기 ↗" })
    await expect(openPdf).toBeVisible()
    await expect(openPdf).toHaveAttribute("href", /^data:application\/pdf;base64,/)
    await expect(page.locator(".source-file-content pre")).toContainText("PDF source document")
    const routesSource = page.locator(".source-file-toggle").filter({ hasText: "Hokkaido_V16_42_Free_Google_PDF_Generator.zip / routes.json" })
    await expect(routesSource).toBeVisible()
    await activate(page, routesSource)
    const routePreview = page.getByTestId("route-source-preview")
    await expect(routePreview.locator(".route-source-list > li")).toHaveCount(32)
    await expect(routePreview).toContainText("32개 경로 참고")
    await expect(routePreview).toContainText("날짜나 활동에 연결되지 않았고 일정은 변경되지 않았습니다.")
    await expect(routePreview).toContainText("이 자료에는 경로 선형이 없습니다.")
    await expect(routePreview).toContainText("출처 최신성은 알 수 없습니다.")
    await expect(routePreview.locator("iframe")).toHaveCount(0)
    const routeAccessibility = await new AxeBuilder({ page }).include(".route-source-preview").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(routeAccessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  })

  test("Sapporo date tabs keep compact dates readable at 390px and 320px", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the local Hokkaido package path.")
    const dateChips = page.locator(".date-chip:not(.all-days)")
    await expect(dateChips).toHaveCount(5)

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      const fit = await dateChips.evaluateAll((chips) => chips.every((chip) => {
        const chipRect = chip.getBoundingClientRect()
        const labels = [...chip.querySelectorAll("span, strong")]
        return labels.length === 2 && labels.every((label) => {
          const rect = label.getBoundingClientRect()
          return rect.left >= chipRect.left && rect.right <= chipRect.right && rect.top >= chipRect.top && rect.bottom <= chipRect.bottom
        })
      }))
      expect(fit).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }

    const labels = await dateChips.evaluateAll((chips) => chips.map((chip) => ({
      date: chip.querySelector("strong")?.textContent,
      visibleLabel: [chip.querySelector("span")?.textContent, chip.querySelector("strong")?.textContent].filter(Boolean).join(" "),
      descriptionId: chip.getAttribute("aria-describedby"),
    })))
    expect(labels.every(({ date, visibleLabel, descriptionId }) => /^(?:\d{1,2}\/\d{1,2}|[A-Za-z]{3} \d{1,2})$/.test(date ?? "") && Boolean(visibleLabel && descriptionId))).toBe(true)
    for (const [index, { visibleLabel }] of labels.entries()) {
      await expect(dateChips.nth(index)).toHaveAccessibleName(visibleLabel!)
      await expect(dateChips.nth(index)).toHaveAccessibleDescription(/\d{4}/)
    }
  })

  test("attaches the current meal research package to the private V11 trip without changing itinerary data", async ({ page }) => {
    test.skip(!privatePackagePath || !latestResearchPackagePath, "Requires the local Hokkaido V11 and latest research packages.")
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)
    await activate(page, page.locator(".mobile-nav button").nth(4))
    const readActive = () => page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<{ activeTripId: string; trips: Record<string, unknown>[] }>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const digest = async (value: unknown) => {
        const bytes = new TextEncoder().encode(JSON.stringify(value))
        const hash = await crypto.subtle.digest("SHA-256", bytes)
        return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
      }
      const trip = store.trips.find((item) => item.id === store.activeTripId)!
      const bundles = trip.sourceBundles as { files: { file: string; payload: unknown }[] }[] | undefined
      const dossier = bundles?.flatMap((bundle) => bundle.files).find((file) => file.file === "v1622/meal_dossier.json")?.payload as { candidates?: unknown[] }[] | undefined
      const unchangedTrip = { ...trip }
      delete unchangedTrip.sourceBundles
      return {
        id: trip.id,
        tripWithoutResearchBundles: await digest(unchangedTrip),
        scenarios: await digest(trip.scenarios),
        places: await digest(trip.places),
        bookings: await digest(trip.bookings),
        costs: await digest(trip.costs),
        legacySource: await digest(trip.legacySource),
        tripCount: store.trips.length,
        sourceBundleCount: bundles?.length ?? 0,
        mealSlotCount: dossier?.length ?? 0,
        mealOptionCount: dossier?.reduce((total, slot) => total + (slot.candidates?.length ?? 0), 0) ?? 0,
      }
    })
    const before = await readActive()
    if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
    else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
    await activate(page, page.locator(".reference-attach-button"))
    await page.locator('input[aria-label="원본 자료 추가"]').setInputFiles(resolve(latestResearchPackagePath!))
    await expect(page.locator(".toast-message")).toContainText("첨부했습니다")
    const after = await readActive()
    expect(after).toMatchObject({
      id: before.id, tripWithoutResearchBundles: before.tripWithoutResearchBundles,
      scenarios: before.scenarios, places: before.places, bookings: before.bookings, costs: before.costs,
      legacySource: before.legacySource, tripCount: before.tripCount, sourceBundleCount: 1, mealSlotCount: 80, mealOptionCount: 314,
    })
    await expect(page.getByTestId("hokkaido-meal-research")).toBeVisible()
    await expect(page.getByTestId("hokkaido-research-count")).toContainText("80")
    await expect(page.getByTestId("hokkaido-meal-research")).toContainText("258/314")
    const accessibility = await new AxeBuilder({ page }).include(".hokkaido-meal-research").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(accessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    expect(basemapRequestCount(page)).toBe(0)
  })

  test("attaches the private V11 sources to the V4 planning draft without merging trip records", async ({ page }) => {
    test.skip(!privatePackagePath || !privateHokkaidoV4Path, "Requires the local private Hokkaido source paths.")
    const source = readFileSync(privateHokkaidoV4Path!, "utf8")
    const preview = inspectMarkdownItinerary(source)
    const startDate = hokkaidoAcceptanceStartDate(preview)
    test.skip(!startDate, "The private V4 fixture needs a test-only date anchor.")
    await page.locator('input[aria-label="Import data"]').setInputFiles(privateHokkaidoV4Path!)
    await expect(page.getByRole("heading", { name: "Review itinerary draft" })).toBeVisible()
    await page.getByLabel("Trip start date").fill(startDate)
    await page.getByLabel("Time zone").fill(preview.suggestedTimezone ?? "Asia/Tokyo")
  await activate(page, page.getByRole("button", { name: "Import draft" }))
    await expect(page.getByRole("heading", { name: preview.suggestedName })).toBeVisible()

    const readActive = () => page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      return {
        id: trip.id,
        scenarios: JSON.stringify(trip.scenarios),
        places: JSON.stringify(trip.places),
        bookings: JSON.stringify(trip.bookings),
        sourceBundleCount: (trip.sourceBundles as unknown[] | undefined)?.length ?? 0,
        tripCount: (store.trips as unknown[]).length,
      }
    })
    const before = await readActive()
    if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
    else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
    await activate(page, page.getByRole("button", { name: "Add source file" }))
    await page.locator('input[aria-label="Add a source file"]').setInputFiles(resolve(privatePackagePath!))
    await expect(page.locator(".toast-message")).toContainText("Attached")
    await page.locator(".source-search input").fill("routes.json")
    const routeSource = page.locator(".source-file-toggle").filter({ hasText: /\/ routes\.json/ })
    await expect(routeSource).toBeVisible()
    const after = await readActive()
    expect(after).toMatchObject({
      id: before.id,
      scenarios: before.scenarios,
      places: before.places,
      bookings: before.bookings,
      sourceBundleCount: 1,
      tripCount: before.tripCount,
    })
    expect(basemapRequestCount(page)).toBe(0)
  })

  test("syncs and exports the Sapporo trip library to clean family devices with encrypted transfers", async ({ page, browser }) => {
    test.skip(!privatePackagePath || !privateHokkaidoV4Path, "Requires the local private Hokkaido V4 and V11 source paths.")
    const source = readFileSync(privateHokkaidoV4Path!, "utf8")
    const preview = inspectMarkdownItinerary(source)
    const startDate = hokkaidoAcceptanceStartDate(preview)
    test.skip(!startDate, "The private V4 fixture needs a test-only date anchor.")

    const methods: string[] = []
    let encryptedFile: string | null = null
    let entityTag: string | null = null
    let putCount = 0
    const server = createServer((request, response) => {
      methods.push(request.method ?? "")
      response.setHeader("Access-Control-Allow-Origin", request.headers.origin ?? "*")
      response.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
      response.setHeader("Access-Control-Allow-Headers", request.headers["access-control-request-headers"] ?? "content-type, if-match, if-none-match")
      response.setHeader("Access-Control-Expose-Headers", "ETag")
      response.setHeader("Access-Control-Allow-Private-Network", "true")
      response.setHeader("Vary", "Origin")
      if (request.method === "OPTIONS") { response.writeHead(204).end(); return }
      if (request.method === "GET") {
        if (!encryptedFile || !entityTag) { response.writeHead(404).end(); return }
        response.setHeader("ETag", entityTag)
        response.setHeader("Content-Type", "application/vnd.fieldtrip.encrypted+json")
        response.writeHead(200).end(encryptedFile)
        return
      }
      if (request.method !== "PUT") { response.writeHead(405).end(); return }
      const isCreate = request.headers["if-none-match"] === "*" && !encryptedFile
      const isUpdate = Boolean(encryptedFile && entityTag && request.headers["if-match"] === entityTag)
      if (!isCreate && !isUpdate) { response.writeHead(412).end(); return }
      const chunks: Buffer[] = []
      request.on("data", (chunk: Buffer) => chunks.push(chunk))
      request.on("end", () => {
        encryptedFile = Buffer.concat(chunks).toString("utf8")
        putCount += 1
        entityTag = `"sapporo-family-${putCount}"`
        response.setHeader("ETag", entityTag)
        response.writeHead(204).end()
      })
    })
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen)
      server.listen(0, "127.0.0.1", resolveListen)
    })
    const address = server.address() as AddressInfo
    const endpoint = `http://127.0.0.1:${address.port}/family/fieldtrip.enc.json`
    const passphrase = "sapporo-family-sync-private-test-only"
    let familyContext: Awaited<ReturnType<typeof browser.newContext>> | null = null
    let backupContext: Awaited<ReturnType<typeof browser.newContext>> | null = null

    try {
      await page.locator('input[aria-label="Import data"]').setInputFiles(privateHokkaidoV4Path!)
      await expect(page.getByRole("heading", { name: "Review itinerary draft" })).toBeVisible()
      await page.getByLabel("Trip start date").fill(startDate)
      await page.getByLabel("Time zone").fill(preview.suggestedTimezone ?? "Asia/Tokyo")
      await activate(page, page.getByRole("button", { name: "Import draft" }))
      await expect(page.getByRole("heading", { name: preview.suggestedName })).toBeVisible()

      if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
      else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
      await activate(page, page.getByRole("button", { name: "Add source file" }))
      await page.locator('input[aria-label="Add a source file"]').setInputFiles(resolve(privatePackagePath!))
      await expect(page.locator(".toast-message")).toContainText("Attached")
      await page.locator('input[aria-label="Import data"]').setInputFiles(resolve(privatePackagePath!))
      await expect(page.locator(".toast-message")).toContainText("Trip package imported privately on this device.")

      const original = await privateStoreSnapshot(page)
      expect(original.summary).toHaveLength(2)
      expect(original.summary.some((trip) => trip.sourceBundleCount === 1 && trip.baselineImmutable)).toBe(true)
      expect(original.summary.some((trip) => trip.activityCount === 133 && trip.placeCount === 65 && trip.bookingCount === 13)).toBe(true)
      expect(basemapRequestCount(page)).toBe(0)

      if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
      else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
      const sourceDeviceForm = page.locator(".family-sync-form")
      await sourceDeviceForm.locator('input[name="familyEndpoint"]').fill(endpoint)
      await sourceDeviceForm.locator('input[name="familyPassphrase"]').fill(passphrase)
      await activate(page, sourceDeviceForm.locator('button[type="submit"]'))
      await expect(sourceDeviceForm.getByRole("status")).toHaveText("Created the encrypted family copy.")
      expect(methods).toContain("GET")
      expect(methods).toContain("PUT")
      expect(putCount).toBe(1)
      expect(encryptedFile).not.toBeNull()
      expect(encryptedFile?.includes(source)).toBe(false)
      expect(encryptedFile?.includes(passphrase)).toBe(false)
      expect(JSON.parse(encryptedFile!).format).toBe("fieldtrip-encrypted-backup")

      familyContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" })
      const familyPage = await familyContext.newPage()
      let familyBasemapRequests = 0
      familyPage.on("request", (request) => {
        if (request.url().startsWith("https://tile.openstreetmap.org/")) familyBasemapRequests += 1
      })
      await familyPage.route("https://tile.openstreetmap.org/**", (route) => route.abort())
      await familyPage.goto(new URL(page.url()).origin)
      await expect(familyPage.getByRole("heading", { name: "New trip" })).toBeVisible()
      await activate(familyPage, familyPage.getByRole("button", { name: "Trip library actions" }))
      const receivingDeviceForm = familyPage.locator(".family-sync-form")
      await receivingDeviceForm.locator('input[name="familyEndpoint"]').fill(endpoint)
      await receivingDeviceForm.locator('input[name="familyPassphrase"]').fill(passphrase)
      await activate(familyPage, receivingDeviceForm.locator('button[type="submit"]'))
      await expect(receivingDeviceForm.getByRole("status")).toHaveText("Downloaded the encrypted family copy.")
      const received = await privateStoreSnapshot(familyPage)
      expect(received.summary).toEqual(original.summary)
      expect(received.hash).toBe(original.hash)
      expect(familyBasemapRequests).toBe(0)
      expect(putCount).toBe(1)

      const backupForm = page.locator(".more-panel .encrypted-backup-form")
      await backupForm.locator('input[name="passphrase"]').fill(passphrase)
      await backupForm.locator('input[name="confirmation"]').fill(passphrase)
      const [backupDownload] = await Promise.all([
        page.waitForEvent("download"),
        activate(page, backupForm.locator('button[type="submit"]')),
      ])
      expect(backupDownload.suggestedFilename()).toMatch(/\.fieldtrip\.enc\.json$/)
      const backupPath = await backupDownload.path()
      expect(backupPath).not.toBeNull()
      const portableEnvelope = readFileSync(backupPath!, "utf8")
      expect(portableEnvelope).not.toContain(source)
      expect(portableEnvelope).not.toContain(passphrase)
      expect(JSON.parse(portableEnvelope).format).toBe("fieldtrip-encrypted-backup")

      backupContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" })
      const backupPage = await backupContext.newPage()
      let backupBasemapRequests = 0
      backupPage.on("request", (request) => {
        if (request.url().startsWith("https://tile.openstreetmap.org/")) backupBasemapRequests += 1
      })
      await backupPage.route("https://tile.openstreetmap.org/**", (route) => route.abort())
      await backupPage.goto(new URL(page.url()).origin)
      await expect(backupPage.getByRole("heading", { name: "New trip" })).toBeVisible()
      await backupPage.locator('input[aria-label="Import data"]').setInputFiles({
        name: "sapporo-family.fieldtrip.enc.json",
        mimeType: "application/vnd.fieldtrip.encrypted+json",
        buffer: Buffer.from(portableEnvelope, "utf8"),
      })
      const backupDialog = backupPage.getByRole("dialog", { name: "Open encrypted backup" })
      await expect(backupDialog).toBeVisible()
      await backupDialog.getByLabel("Backup passphrase").fill(passphrase)
      await activate(backupPage, backupDialog.getByRole("button", { name: "Decrypt & import" }))
      await expect(backupPage.getByRole("status").filter({ hasText: "Encrypted private backup decrypted and imported on this device." })).toBeVisible()
      const backupReceived = await privateStoreSnapshot(backupPage)
      expect(backupReceived.summary).toEqual(original.summary)
      expect(backupReceived.hash).toBe(original.hash)
      expect(backupBasemapRequests).toBe(0)
    } finally {
      await familyContext?.close()
      await backupContext?.close()
      await new Promise<void>((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()))
    }
  })

  test("keeps Hokkaido weather unknown until a permitted local-date forecast is requested", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the private Hokkaido package path.")
    const target = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
      const places = new Map((trip.places as Array<{ id: string; coordinate: [number, number] | null }>).map((place) => [place.id, place]))
      for (const [dayIndex, day] of (scenario.days as Array<{ id: string; date: string; activities: Array<{ id: string; status: string; placeId: string | null; transport?: unknown }> }>).entries()) {
        const activity = day.activities.find((item) => item.status === "planned" && !item.transport && item.placeId && places.get(item.placeId)?.coordinate)
        if (activity?.placeId) return { dayIndex, dayId: day.id, visitDate: day.date, activityId: activity.id }
      }
      return null
    })
    expect(target).not.toBeNull()
    if (!target) return

    await mockOpenMeteoInPage(page, target.visitDate)
    await activate(page, page.locator(".date-chip:not(.all-days)").nth(target.dayIndex))
    await activate(page, page.locator(`[data-activity-id="${target.activityId}"] .activity-main`))
    const weather = page.locator(".weather-section")
    expect(await weatherRequestSummary(page)).toMatchObject({ count: 0 })

    const requestButton = weather.getByRole("button", { name: /Get weather forecast|날씨 예보 가져오기/ })
    if (await requestButton.isDisabled()) {
      await expect(weather.locator("button")).toBeDisabled()
      await expect(weather.locator("p").first()).toBeVisible()
      expect(await weatherRequestSummary(page)).toMatchObject({ count: 0 })
      return
    }
    await expect(weather.getByText(/until you request a forecast|예보를 요청할 때까지/)).toBeVisible()
    await activate(page, requestButton)
    await expect(weather.locator(".weather-forecast-card")).toContainText(/Light snow|약한 눈/)
    expect(await weatherRequestSummary(page)).toEqual({ count: 1, keys: ["daily", "forecast_days", "latitude", "longitude", "timezone"], locationAndForecastOnly: true })
  })

  test("Today offers direct directions for the imported Hokkaido trip without claiming a verified path", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the private Hokkaido package path.")
    await activate(page, page.locator(".mobile-nav button").nth(2))
    const directions = page.locator(".today-directions-button")
    await expect(directions).toBeVisible()
    const directionState = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trips = store.trips as Array<Record<string, unknown>>
      const trip = trips.find((item) => item.id === store.activeTripId)!
      const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
      const day = (scenario.days as Array<Record<string, unknown>>)[0]
      const activity = (day.activities as Array<Record<string, unknown>>).find((item) => item.status === "planned")!
      const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === activity.placeId)
      const coordinate = place?.coordinate as [number, number] | null | undefined
      const evidence = (place?.evidence as Array<Record<string, unknown>> | undefined)?.find((item) => item.field === "coordinate")
      const validUntil = typeof evidence?.validUntil === "string" ? evidence.validUntil.slice(0, 10) : null
      const visitDate = String(day.date)
      const coordinateHasSource = Boolean(evidence && ((typeof evidence.sourceName === "string" && evidence.sourceName.trim()) || evidence.sourceUrl))
      const usableCoordinate = Boolean(coordinate && place?.coordinateKind && coordinateHasSource && !["stale", "conflict", "unknown"].includes(String(evidence?.status)) && (!validUntil || visitDate <= validUntil))
      const label = String(place?.address || place?.localName || place?.name || activity.localTitle || activity.title || "")
      const anchor = document.querySelector<HTMLAnchorElement>(".today-directions-button")!
      const url = new URL(anchor.href)
      return {
        host: url.hostname,
        path: url.pathname,
        target: anchor.target,
        rel: anchor.rel,
        destination: url.searchParams.get("destination"),
        expectedDestination: usableCoordinate && coordinate ? `${coordinate[1]},${coordinate[0]}` : label,
        placeIsLinked: Boolean(place),
        activityLabel: String(activity.title),
      }
    })
    expect(directionState).toMatchObject({ host: "www.google.com", path: "/maps/dir/", target: "_blank", rel: "noopener noreferrer", placeIsLinked: true })
    expect(directionState.destination).toBe(directionState.expectedDestination)
    expect(directionState.destination).not.toBe(directionState.activityLabel)
  })

  test("imports the user-supplied V11 package into local storage without promoting unknown data", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the private Hokkaido package path.")
    const dateChips = page.locator(".date-chip:not(.all-days)")
    await expect(dateChips).toHaveCount(5)
    const mappedPlacesByDay = await mappedPlaceCounts(page)
    expect(mappedPlacesByDay.every((count) => count > 0), `Each Hokkaido day needs its sourced map points: ${JSON.stringify(mappedPlacesByDay)}`).toBe(true)
    for (let index = 0; index < mappedPlacesByDay.length; index += 1) {
      await activate(page, dateChips.nth(index))
      await expect.poll(() => page.locator(".map-place-dot").count()).toBe(mappedPlacesByDay[index])
    }
    await activate(page, dateChips.nth(0))
    await activate(page, page.locator(".mobile-nav button:nth-child(4)"))
    await expect(page.locator(".booking-item")).toHaveCount(13)
    await activate(page, page.locator(".mobile-nav button:nth-child(5)"))
    const sourceLibrary = page.locator(".source-library")
    await expect(sourceLibrary).toBeVisible()
    const sourceSearch = sourceLibrary.getByRole("searchbox", { name: /search source material|원본 자료 검색/i })
    await activate(page, sourceSearch)
    await sourceSearch.fill("FeatureCollection")
    await expect(sourceLibrary.locator(".source-file")).toHaveCount(1)
    await activate(page, sourceLibrary.getByRole("button", { name: /places\.geojson/i }))
    await expect(sourceLibrary.locator(".source-file-content pre")).toContainText("FeatureCollection")

    const imported = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trips = store.trips as Array<Record<string, unknown>>
      const trip = trips.find((item) => item.id === store.activeTripId)!
      const scenarios = trip.scenarios as Array<Record<string, unknown>>
      const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
      const days = baseline.days as Array<{ activities: Array<Record<string, unknown>> }>
      const activities = days.flatMap((day) => day.activities)
      const files = (trip.legacySource as { files: Array<{ file: string; payload: unknown }> }).files
      const routePayload = files.find((file) => file.file === "routes.json")?.payload
      const routes = Array.isArray(routePayload) ? routePayload : routePayload && typeof routePayload === "object" ? (routePayload as { routes?: unknown[] }).routes ?? [] : []
      const sourceGeoJSON = files.find((file) => file.file === "places.geojson")?.payload as { type?: string; features?: unknown[] } | undefined
      const bookings = trip.bookings as Array<{ confirmationCode: string | null; status: string }>
      const segments = activities.flatMap((activity) => Array.isArray(activity.segments) ? activity.segments as Array<{ geometry?: unknown; geometryQuality?: string; durationMinutes?: number | null }> : [])
      const mappedPlaces = (trip.places as Array<{ coordinate: [number, number] | null; coordinateKind?: string | null; evidence: Array<{ field: string; note: string }> }>).filter((place) => place.coordinate)
      return {
        tripCount: trips.length,
        hasFirstRunDraft: trips.some((item) => item.id === "first-run-trip"),
        days: days.length,
        activities: activities.length,
        places: (trip.places as unknown[]).length,
        sourceGeoJSONFeatures: sourceGeoJSON?.features?.length ?? 0,
        sourceRoutes: routes.length,
        unverifiedGeometry: activities.filter((activity) => (activity.transport as { geometryQuality?: string } | undefined)?.geometryQuality === "unknown").length,
        confirmedRoutes: activities.filter((activity) => (activity.transport as { geometryQuality?: string } | undefined)?.geometryQuality === "verified").length,
        importedSublegs: segments.length,
        sublegsWithoutGeometry: segments.filter((segment) => segment.geometry === null && segment.geometryQuality === "unknown").length,
        sublegsWithoutDuration: segments.filter((segment) => segment.durationMinutes === null).length,
        mappedPlacesHaveExplicitPointType: mappedPlaces.every((place) => place.coordinateKind === "representative_point" || place.coordinateKind === "facility_proxy"),
        mappedPlacesDoNotClaimEntrance: mappedPlaces.every((place) => place.evidence.find((item) => item.field === "coordinate")?.note.includes("not a confirmed venue entrance")),
        timetableReferences: activities.filter((activity) => ((activity.transport as { departureOptions?: string[] } | undefined)?.departureOptions?.length ?? 0) > 0).length,
        bookings: bookings.length,
        bookedRecords: bookings.filter((booking) => booking.status === "confirmed" || booking.status === "reserved").length,
        confirmationCodes: bookings.filter((booking) => Boolean(booking.confirmationCode)).length,
      }
    })
    expect(imported).toEqual({ tripCount: 1, hasFirstRunDraft: false, days: 5, activities: 133, places: 65, sourceGeoJSONFeatures: 13, sourceRoutes: 85, unverifiedGeometry: 83, confirmedRoutes: 0, importedSublegs: 2, sublegsWithoutGeometry: 2, sublegsWithoutDuration: 2, mappedPlacesHaveExplicitPointType: true, mappedPlacesDoNotClaimEntrance: true, timetableReferences: 4, bookings: 13, bookedRecords: 0, confirmationCodes: 0 })
  })

  test("day-level MLIT review finds V11 corridors and adds one only to a working scenario", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the local Hokkaido V11 package path.")
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    if ((await page.locator(".language-button").innerText()).trim() === "EN") await activate(page, page.locator(".language-button"))

    const unresolvedEndpoints = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      let changed = 0
      let validSegmentPlacePairs = 0
      let activityEndpointsEqualSegment = 0
      await new Promise<void>((resolveWrite, rejectWrite) => {
        const transaction = db.transaction("stores", "readwrite")
        const objectStore = transaction.objectStore("stores")
        const request = objectStore.get("root")
        request.onsuccess = () => {
          const store = request.result as { activeTripId: string; trips: Array<Record<string, unknown>> }
          const trip = store.trips.find((item) => item.id === store.activeTripId)!
          const places = trip.places as Array<{ id: string }>
          const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
          for (const day of scenario.days as Array<{ activities: Array<Record<string, unknown>>; legs: Array<{ id: string; mode: string; fromActivityId: string; toActivityId: string; segments: Array<Record<string, unknown>> }> }>) {
            const activities = new Map(day.activities.map((activity) => [activity.id, activity]))
            for (const leg of day.legs) {
              if ((leg.mode !== "rail" && leg.mode !== "metro") || leg.segments.length !== 1) continue
              const segment = leg.segments[0]
              if (places.some((place) => place.id === segment.fromPlaceId) && places.some((place) => place.id === segment.toPlaceId)) validSegmentPlacePairs += 1
              const fromActivity = activities.get(leg.fromActivityId)!
              const toActivity = activities.get(leg.toActivityId)!
              const fromTransport = fromActivity.transport as { toPlaceId?: string } | undefined
              const toTransport = toActivity.transport as { fromPlaceId?: string } | undefined
              const activityOriginId = fromTransport?.toPlaceId ?? fromActivity.placeId
              const activityDestinationId = toTransport?.fromPlaceId ?? toActivity.placeId
              if (activityOriginId === segment.fromPlaceId && activityDestinationId === segment.toPlaceId) activityEndpointsEqualSegment += 1
              segment.fromPlaceId = `unresolved-origin:${leg.id}`
              segment.toPlaceId = `unresolved-destination:${leg.id}`
              changed += 1
            }
          }
          objectStore.put({ ...store, id: "root" })
        }
        transaction.oncomplete = () => resolveWrite()
        transaction.onerror = () => rejectWrite(transaction.error)
        transaction.onabort = () => rejectWrite(transaction.error)
      })
      db.close()
      return { changed, validSegmentPlacePairs, activityEndpointsEqualSegment }
    })
    expect(unresolvedEndpoints.changed).toBeGreaterThan(0)
    expect(unresolvedEndpoints.validSegmentPlacePairs).toBe(unresolvedEndpoints.changed)
    expect(unresolvedEndpoints.activityEndpointsEqualSegment).toBe(unresolvedEndpoints.changed)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(5)

    const before = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const scenarios = trip.scenarios as Array<Record<string, unknown>>
      const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
      return { tripId: trip.id, baselineId: baseline.id, activeScenarioId: trip.activeScenarioId, baseline: JSON.stringify(baseline) }
    })

    let totalMatches = 0
    let firstMatchDay = -1
    let firstMatchLegId = ""
    const dates = page.locator(".date-chip:not(.all-days)")
    await expect(dates).toHaveCount(5)
    for (let dayIndex = 0; dayIndex < await dates.count(); dayIndex += 1) {
      await activate(page, dates.nth(dayIndex))
      const review = page.getByTestId("mlit-day-review")
      if (!await review.count()) continue
      const toggle = review.getByRole("button", { name: "Check official rail corridors" })
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await activate(page, toggle)
      await expect.poll(async () => await review.locator(".mlit-day-review-row").count() + await review.locator(".mlit-day-review-empty").count()).toBeGreaterThan(0)
      const rows = review.locator(".mlit-day-review-row")
      const matchesToday = await rows.count()
      totalMatches += matchesToday
      if (matchesToday > 0 && firstMatchDay < 0) {
        firstMatchDay = dayIndex
        firstMatchLegId = (await rows.first().getAttribute("data-leg-id")) ?? ""
      }
    }
    expect(totalMatches).toBe(3)
    expect(firstMatchLegId).not.toBe("")
    const reviewAccessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(reviewAccessibility.violations.map((violation) => violation.id), JSON.stringify(reviewAccessibility.violations, null, 2)).toEqual([])

    const reviewed = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      return { activeScenarioId: trip.activeScenarioId, baseline: JSON.stringify(baseline) }
    })
    expect(reviewed).toEqual({ activeScenarioId: before.activeScenarioId, baseline: before.baseline })

    await activate(page, dates.nth(firstMatchDay))
    const review = page.getByTestId("mlit-day-review")
    const matchRow = review.locator(`.mlit-day-review-row[data-leg-id="${firstMatchLegId}"]`).first()
    await expect(matchRow).toBeVisible()
    const applyButton = matchRow.locator("button")
    await expect(applyButton).toBeEnabled()
    await activate(page, applyButton)
    await expect(applyButton).toBeDisabled()
    await expect(applyButton).toContainText("Added")
    await expect(page.locator(".day-metrics > div").nth(1).locator("strong")).toHaveText("1")
    await expect(page.locator(".scenario-select")).not.toHaveValue(before.baselineId)

    const saved = await page.evaluate(async ({ tripId, baselineId, legId, expectedBaseline }) => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === tripId)!
      const scenarios = trip.scenarios as Array<Record<string, unknown>>
      const baseline = scenarios.find((item) => item.id === baselineId)!
      const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
      const baselineLeg = (baseline.days as Array<{ legs: Array<Record<string, unknown>> }>).flatMap((day) => day.legs).find((item) => item.id === legId)!
      const activeLeg = (active.days as Array<{ legs: Array<Record<string, unknown>> }>).flatMap((day) => day.legs).find((item) => item.id === legId)!
      const segment = (activeLeg.segments as Array<Record<string, unknown>>).find((item) => item.id === `mlit-rail-reference:${legId}`)!
      const fromActivity = (active.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === activeLeg.fromActivityId)!
      const toActivity = (active.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === activeLeg.toActivityId)!
      const expectedOriginPlaceId = (fromActivity.transport as { toPlaceId?: string } | undefined)?.toPlaceId ?? fromActivity.placeId
      const expectedDestinationPlaceId = (toActivity.transport as { fromPlaceId?: string } | undefined)?.fromPlaceId ?? toActivity.placeId
      return {
        baselineUnchanged: JSON.stringify(baseline) === expectedBaseline,
        baselineImmutable: baseline.immutable,
        baselineGeometry: baselineLeg.geometryQuality,
        activeGeometry: activeLeg.geometryQuality,
        segmentGeometry: segment.geometryQuality,
        departure: segment.departure,
        arrival: segment.arrival,
        durationMinutes: segment.durationMinutes,
        durationStatus: segment.durationStatus,
        originPlaceId: segment.fromPlaceId,
        destinationPlaceId: segment.toPlaceId,
        expectedOriginPlaceId,
        expectedDestinationPlaceId,
        sourceUrl: segment.sourceUrl,
        evidenceStatus: (trip.evidence as Array<Record<string, unknown>>).find((item) => item.field === "transport_geometry" && item.sourceName === segment.sourceName)?.status,
      }
    }, { tripId: before.tripId, baselineId: before.baselineId, legId: firstMatchLegId, expectedBaseline: before.baseline })
    expect(saved).toMatchObject({
      baselineUnchanged: true,
      baselineImmutable: true,
      baselineGeometry: "unknown",
      activeGeometry: "reference",
      segmentGeometry: "reference",
      departure: null,
      arrival: null,
      durationMinutes: null,
      durationStatus: "unknown",
      originPlaceId: saved.expectedOriginPlaceId,
      destinationPlaceId: saved.expectedDestinationPlaceId,
      sourceUrl: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html",
      evidenceStatus: "unverified",
    })
    expect(await page.locator(".mlit-day-review-row").first().getByRole("button", { name: /Added/ }).isEnabled()).toBe(false)
  })

  test("official MLIT rail corridors stay local and apply only to an editable scenario", async ({ page }, testInfo) => {
    test.skip(!privatePackagePath, "Requires the local Hokkaido V11 package path.")
    test.setTimeout(120_000)
    const pageErrors: string[] = []
    page.on("pageerror", (error) => pageErrors.push(error.stack ?? error.message))
    const languageButton = page.locator(".language-button")
    if ((await languageButton.innerText()).trim() === "EN") await activate(page, languageButton)
    await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
    await page.setViewportSize({ width: 1440, height: 900 })

    const targetState = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      const days = baseline.days as Array<{ legs: Array<{ id: string; mode: string; segments: unknown[] }>; activities: Array<{ id: string; transport?: { mode: string } }> }>
      return {
        baselineId: baseline.id,
        baselineSignature: JSON.stringify(baseline),
        targets: days.flatMap((day, dayIndex) => day.legs
          .filter((leg) => ["rail", "metro"].includes(leg.mode) && leg.segments.length === 1)
          .map((leg) => ({ kind: "leg" as const, dayIndex, id: leg.id }))),
      }
    })
    expect(targetState.targets.length).toBeGreaterThan(0)

    const matchedTargets: typeof targetState.targets = []
    const matchDiagnostics: Array<{ kind: string; day: number; selected: boolean; inspector: boolean; matcher: boolean; result: boolean; candidates: number }> = []
    const dateChips = page.locator(".date-chip:not(.all-days)")
    const selectReferenceTarget = async (target: typeof targetState.targets[number]) => {
      await activate(page, dateChips.nth(target.dayIndex))
      if (target.kind === "leg") {
        for (const routeRow of await page.locator(".route-row[data-leg-id]").all()) {
          if (await routeRow.getAttribute("data-leg-id") === target.id) { await activate(page, routeRow); return true }
        }
        let routeTrayRow: Locator | null = null
        for (const candidateRow of await page.locator(".map-route-tray .route-tray-row[data-leg-id]").all()) {
          if (await candidateRow.getAttribute("data-leg-id") === target.id) { routeTrayRow = candidateRow; break }
        }
        if (!routeTrayRow) {
          const expandRoutes = page.locator(".map-route-tray .map-tray-more")
          if (await expandRoutes.count()) await activate(page, expandRoutes)
          for (const candidateRow of await page.locator(".map-route-tray .route-tray-row[data-leg-id]").all()) {
            if (await candidateRow.getAttribute("data-leg-id") === target.id) { routeTrayRow = candidateRow; break }
          }
        }
        if (!routeTrayRow) return false
        await activate(page, routeTrayRow)
        return true
      }
      for (const activityCard of await page.locator(".activity-card[data-activity-id]").all()) {
        if (await activityCard.getAttribute("data-activity-id") === target.id) { await activate(page, activityCard.locator(".activity-main")); return true }
      }
      return false
    }
    for (const target of targetState.targets) {
      const selected = await selectReferenceTarget(target)
      const inspector = page.getByRole("complementary", { name: "Selected" })
      const matcherButton = inspector.getByRole("button", { name: "Match official rail map" })
      if (!selected || await matcherButton.count() !== 1) {
        matchDiagnostics.push({ kind: target.kind, day: target.dayIndex, selected, inspector: await inspector.count() > 0, matcher: await matcherButton.count() > 0, result: false, candidates: 0 })
        continue
      }
      await activate(page, matcherButton)
      const candidateRows = inspector.locator(".mlit-rail-candidate")
      const noMatch = inspector.locator(".mlit-rail-empty")
      await expect.poll(async () => await candidateRows.count() + await noMatch.count()).toBeGreaterThan(0)
      const candidates = await inspector.getByRole("button", { name: /Use this corridor reference/ }).count()
      matchDiagnostics.push({ kind: target.kind, day: target.dayIndex, selected, inspector: true, matcher: true, result: true, candidates })
      if (candidates) matchedTargets.push(target)
    }
    expect(matchedTargets, JSON.stringify(matchDiagnostics)).toHaveLength(3)

    const target = matchedTargets[0]
    expect(await selectReferenceTarget(target)).toBe(true)
    const inspector = page.getByRole("complementary", { name: "Selected" })
    await activate(page, inspector.getByRole("button", { name: "Match official rail map" }))
    const applyButton = inspector.getByRole("button", { name: /Use this corridor reference/ })
    await expect(applyButton).toHaveCount(1)
    await expect(inspector).toContainText("Departure, arrival, duration, platform, service, and family access remain unknown")
    await activate(page, applyButton)
    const postApplyView = await page.evaluate(() => ({
      section: document.querySelector<HTMLElement>(".app-shell")?.dataset.section,
      mapFrames: document.querySelectorAll(".map-frame").length,
      mapRegions: document.querySelectorAll(".map-region").length,
      appText: document.body.innerText.slice(-900),
    }))
    expect(postApplyView.mapFrames, `${JSON.stringify({ ...postApplyView, pageErrors })}`).toBe(1)
    await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-route-geometry", "true")

    const saved = await page.evaluate(async ({ targetId, targetKind, baselineId, baselineSignature }) => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const scenarios = trip.scenarios as Array<Record<string, unknown>>
      const baseline = scenarios.find((scenario) => scenario.id === baselineId)!
      const active = scenarios.find((scenario) => scenario.id === trip.activeScenarioId)!
      let baselineQuality: unknown
      let currentQuality: unknown
      let currentReconnectRequired: unknown = false
      let segment: Record<string, unknown>
      if (targetKind === "leg") {
        const baselineLeg = (baseline.days as Array<{ legs: Array<Record<string, unknown>> }>).flatMap((day) => day.legs).find((item) => item.id === targetId)!
        const currentLeg = (active.days as Array<{ legs: Array<Record<string, unknown>> }>).flatMap((day) => day.legs).find((item) => item.id === targetId)!
        baselineQuality = baselineLeg.geometryQuality
        currentQuality = currentLeg.geometryQuality
        currentReconnectRequired = currentLeg.reconnectRequired
        segment = (currentLeg.segments as Array<Record<string, unknown>>)[0]
      } else {
        const baselineActivity = (baseline.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === targetId)!
        const currentActivity = (active.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === targetId)!
        baselineQuality = (baselineActivity.transport as Record<string, unknown>).geometryQuality
        currentQuality = (currentActivity.transport as Record<string, unknown>).geometryQuality
        segment = (currentActivity.segments as Array<Record<string, unknown>>).find((item) => item.id === `mlit-rail-reference:${targetId}`)!
      }
      const evidence = (trip.evidence as Array<Record<string, unknown>>).find((item) => item.field === "transport_geometry" && item.sourceName === segment.sourceName)
      return {
        baselineUnchanged: JSON.stringify(baseline) === baselineSignature,
        baselineImmutable: baseline.immutable === true,
        branchCreated: active.id !== baseline.id,
        baselineGeometry: baselineQuality,
        activeGeometry: currentQuality,
        segmentGeometry: segment.geometryQuality,
        geometryPointCount: Array.isArray(segment.geometry) ? segment.geometry.length : 0,
        departure: segment.departure,
        arrival: segment.arrival,
        durationMinutes: segment.durationMinutes,
        durationStatus: segment.durationStatus,
        geometry: segment.geometry,
        sourceStatus: evidence?.status,
        sourceUrl: segment.sourceUrl,
        reconnectRequired: currentReconnectRequired,
      }
    }, { targetId: target.id, targetKind: target.kind, baselineId: targetState.baselineId, baselineSignature: targetState.baselineSignature })
    expect(saved).toMatchObject({
      baselineUnchanged: true, baselineImmutable: true, branchCreated: true, baselineGeometry: "unknown",
      activeGeometry: "reference", segmentGeometry: "reference", departure: null, arrival: null,
      durationMinutes: null, durationStatus: "unknown", sourceStatus: "unverified",
      sourceUrl: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html", reconnectRequired: false,
    })
    expect(saved.geometryPointCount).toBeGreaterThan(2)

    await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true")
    const assertSelectedRouteFitsMap = async () => {
      const measureFit = () => page.evaluate((geometry) => {
        const frame = document.querySelector<HTMLElement>(".map-frame")
        const canvas = frame?.querySelector<HTMLElement>(".map-canvas")
        if (!frame || !canvas) return null
        const center = (frame.dataset.mapCenter ?? "").split(",").map(Number)
        const zoom = Number(frame.dataset.mapZoom)
        const rect = canvas.getBoundingClientRect()
        if (center.length !== 2 || center.some((value) => !Number.isFinite(value)) || !Number.isFinite(zoom) || rect.width === 0 || rect.height === 0) return null
        const worldSize = 512 * 2 ** zoom
        const mercator = ([longitude, latitude]: [number, number]) => {
          const latitudeRadians = Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180
          return {
            x: (longitude + 180) / 360 * worldSize,
            y: (1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2 * worldSize,
          }
        }
        const centerWorld = mercator(center as [number, number])
        const points = (geometry as [number, number][]).map((coordinate) => {
          const point = mercator(coordinate)
          let dx = point.x - centerWorld.x
          if (dx > worldSize / 2) dx -= worldSize
          if (dx < -worldSize / 2) dx += worldSize
          return { x: rect.width / 2 + dx, y: rect.height / 2 + point.y - centerWorld.y }
        })
        const routeSamples = points.flatMap((point, index) => {
          if (index === 0) return [point]
          const before = points[index - 1]
          const steps = Math.ceil(Math.hypot(point.x - before.x, point.y - before.y) / 8)
          return Array.from({ length: steps }, (_, step) => ({
            x: before.x + (point.x - before.x) * (step + 1) / steps,
            y: before.y + (point.y - before.y) * (step + 1) / steps,
          }))
        })
        const obstacleSelectors = [".map-provider-note", ".map-route-tray", ".time-scrubber", ".map-status", ".map-top-controls", "#plan-pane"]
        const overlayCollisions = obstacleSelectors.flatMap((selector) => {
          const element = document.querySelector<HTMLElement>(selector)
          if (!element || getComputedStyle(element).display === "none") return []
          const box = element.getBoundingClientRect()
          if (box.width === 0 || box.height === 0) return []
          const count = routeSamples.filter((point) => {
            const x = rect.left + point.x
            const y = rect.top + point.y
            return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
          }).length
          return count ? [{ selector, count, bounds: { left: box.left, top: box.top, right: box.right, bottom: box.bottom } }] : []
        })
        const label = frame.querySelector<HTMLElement>(".map-route-label")
        const labelBounds = label?.getBoundingClientRect()
        const labelCollisions = obstacleSelectors.filter((selector) => {
          const element = document.querySelector<HTMLElement>(selector)
          if (!element || getComputedStyle(element).display === "none" || getComputedStyle(element).visibility === "hidden") return false
          const box = element.getBoundingClientRect()
          if (!labelBounds || box.width === 0 || box.height === 0) return false
          return labelBounds.left < box.right && labelBounds.right > box.left && labelBounds.top < box.bottom && labelBounds.bottom > box.top
        })
        return {
          width: rect.width,
          height: rect.height,
          left: rect.left,
          top: rect.top,
          zoom,
          cameraTarget: frame.dataset.cameraTarget,
          cameraPadding: frame.dataset.cameraPadding,
          allPointsVisible: points.every((point) => point.x >= 16 && point.x <= rect.width - 16 && point.y >= 16 && point.y <= rect.height - 16),
          labelCount: frame.querySelectorAll(".map-route-label").length,
          labelText: label?.innerText,
          labelBounds: labelBounds ? { left: labelBounds.left, top: labelBounds.top, right: labelBounds.right, bottom: labelBounds.bottom } : null,
          labelCollisions,
          overlayCollisions,
          routePixelBounds: {
            west: Math.min(...points.map((point) => point.x)),
            east: Math.max(...points.map((point) => point.x)),
            north: Math.min(...points.map((point) => point.y)),
            south: Math.max(...points.map((point) => point.y)),
          },
        }
      }, saved.geometry as [number, number][])
      await expect.poll(measureFit, { timeout: 9_000 }).toMatchObject({ cameraTarget: "route", allPointsVisible: true, overlayCollisions: [], labelCollisions: [] })
      const fit = await measureFit()
      expect(fit, "selected route has a measurable map camera").not.toBeNull()
      expect(fit?.allPointsVisible, `route points must stay within the map canvas: ${JSON.stringify(fit)}`).toBe(true)
      expect(fit?.overlayCollisions, `selected route must clear map controls and overlays: ${JSON.stringify(fit)}`).toEqual([])
      expect(fit?.labelText, `selected route should render its timing label: ${JSON.stringify(fit)}`).toBeTruthy()
      expect(fit?.labelCollisions, `selected route label must clear map controls and overlays: ${JSON.stringify(fit)}`).toEqual([])
    }
    await assertSelectedRouteFitsMap()
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(axe.violations.map((violation) => violation.id), JSON.stringify(axe.violations, null, 2)).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
    if (testInfo.project.name === "chromium") {
      await expect(page.locator(".toast-message")).toBeHidden()
      await page.screenshot({ path: "/tmp/fieldtrip-mlit-sapporo-desktop-private.png", fullPage: false })
      await page.setViewportSize({ width: 390, height: 844 })
      await activate(page, page.locator(".inspector").getByRole("button", { name: /close/i }))
      await activate(page, page.locator(".mobile-nav button:nth-child(1)"))
      await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
      await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true")
      await assertSelectedRouteFitsMap()
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
      const mobileAxe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
      expect(mobileAxe.violations.map((violation) => violation.id), JSON.stringify(mobileAxe.violations, null, 2)).toEqual([])
      await page.screenshot({ path: "/tmp/fieldtrip-mlit-sapporo-mobile-private.png", fullPage: false })
    }
    expect(basemapRequestCount(page)).toBe(0)
  })

  test("Hokkaido map point editor keeps imported source points distinct from venue entrances", async ({ page }, testInfo) => {
    test.skip(!privatePackagePath, "Requires the private Hokkaido package path.")
    const target = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const places = trip.places as Array<{ id: string; coordinate: [number, number] | null; coordinateKind?: string | null }>
      const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      const days = scenario.days as Array<{ activities: Array<{ id: string; placeId?: string | null }> }>
      for (const [dayIndex, day] of days.entries()) {
        const activity = day.activities.find((item) => places.some((place) => place.id === item.placeId && place.coordinate))
        const place = activity && places.find((item) => item.id === activity.placeId)
        if (activity && place) return { dayIndex, activityId: activity.id, pointType: place.coordinateKind ?? null }
      }
      return null
    })
    expect(target).not.toBeNull()
    expect(["representative_point", "facility_proxy"]).toContain(target?.pointType)
    await activate(page, page.locator(".date-chip:not(.all-days)").nth(target!.dayIndex))
    await activate(page, page.locator(`.activity-card[data-activity-id="${target!.activityId}"] .activity-main`))
    const editor = page.locator(".place-coordinate-editor")
    await activate(page, editor.locator("summary"))
    await expect(editor.locator('[name="coordinateKind"]')).toHaveValue(target!.pointType!)
    await expect(editor.locator('[name="coordinateStatus"]')).toHaveValue("estimate")
    await expect(editor).toContainText(/Representative and facility points are not venue entrances|대표 지점과 시설 지점은 장소 입구가 아닙니다/)
    expect(await editor.locator("label").first().evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(10)
    expect(await editor.locator('input[name="coordinateLongitude"]').evaluate((element) => ({ fontSize: getComputedStyle(element).fontSize, minHeight: getComputedStyle(element).minHeight }))).toEqual({ fontSize: "16px", minHeight: "44px" })
    if (testInfo.project.name === "chromium") {
      await expect(page.locator(".toast-message")).toHaveCount(0)
      await page.screenshot({ path: "/tmp/fieldtrip-hokkaido-map-point-editor-private.png", fullPage: false })
    }
    expect(basemapRequestCount(page)).toBe(0)
  })

  test("Hokkaido V11 supports a sourced place edit with unknown reconnection", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the local Hokkaido package path.")
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1440, height: 900 })

    const sourcedStop = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      const places = new Map((trip.places as Array<{ id: string; coordinate: [number, number] | null; sourceUrl: string | null }>).map((place) => [place.id, place]))
      for (const [dayIndex, day] of (baseline.days as Array<{ activities: Array<{ status: string; placeId: string | null }> }>).entries()) {
        const activity = day.activities.find((item) => item.status === "planned" && item.placeId && places.get(item.placeId)?.coordinate && places.get(item.placeId)?.sourceUrl)
        if (!activity?.placeId) continue
        const place = places.get(activity.placeId)!
        return { dayIndex, coordinate: place.coordinate!, sourceUrl: place.sourceUrl! }
      }
      return null
    })
    expect(sourcedStop).not.toBeNull()
    if (!sourcedStop) return

    const dateChips = page.locator(".date-chip:not(.all-days)")
    await expect(dateChips).toHaveCount(5)
    await activate(page, dateChips.nth(sourcedStop.dayIndex))
    const pinsBefore = await page.locator(".map-place-dot").count()
    await activate(page, page.locator(".add-activity-button"))
    const dialog = page.getByRole("dialog")
    await dialog.locator('[name="title"]').fill("Japan plan location check")
    await activate(page, dialog.locator(".place-evidence-fields summary"))
    await dialog.locator('[name="longitude"]').fill(String(sourcedStop.coordinate[0]))
    await dialog.locator('[name="latitude"]').fill(String(sourcedStop.coordinate[1]))
    await activate(page, dialog.getByRole("button", { name: /Save|저장/ }))
    await expect(dialog.getByRole("alert")).toContainText(/HTTPS|출처/)
    await dialog.locator('[name="coordinateSource"]').fill(sourcedStop.sourceUrl)
    await activate(page, dialog.getByRole("button", { name: /Save|저장/ }))

    const newCard = page.locator('.activity-card').filter({ hasText: "Japan plan location check" })
    await expect(newCard).toBeVisible()
    await expect(page.locator(".inspector")).toContainText(/unverified|확인되지 않음/)
    await expect.poll(() => page.locator(".map-place-dot").count()).toBe(pinsBefore + 1)

    const editState = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const scenarios = trip.scenarios as Array<Record<string, unknown>>
      const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
      const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
      const activeDays = active.days as Array<{ activities: Array<{ id: string; title: string; placeId: string | null }>; legs: Array<{ toActivityId: string; geometryQuality: string }> }>
      const added = activeDays.flatMap((day) => day.activities).find((activity) => activity.title === "Japan plan location check")
      const tripPlaces = trip.places as Array<{ id: string; coordinate: [number, number] | null; evidence: Array<{ field: string; status: string; sourceUrl: string | null }> }>
      const addedPlace = tripPlaces.find((place) => place.id === added?.placeId)
      const baselineActivityCount = (baseline.days as Array<{ activities: unknown[] }>).reduce((total, day) => total + day.activities.length, 0)
      return {
        addedActivity: Boolean(added),
        baselineActivityCount,
        activeActivityCount: activeDays.reduce((total, day) => total + day.activities.length, 0),
        unknownReconnection: activeDays.some((day) => day.legs.some((leg) => leg.toActivityId === added?.id && leg.geometryQuality === "unknown")),
        addedPlace,
      }
    })
    expect(editState).toMatchObject({ addedActivity: true, baselineActivityCount: 133, activeActivityCount: 134, unknownReconnection: true })
    expect(editState.addedPlace).toMatchObject({ evidence: [expect.objectContaining({ field: "coordinate", status: "unverified", sourceUrl: sourcedStop.sourceUrl })] })
  })

  test("Hokkaido map point picking saves an estimate without claiming a verified entrance", async ({ page }, testInfo) => {
    test.skip(!privatePackagePath || !localMapPackPath, "Requires the private Hokkaido package and its local regional map pack.")
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 390, height: 844 })
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await page.locator('input[name="mapPack"]').setInputFiles(resolve(localMapPackPath!))
    await page.locator('input[name="attribution"]').fill("© OpenStreetMap contributors · Protomaps Basemap · ESA WorldCover (CC BY 4.0)")
    await page.locator('input[name="licenseUrl"]').fill("https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md")
    await toggleCheckbox(page, page.locator('input[name="licensed"]'), true)
    await activate(page, page.locator(".map-pack-form button[type=submit]"))
    await expect(page.getByTestId("map-status")).toContainText(/Offline regional map · route references|오프라인 지역 지도 · 경로 참조/, { timeout: 90_000 })
    const languageButton = page.locator(".language-button")
    if ((await languageButton.innerText()).trim() === "EN") await activate(page, languageButton)

    const target = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      for (const [dayIndex, day] of (baseline.days as Array<{ activities: Array<{ id: string; status: string; placeId: string | null; transport?: unknown }> }>).entries()) {
        const activity = day.activities.find((item) => item.status === "planned" && !item.transport && item.placeId)
        if (activity) return { dayIndex, activityId: activity.id }
      }
      return null
    })
    expect(target).not.toBeNull()
    if (!target) return

    await activate(page, page.locator(".mobile-nav button").nth(1))
    await activate(page, page.locator(".date-chip:not(.all-days)").nth(target.dayIndex))
    await activate(page, page.locator(`.activity-card[data-activity-id="${target.activityId}"] .activity-main`))
    const inspector = page.locator(".inspector")
    await activate(page, inspector.getByRole("button", { name: "Pick on map" }))
    const pickBanner = page.getByRole("region", { name: "Pick a map point" })
    await expect(pickBanner).toContainText("Tap the map")
    const canvas = page.locator(".maplibregl-canvas")
    const canvasBox = await canvas.boundingBox()
    expect(canvasBox).not.toBeNull()
    await canvas.click({ position: { x: Math.round(canvasBox!.width / 2) + 32, y: Math.round(canvasBox!.height * 0.43) } })
    await expect(pickBanner).toContainText("Estimated representative point · entrance not confirmed")
    await expect(pickBanner.locator("output")).toBeVisible()
    await expect(page.locator(".map-pick-preview-marker")).toBeVisible()
    await activate(page, pickBanner.getByRole("button", { name: "Choose again" }))
    await expect(page.locator(".map-pick-preview-marker")).toHaveCount(0)
    await canvas.focus()
    await page.keyboard.press("ArrowRight")
    const mapCenterButton = pickBanner.getByRole("button", { name: "Choose map center" })
    await mapCenterButton.focus()
    await page.keyboard.press("Enter")
    await expect(pickBanner.locator("output")).toBeVisible()
    const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(accessibility.violations.map((violation) => violation.id)).toEqual([])
    if (testInfo.project.name === "chromium") await page.screenshot({ path: "/tmp/fieldtrip-hokkaido-map-pick-private.png", fullPage: false })
    await activate(page, pickBanner.getByRole("button", { name: "Save estimate" }))
    await expect(page.locator(".inspector")).toBeVisible()
    const fixedReason = page.getByRole("textbox", { name: /Why is this fixed\?|고정 이유/ })
    if (await fixedReason.count()) expect((await fixedReason.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await expect(page.locator(".place-coordinate-section .evidence-pill")).toHaveText("estimate")
    if (testInfo.project.name === "chromium") await page.screenshot({ path: "/tmp/fieldtrip-hokkaido-map-estimate-private.png", fullPage: false })
    const saved = await page.evaluate(async (activityId) => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const scenarios = trip.scenarios as Array<Record<string, unknown>>
      const activity = scenarios.flatMap((item) => item.days as Array<{ activities: Array<{ id: string; placeId: string | null }> }>).flatMap((day) => day.activities).find((item) => item.id === activityId)!
      const place = (trip.places as Array<{ id: string; coordinate: [number, number] | null; coordinateKind: string; evidence: Array<{ field: string; status: string; sourceUrl: string | null; note: string }> }>).find((item) => item.id === activity.placeId)!
      const evidence = place.evidence.find((item) => item.field === "coordinate")!
      return { hasCoordinate: place.coordinate !== null, pointKind: place.coordinateKind, status: evidence.status, sourceUrl: evidence.sourceUrl, note: evidence.note }
    }, target.activityId)
    expect(saved.hasCoordinate).toBe(true)
    expect(saved.pointKind).toBe("representative_point")
    expect(saved.status).toBe("estimate")
    expect(saved.sourceUrl).toBeNull()
    expect(saved.note).toContain("not confirmed as an entrance")
    expect(basemapRequestCount(page)).toBe(0)
  })

  test("Today shows an imported boarding cutoff as non-live guidance", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the local Hokkaido package path.")
    test.setTimeout(120_000)
    const cutoffPlan = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      const days = baseline.days as Array<{
        activities: Array<{
          id: string
          status: string
          transport?: { boardingCutoffMinutes?: number | null }
        }>
        lastDeparture?: { source?: string } | null
      }>
      for (const [dayIndex, day] of days.entries()) {
        const targetIndex = day.activities.findIndex((activity) => activity.status === "planned" && (activity.transport?.boardingCutoffMinutes ?? 0) > 0)
        if (targetIndex < 0) continue
        return { dayIndex, precedingPlannedIds: day.activities.slice(0, targetIndex).filter((activity) => activity.status === "planned").map((activity) => activity.id), lastDepartureVerified: day.lastDeparture?.source === "verified" }
      }
      return null
    })
    expect(cutoffPlan).not.toBeNull()
    if (!cutoffPlan) return
    const dateChips = page.locator(".date-chip:not(.all-days)")
    await expect(dateChips).toHaveCount(5)
    await activate(page, dateChips.nth(cutoffPlan.dayIndex))
    await activate(page, page.getByRole("button", { name: /Today|오늘/ }))
    for (const activityId of cutoffPlan.precedingPlannedIds) {
      await activate(page, page.getByRole("button", { name: /Mark done|완료 표시/ }))
      await expect.poll(() => localActivityStatus(page, activityId)).toBe("done")
    }
    const cutoff = page.locator(".today-cutoff")
    if (!cutoffPlan.lastDepartureVerified) {
      const returnCheck = page.locator(".today-safety").first().locator(".today-route-check")
      await expect(returnCheck).toContainText(/Confirm return cutoff|귀가 출발 확인/)
      await expect(returnCheck).toContainText(/operator|운영사/)
    }
    await expect(cutoff).toBeVisible()
    await expect(cutoff).toContainText(/not live|실시간 아님/)
    await expect(cutoff.locator(".evidence-pill")).toBeVisible()
    await expect(cutoff.locator("small")).toContainText(/operator|운영사/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
    const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(accessibility.violations.map((violation) => violation.id)).toEqual([])
  })

  test("Hokkaido route references require sourced endpoints and remain opt-in", async ({ page }) => {
    test.skip(!privatePackagePath, "Requires the local Hokkaido package path.")
    test.setTimeout(120_000)
    let requestCount = 0
    await page.route("https://routing.example/route", async (route) => { requestCount += 1; await route.abort() })

    await page.setViewportSize({ width: 390, height: 844 })
    await activate(page, page.locator(".mobile-nav button:nth-child(5)"))
    const endpointField = page.getByLabel("Valhalla endpoint URL")
    await endpointField.fill("https://routing.example")
    await activate(page, page.getByRole("button", { name: /Save endpoint|endpoint 저장/ }))
    expect(requestCount).toBe(0)
    await expect(page.locator(".trip-select-wrap select option")).toHaveCount(1)
    await expect(page.locator(".trip-select-wrap select option").first()).not.toHaveText("New trip")
    const languageButton = page.locator(".language-button")
    if ((await languageButton.innerText()).trim() === "EN") {
      await activate(page, languageButton)
      await expect(page.locator("html")).toHaveAttribute("lang", "en")
      await expect(languageButton).toContainText("KO")
    }

    const target = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
        const request = indexedDB.open("fieldtrip-v1")
        request.onsuccess = () => resolveDb(request.result)
        request.onerror = () => rejectDb(request.error)
      })
      const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
        const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
        request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
        request.onerror = () => rejectStore(request.error)
      })
      db.close()
      const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
      const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
      const places = new Map((trip.places as Array<{ id: string; coordinate: [number, number] | null }>).map((place) => [place.id, place]))
      const days = baseline.days as Array<{ activities: Array<Record<string, unknown>> }>
      let eligiblePairs = 0
      let firstRoutable: { dayIndex: number; activityId: string } | null = null
      let firstBlocked: { dayIndex: number; activityId: string } | null = null
      for (const [dayIndex, day] of days.entries()) {
        for (const activity of day.activities) {
          const transport = activity.transport as { fromPlaceId?: string; toPlaceId?: string } | undefined
          const from = transport?.fromPlaceId ? places.get(transport.fromPlaceId) : undefined
          const to = transport?.toPlaceId ? places.get(transport.toPlaceId) : undefined
          if (activity.status !== "planned" || !transport) continue
          const hasSourcedEndpointCoordinates = Boolean(from?.coordinate && to?.coordinate)
          if (hasSourcedEndpointCoordinates) {
            eligiblePairs += 1
            if (!firstRoutable) firstRoutable = { dayIndex, activityId: activity.id }
          } else if (!firstBlocked) firstBlocked = { dayIndex, activityId: activity.id }
        }
      }
      return { eligiblePairs, firstRoutable, firstBlocked }
    })
    expect(target.eligiblePairs).toBe(5)
    expect(target.firstRoutable).not.toBeNull()
    expect(target.firstBlocked).not.toBeNull()

    await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
    const dateChips = page.locator(".date-chip:not(.all-days)")
    await expect(dateChips).toHaveCount(5)
    if (target.firstBlocked) {
      await activate(page, dateChips.nth(target.firstBlocked.dayIndex))
      const blockedCard = page.locator(`.activity-card[data-activity-id="${target.firstBlocked.activityId}"]`)
      await expect(blockedCard).toBeVisible()
      await activate(page, blockedCard.locator(".activity-main"))
      const blockedInspector = page.locator(".inspector")
      await expect(blockedInspector.getByRole("region", { name: "Route reference request" })).toBeVisible()
      await expect(blockedInspector).toContainText("Both stops need map coordinates.")
      await expect(blockedInspector.getByRole("button", { name: "Request route reference" })).toBeDisabled()
      await activate(page, blockedInspector.locator(".inspector-head button"))
    }
    const routableTarget = target.firstRoutable
    if (!routableTarget) return
    await activate(page, dateChips.nth(routableTarget.dayIndex))
    const routableCard = page.locator(`.activity-card[data-activity-id="${routableTarget.activityId}"]`)
    await expect(routableCard).toBeVisible()
    await activate(page, routableCard.locator(".activity-main"))
    const inspector = page.locator(".inspector")
    await expect(inspector.getByRole("region", { name: "Route reference request" })).toBeVisible()
    await expect(inspector.getByRole("button", { name: "Request route reference" })).toBeEnabled()
    expect(requestCount).toBe(0)
  })

  test("keeps regional map tiles and imported place markers on this device without network", async ({ page, context }, testInfo) => {
    test.skip(!privatePackagePath || !localMapPackPath || testInfo.project.name !== "chromium", "Requires local private trip and regional map package paths; runs only in Chromium.")
    test.setTimeout(120_000)
    const dateChips = page.locator(".date-chip:not(.all-days)")
    await expect(dateChips).toHaveCount(5)
    const mappedPlacesByDay = await mappedPlaceCounts(page)
    expect(mappedPlacesByDay.every((count) => count > 0), `Every Hokkaido day should contain its source-backed map places: ${JSON.stringify(mappedPlacesByDay)}`).toBe(true)
    await activate(page, page.locator(".mobile-nav button").nth(4))
    await page.locator('input[name="mapPack"]').setInputFiles(resolve(localMapPackPath!))
    await page.locator('input[name="attribution"]').fill("© OpenStreetMap contributors · Protomaps Basemap · ESA WorldCover (CC BY 4.0)")
    await page.locator('input[name="licenseUrl"]').fill("https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md")
    await toggleCheckbox(page, page.locator('input[name="licensed"]'), true)
    await activate(page, page.locator(".map-pack-form button[type=submit]"))
    const mapSettings = page.locator(".tool-section").filter({ has: page.getByRole("heading", { name: /Offline & maps|오프라인 및 지도/ }) })
    await expect(mapSettings.locator(".evidence-pill")).toHaveText(/Offline map stored on this device|이 기기에 저장된 오프라인 지도/, { timeout: 90_000 })
    const localStatus = page.getByTestId("map-status")
    await expect(localStatus).toContainText(/Offline regional map · route references|오프라인 지역 지도 · 경로 참조/, { timeout: 30_000 })
    const serviceWorkerState = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      return { controlled: Boolean(navigator.serviceWorker.controller), active: registration?.active?.state ?? null }
    })
    expect(serviceWorkerState.active).toBe("activated")
    if (!serviceWorkerState.controlled) {
      await page.reload()
      await expect(dateChips).toHaveCount(5)
    }
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await context.setOffline(true)
    try {
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
      await page.reload()
      await expect(dateChips).toHaveCount(5)
      await expect(localStatus).toContainText(/Offline regional map · route references|오프라인 지역 지도 · 경로 참조/, { timeout: 30_000 })
      for (let index = 0; index < mappedPlacesByDay.length; index += 1) {
        await activate(page, dateChips.nth(index))
        await expect.poll(() => page.locator(".map-place-dot").count()).toBe(mappedPlacesByDay[index])
      }
      await activate(page, page.locator(".mobile-nav button").nth(0))
      await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
      await expect(page.locator(".timeline")).toBeVisible()
      await expect(page.locator(".timeline .activity-card").first()).toBeVisible()
      await expect(page.locator(".map-route-tray")).toBeVisible()
      await expect(page.getByTestId("map-route-geometry-status")).toContainText(/0 of \d+ connections have geometry|경로 0\/\d+개 지도화/)
      await page.waitForTimeout(220)
      const grip = page.locator(".sheet-grip")
      const gripBox = await grip.boundingBox()
      expect(gripBox).not.toBeNull()
      await page.mouse.move(gripBox!.x + gripBox!.width / 2, gripBox!.y + gripBox!.height / 2)
      await page.mouse.down()
      await page.mouse.move(gripBox!.x + gripBox!.width / 2, gripBox!.y - 100, { steps: 6 })
      await page.mouse.up()
      await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "expanded")
      await expect(page.locator(".timeline .activity-card").first()).toBeVisible()
      await expect(localStatus).toHaveAttribute("data-map-idle", "true", { timeout: 30_000 })
      if (process.env.FIELDTRIP_PRIVATE_MAP_REVIEW_SCREENSHOT) {
        const assertCanvasMatchesContainer = async () => {
          const metrics = await page.locator(".maplibregl-canvas").evaluate((canvas) => {
            const rect = canvas.getBoundingClientRect()
            return { cssWidth: rect.width, cssHeight: rect.height, bufferWidth: canvas.width, bufferHeight: canvas.height, pixelRatio: window.devicePixelRatio }
          })
          expect(Math.abs(metrics.bufferWidth - metrics.cssWidth * metrics.pixelRatio)).toBeLessThanOrEqual(metrics.pixelRatio)
          expect(Math.abs(metrics.bufferHeight - metrics.cssHeight * metrics.pixelRatio)).toBeLessThanOrEqual(metrics.pixelRatio)
        }
        const bestMappedDay = mappedPlacesByDay.indexOf(Math.max(...mappedPlacesByDay))
        await activate(page, dateChips.nth(bestMappedDay))
        await expect.poll(() => page.locator(".map-place-dot").count()).toBe(mappedPlacesByDay[bestMappedDay])
        await page.setViewportSize({ width: 1440, height: 900 })
        await expect(localStatus).toHaveAttribute("data-map-idle", "true", { timeout: 30_000 })
        await assertCanvasMatchesContainer()
        const desktopPath = process.env.FIELDTRIP_PRIVATE_MAP_REVIEW_SCREENSHOT
        await page.screenshot({ path: desktopPath, fullPage: false })
        await page.setViewportSize({ width: 390, height: 844 })
        await expect(localStatus).toHaveAttribute("data-map-idle", "true", { timeout: 30_000 })
        await assertCanvasMatchesContainer()
        await expect(page.locator(".map-route-tray")).toBeVisible()
        await page.screenshot({ path: desktopPath.replace("-desktop.png", "-mobile.png"), fullPage: false })
      }
    } finally {
      await context.setOffline(false)
    }
  })
})

test("accepts a regional pack above 200 MiB when browser storage has headroom", async ({ page }, testInfo) => {
  const sizeBytes = localMapPackPath ? statSync(resolve(localMapPackPath)).size : 0
  test.skip(!localMapPackPath || sizeBytes <= 200 * 1024 * 1024 || testInfo.project.name !== "chromium", "Requires a PMTiles pack over 200 MiB; runs only in Chromium.")
  test.setTimeout(240_000)
  await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await page.locator('input[name="mapPack"]').setInputFiles(resolve(localMapPackPath!))
  await page.locator('input[name="attribution"]').fill("© OpenStreetMap contributors · Protomaps Basemap · ESA WorldCover (CC BY 4.0)")
  await page.locator('input[name="licenseUrl"]').fill("https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md")
  await toggleCheckbox(page, page.locator('input[name="licensed"]'), true)
  await activate(page, page.locator(".map-pack-form button[type=submit]"))
  const mapSettings = page.locator(".tool-section").filter({ has: page.getByRole("heading", { name: /Offline & maps|오프라인 및 지도/ }) })
  await expect(mapSettings.getByText("Offline map stored on this device", { exact: true })).toBeVisible({ timeout: 180_000 })
  await expect(mapSettings).toContainText(`${(sizeBytes / 1_048_576).toFixed(1)} MiB`)
  await expect(mapSettings).toContainText("SHA-256")
})

test("weather forecast is an explicit, privacy-limited action", async ({ page }, testInfo) => {
  const target = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const places = new Map((trip.places as Array<{ id: string; coordinate: [number, number] | null }>).map((place) => [place.id, place]))
    const days = scenario.days as Array<{ id: string; date: string; activities: Array<{ id: string; status: string; placeId: string | null; transport?: unknown }> }>
    let selected: { dayIndex: number; dayId: string; activityId: string } | null = null
    for (const [dayIndex, day] of days.entries()) {
      const activity = day.activities.find((item) => item.status === "planned" && !item.transport && item.placeId && places.get(item.placeId)?.coordinate)
      if (activity) { selected = { dayIndex, dayId: day.id, activityId: activity.id }; break }
    }
    if (!selected) throw new Error("Synthetic weather fixture needs one planned, mapped place.")
    const timeZone = trip.timezone as string
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
    const currentDate = new Map(parts.map((part) => [part.type, part.value]))
    const today = `${currentDate.get("year")}-${currentDate.get("month")}-${currentDate.get("day")}`
    const date = new Date(`${today}T00:00:00.000Z`)
    date.setUTCDate(date.getUTCDate() + 2)
    const visitDate = date.toISOString().slice(0, 10)
    const branch = structuredClone(scenario) as Record<string, unknown> & { days: typeof days }
    branch.id = "weather-browser-fixture"
    branch.name = "Weather browser fixture"
    branch.parentScenarioId = scenario.id
    branch.createdAt = new Date().toISOString()
    branch.immutable = false
    branch.edits = []
    branch.days = branch.days.map((day) => day.id === selected!.dayId ? { ...day, date: visitDate } : day)
    const tripIndex = (store.trips as Array<Record<string, unknown>>).findIndex((item) => item.id === trip.id)
    const trips = store.trips as Array<Record<string, unknown>>
    const nextTrip = { ...trip, scenarios: [...trip.scenarios as Array<Record<string, unknown>>, branch], activeScenarioId: branch.id }
    trips[tripIndex] = nextTrip
    const transaction = db.transaction("stores", "readwrite")
    transaction.objectStore("stores").put(store)
    await new Promise<void>((resolveWrite, rejectWrite) => {
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
    })
    db.close()
    return { ...selected, visitDate }
  })
  await page.reload()
  await mockOpenMeteoInPage(page, target.visitDate)
  await activate(page, page.locator(".date-chip:not(.all-days)").nth(target.dayIndex))
  await activate(page, page.locator(`[data-activity-id="${target.activityId}"] .activity-main`))
  const weather = page.locator(".weather-section")
  const requestButton = weather.getByRole("button", { name: /Get weather forecast/ })
  await expect(requestButton).toBeEnabled()
  await expect(weather).toContainText("Weather stays unknown until you request a forecast.")
  expect(await weatherRequestSummary(page)).toMatchObject({ count: 0 })
  await activate(page, requestButton)
  await expect(weather.locator(".weather-forecast-card")).toContainText("Light snow")
  await expect(weather).toContainText("Weather data: Open-Meteo")
  await expect(weather).toContainText("When requested, this location’s latitude/longitude and trip time zone go to Open-Meteo")
  expect(await weatherRequestSummary(page)).toEqual({ count: 1, keys: ["daily", "forecast_days", "latitude", "longitude", "timezone"], locationAndForecastOnly: true })
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "/tmp/fieldtrip-weather-synthetic.png", fullPage: false })
})

test("theme, Korean labels and local offline shell remain usable", async ({ page }, testInfo) => {
  const viewportMeta = await page.locator('meta[name="viewport"]').getAttribute("content")
  expect(viewportMeta).toContain("viewport-fit=cover")
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/fieldtrip-apple-touch.png")
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes")
  await activate(page, page.getByRole("button", { name: /Language · KO/ }))
  await expect(page.locator("html")).toHaveAttribute("lang", "ko")
  await expect(page.getByRole("navigation", { name: "날짜" })).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "더보기" }))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await activate(page, page.getByRole("button", { name: "dark", exact: true }))
  await expect(page.locator("html")).toHaveClass(/dark/)
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#25282a")
  const darkPanel = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(darkPanel.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  await page.screenshot({ path: `evidence/screenshots/${testInfo.project.name}-dark-ko.png`, fullPage: false })
  await activate(page, page.getByRole("button", { name: "light", exact: true }))
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#fafaf8")
})

test("tablet detail mode gives the map room and restores the plan on close", async ({ page, isMobile }) => {
  if (page.viewportSize()?.width !== 810 || isMobile) test.skip()
  await expect(page.getByRole("button", { name: "Trip map" })).toBeVisible()
  await expect(page.locator(".date-strip")).toBeVisible()
  await expect(page.locator(".map-status")).toBeVisible({ timeout: 15_000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  await page.screenshot({ path: "evidence/screenshots/tablet-810-layout.png", fullPage: false })
  await activate(page, page.locator(".activity-main").first())
  await expect(page.locator(".inspector")).toBeVisible()
  await expect(page.locator(".plan-pane")).toBeHidden()
  expect((await page.locator(".map-region").boundingBox())?.width ?? 0).toBeGreaterThan(700)
  await page.screenshot({ path: "evidence/screenshots/tablet-810-inspector.png", fullPage: false })
  await activate(page, page.locator(".inspector-head button"))
  await expect(page.locator(".plan-pane")).toBeVisible()
})

test("mobile sheet exposes one-handed Today actions without horizontal overflow", async ({ page, isMobile }) => {
  if (!isMobile) test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
  const dateLabelsFit = await page.locator(".date-chip").evaluateAll((chips) => chips.every((chip) => {
    const chipRect = chip.getBoundingClientRect()
    return [...chip.querySelectorAll("span, strong")].every((label) => {
      const rect = label.getBoundingClientRect()
      return rect.left >= chipRect.left && rect.right <= chipRect.right && rect.top >= chipRect.top && rect.bottom <= chipRect.bottom
    })
  }))
  expect(dateLabelsFit).toBe(true)
  await activate(page, page.getByRole("button", { name: "Today" }))
  await expect(page.getByRole("heading", { name: "From here to what’s next" })).toBeVisible()
  await expect(page.getByRole("button", { name: "+15 min" })).toBeVisible()
  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  expect((await directions.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  expect(overflow).toBe(false)
  await page.screenshot({ path: "evidence/screenshots/mobile-today-390.png", fullPage: false })
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  await page.screenshot({ path: "evidence/screenshots/mobile-today-375.png", fullPage: false })
})

test("Today exposes external directions for the next stop without changing route evidence", async ({ page }, testInfo) => {
  await activate(page, page.getByRole("button", { name: "Today" }))
  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  await expect(directions).toHaveAttribute("target", "_blank")
  await expect(directions).toHaveAttribute("rel", "noopener noreferrer")
  const href = new URL(await directions.getAttribute("href") ?? "")
  expect(href.origin).toBe("https://www.google.com")
  expect(href.pathname).toBe("/maps/dir/")
  expect(href.searchParams.get("destination")).toBe("45.52,-122.681")

  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".map-status")).not.toContainText("Loading map")
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/today-directions-desktop.png", fullPage: false })
    const accessibility = await new AxeBuilder({ page }).include(".today-panel").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(accessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    await page.context().route("https://www.google.com/maps/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Directions fixture</title>" }))
    const popupPromise = page.waitForEvent("popup")
    await activate(page, directions)
    const popup = await popupPromise
    await expect(popup).toHaveURL(href.href)
    await popup.close()
  }
})

test("Today sends a place name instead of a logistics label when the destination point is unknown", async ({ page }) => {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const transaction = db.transaction("stores", "readwrite")
    await new Promise<void>((resolveTransaction, rejectTransaction) => {
      transaction.oncomplete = () => resolveTransaction()
      transaction.onerror = () => rejectTransaction(transaction.error)
      transaction.onabort = () => rejectTransaction(transaction.error)
      const request = transaction.objectStore("stores").get("root")
      request.onsuccess = () => {
        const store = request.result as Record<string, unknown>
        const trips = store.trips as Array<Record<string, unknown>>
        const trip = trips.find((item) => item.id === store.activeTripId)!
        const places = trip.places as Array<Record<string, unknown>>
        const destination = places.find((item) => item.id === "pdx-a")!
        destination.coordinate = null
        destination.coordinateKind = null
        destination.localName = "例の庭園"
        const scenarios = trip.scenarios as Array<Record<string, unknown>>
        const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
        const days = active.days as Array<Record<string, unknown>>
        const activities = days[0].activities as Array<Record<string, unknown>>
        activities[0].title = "Collect stroller at the entrance"
        transaction.objectStore("stores").put({ ...store, id: "root" })
      }
      request.onerror = () => rejectTransaction(request.error)
    })
    db.close()
  })
  await page.reload()
  await activate(page, page.getByRole("button", { name: "Today" }))

  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  const href = new URL(await directions.getAttribute("href") ?? "")
  expect(href.searchParams.get("destination")).toBe("例の庭園")
  expect(href.searchParams.get("destination")).not.toContain("Collect stroller")
})

test("mobile map itinerary sheet expands and collapses with keyboard controls", async ({ page, isMobile }) => {
  if (!isMobile) test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
  const shell = page.locator(".app-shell")
  const pane = page.locator(".plan-pane")
  await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await expect(page.locator(".plan-heading p")).toBeHidden()
  expect(await page.locator(".plan-title-row h1").evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(20)
  await page.waitForTimeout(250)
  const compactHeight = await pane.evaluate((element) => element.getBoundingClientRect().height)
  const grip = page.getByRole("separator", { name: "Drag to resize itinerary sheet" })
  const bounds = await grip.boundingBox()
  if (!bounds) throw new Error("The mobile itinerary sheet grip is not visible.")
  await grip.focus()
  await grip.press("ArrowUp")
  await expect(shell).toHaveAttribute("data-sheet", "expanded")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(compactHeight + 100)
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("")
  await expect(page.locator(".day-metrics")).toBeHidden()
  await expect(page.locator(".readiness-panel")).toBeVisible()
  await expect(page.locator(".activity-card").first()).toBeInViewport({ ratio: 0.5 })
  const expandedMapControls = await page.evaluate(() => {
    const route = document.querySelector(".map-route-tray")?.getBoundingClientRect()
    const scrubber = document.querySelector(".time-scrubber")?.getBoundingClientRect()
    const disclosure = document.querySelector(".map-provider-note")?.getBoundingClientRect()
    const sheet = document.querySelector(".plan-pane")?.getBoundingClientRect()
    if (!route || !scrubber || !disclosure || !sheet) return null
    return {
      routeVisible: route.width > 0 && route.height > 0,
      scrubberVisible: scrubber.width > 0 && scrubber.height > 0,
      separatedHorizontally: route.right <= scrubber.left || scrubber.right <= route.left,
      belowDisclosure: route.top >= disclosure.bottom && scrubber.top >= disclosure.bottom,
      aboveSheet: route.bottom <= sheet.top && scrubber.bottom <= sheet.top,
      withinViewport: route.left >= 0 && scrubber.left >= 0 && route.right <= window.innerWidth && scrubber.right <= window.innerWidth,
    }
  })
  expect(expandedMapControls).toEqual({ routeVisible: true, scrubberVisible: true, separatedHorizontally: true, belowDisclosure: true, aboveSheet: true, withinViewport: true })
  await expect(page.locator(".map-route-geometry-compact")).toBeVisible()
  await expect(page.locator(".map-route-geometry-compact")).toHaveText("2/2 mapped")
  await expect(page.locator(".scrubber-label-short")).toBeVisible()
  await expect(page.locator(".scrubber-label-short")).toHaveText("Time")
  await page.screenshot({ path: "evidence/screenshots/mobile-map-sheet-expanded.png", fullPage: false })
  await grip.focus()
  await grip.press("ArrowDown")
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(compactHeight + 40)
  await activate(page, page.getByRole("button", { name: "Plan", exact: true }))
  await expect(shell).toHaveAttribute("data-section", "plan")
  await expect(page.locator(".map-route-tray")).toBeHidden()
  await page.screenshot({ path: "evidence/screenshots/mobile-plan-route-tray-hidden.png", fullPage: false })
})

test("responsive itinerary sheet expands and collapses with pointer drag", async ({ page }, testInfo) => {
  if (testInfo.project.name !== "chromium") test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
  const shell = page.locator(".app-shell")
  const pane = page.locator(".plan-pane")
  await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await page.waitForTimeout(220)
  const grip = page.locator(".sheet-grip")
  const gripBox = await grip.boundingBox()
  if (!gripBox) throw new Error("The responsive itinerary sheet grip is not visible.")
  const x = gripBox.x + gripBox.width / 2
  const y = gripBox.y + gripBox.height / 2
  const compactHeight = await pane.evaluate((element) => element.getBoundingClientRect().height)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 100, { steps: 6 })
  await page.mouse.up()
  await expect(shell).toHaveAttribute("data-sheet", "expanded")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(compactHeight + 80)
  await page.waitForTimeout(220)
  const expandedGrip = await grip.boundingBox()
  if (!expandedGrip) throw new Error("The expanded itinerary sheet grip is not visible.")
  const expandedX = expandedGrip.x + expandedGrip.width / 2
  const expandedY = expandedGrip.y + expandedGrip.height / 2
  await page.mouse.move(expandedX, expandedY)
  await page.mouse.down()
  await page.mouse.move(expandedX, expandedY + 100, { steps: 6 })
  await page.mouse.up()
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(compactHeight + 40)
})

test("licensed local PMTiles pack works without network requests", async ({ page, context }, testInfo) => {
  if (!["chromium", "mobile-webkit"].includes(testInfo.project.name)) test.skip()
  if (testInfo.project.name === "mobile-webkit") test.setTimeout(120_000)
  let basemapRequests = 0
  await page.route("https://tile.openstreetmap.org/**", (route) => { basemapRequests += 1; return route.abort() })
  await page.goto("/")
  await seedLegacyRegressionTrip(page)
  await expect(page.getByRole("heading", { name: "San Francisco · family trip" })).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "More", exact: true }))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await page.locator('input[name="mapPack"]').setInputFiles({ name: "synthetic-fixture.pmtiles", mimeType: "application/vnd.pmtiles", buffer: minimalRasterPack() })
  await page.locator('input[name="attribution"]').fill("Synthetic test fixture")
  await page.locator('input[name="licenseUrl"]').fill("https://example.com/test-fixture")
  const permissionCheckbox = page.locator('input[name="licensed"]')
  if (page.context().browser()?.browserType().name() === "webkit") {
    await permissionCheckbox.focus()
    await permissionCheckbox.press("Space")
  } else await permissionCheckbox.check()
  await activate(page, page.getByRole("button", { name: "Install offline map" }))
  await expect(page.getByText("Offline map stored on this device", { exact: true })).toBeVisible({ timeout: 90_000 })
  const localStatus = page.getByText("Offline regional map · route references", { exact: true })
  if (testInfo.project.name !== "mobile-webkit") await expect(localStatus).toBeVisible({ timeout: 30_000 })
  const requestsAfterInstall = basemapRequests
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? null), { timeout: 30_000 }).toBe("activated")
  const serviceWorkerState = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    return {
      controlled: Boolean(navigator.serviceWorker.controller),
      active: registration?.active?.state ?? null,
      installing: registration?.installing?.state ?? null,
      waiting: registration?.waiting?.state ?? null,
    }
  })
  expect(serviceWorkerState.active).toBe("activated")
  if (!serviceWorkerState.controlled) {
    await page.reload()
    await expect(page.getByRole("heading", { name: "San Francisco · family trip" })).toBeVisible()
  }
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const shellCacheState = await page.evaluate(async () => {
    const manifest = await fetch("asset-manifest.json").then((response) => response.json()) as Record<string, { file?: string; css?: string[]; assets?: string[] }>
    const paths = Object.values(manifest).flatMap((entry) => [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]).filter((path): path is string => typeof path === "string")
    const cache = await caches.open("fieldtrip-shell-v3")
    const missing = await Promise.all([...new Set(paths)].map(async (path) => await cache.match(new URL(path, location.href).href, { ignoreVary: true }) ? null : path)).then((items) => items.filter((path): path is string => path !== null))
    return missing
  })
  expect(shellCacheState).toEqual([])
  await context.setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
  if (testInfo.project.name !== "mobile-webkit") await expect(localStatus).toBeVisible()
  expect(basemapRequests).toBe(requestsAfterInstall)
  await page.reload()
  await expect(page.getByRole("heading", { name: "San Francisco · family trip" })).toBeVisible()
  if (testInfo.project.name === "mobile-webkit") {
    await activate(page, page.getByRole("button", { name: "More", exact: true }))
    await expect(page.getByText("Offline map stored on this device", { exact: true })).toBeVisible()
  } else {
    await expect(localStatus).toBeVisible({ timeout: 30_000 })
    await activate(page, page.getByRole("button", { name: "Trip map" }))
    await expect(page.getByRole("button", { name: "Trip map" })).toHaveClass(/active/)
    await activate(page, page.locator(".date-chip:not(.all-days)").nth(4))
    await expect(page.getByTestId("map-route-geometry-status")).toHaveAttribute("aria-label", "4 of 4 connections have geometry")
    await activate(page, page.locator(".route-tray-row").first())
    await expect(page.locator(".route-tray-row.active")).toHaveCount(1)
    await page.waitForTimeout(600)
  }
  if (testInfo.project.name === "chromium") {
    await page.screenshot({ path: "evidence/screenshots/offline-regional-map.png", fullPage: false })
    await page.setViewportSize({ width: 810, height: 1080 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})

test("a damaged offline map can be removed without losing the trip", async ({ page }, testInfo) => {
  if (!["chromium", "mobile-webkit"].includes(testInfo.project.name)) test.skip()
  await page.route("https://tile.openstreetmap.org/**", (route) => route.abort())
  const activityCountBefore = await page.locator(".timeline-group").count()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "More", exact: true }))
  else await activate(page, page.getByRole("button", { name: "Trip library actions" }))
  await page.locator('input[name="mapPack"]').setInputFiles({ name: "synthetic-recovery-fixture.pmtiles", mimeType: "application/vnd.pmtiles", buffer: minimalRasterPack() })
  await page.locator('input[name="attribution"]').fill("Synthetic test fixture")
  await page.locator('input[name="licenseUrl"]').fill("https://example.com/test-fixture")
  const permissionCheckbox = page.locator('input[name="licensed"]')
  if (page.context().browser()?.browserType().name() === "webkit") {
    await permissionCheckbox.focus()
    await permissionCheckbox.press("Space")
  } else await permissionCheckbox.check()
  await activate(page, page.getByRole("button", { name: "Install offline map" }))
  await expect(page.getByText("Offline map stored on this device", { exact: true })).toBeVisible({ timeout: 30_000 })

  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const tx = db.transaction(["mapPacks", "mapChunks"], "readwrite")
      const packRequest = tx.objectStore("mapPacks").get("active")
      packRequest.onsuccess = () => {
        const pack = packRequest.result as { sha256: string }
        const chunks = tx.objectStore("mapChunks")
        const chunkRequest = chunks.get([pack.sha256, 0])
        chunkRequest.onsuccess = () => {
          const chunk = chunkRequest.result as { packHash: string; index: number; data: ArrayBuffer; sha256: string }
          const damaged = new Uint8Array(chunk.data.slice(0))
          damaged[0] ^= 0xff
          chunks.put({ ...chunk, data: damaged.buffer })
        }
      }
      tx.oncomplete = () => resolveWrite()
      tx.onerror = () => rejectWrite(tx.error)
      tx.onabort = () => rejectWrite(tx.error)
    })
    db.close()
  })

  await page.reload()
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  const recoveryAlert = page.getByTestId("offline-map-recovery")
  await expect(recoveryAlert).toBeVisible({ timeout: 30_000 })
  await expect(recoveryAlert).toContainText("Offline map needs repair")
  await expect(page.getByTestId("offline-map-recovery-details")).toHaveCount(0)
  await expect(page.locator(".timeline-group")).toHaveCount(activityCountBefore)
  await expect.poll(async () => await page.locator(".map-status").textContent()).not.toBe("Loading map")
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/offline-map-recovery-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/offline-map-recovery-mobile.png", fullPage: false })

  await activate(page, recoveryAlert.getByRole("button", { name: "Repair", exact: true }))
  const recoveryDetails = page.getByTestId("offline-map-recovery-details")
  await expect(recoveryDetails).toBeVisible()
  await expect(recoveryDetails).toContainText(/\d+ KiB/)
  await expect.poll(() => recoveryDetails.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= window.innerHeight
  })).toBe(true)
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/offline-map-repair-details-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/offline-map-repair-details-mobile.png", fullPage: false })
  await activate(page, recoveryDetails.getByRole("button", { name: "Remove damaged map", exact: true }))
  await expect(recoveryDetails).toHaveCount(0)
  await expect(page.getByText("Offline itinerary · no regional map pack", { exact: true })).toBeVisible()
  const activeTripName = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<{ activeTripId: string; trips: Array<{ id: string; name: string }> }>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    return store.trips.find((trip) => trip.id === store.activeTripId)?.name ?? null
  })
  expect(activeTripName).toBe("Portland family weekend · test fixture")
})

test("primary screens meet automated WCAG 2.2 AA checks", async ({ page }) => {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    nodes: violation.nodes.map((node) => ({ target: node.target, html: node.html, summary: node.failureSummary })),
  }))).toEqual([])
})
