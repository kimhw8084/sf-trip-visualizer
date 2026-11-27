import Dexie, { type Table } from "dexie"
import type { AppStore, Trip } from "@/domain/model"
import { appStoreSchema } from "@/domain/schema"

export type OfflineMapPack = {
  id: "active"
  fileName: string
  originalName: string
  sizeBytes: number
  sha256: string
  tileType: "raster" | "vector"
  bounds: [number, number, number, number]
  center: [number, number]
  minZoom: number
  maxZoom: number
  attribution: string
  licenseUrl: string
  installedAt: string
}

export type OfflineMapChunk = { packHash: string; index: number; data: ArrayBuffer }
export type UndoSnapshot = { id?: number; savedAt: string; store: AppStore }
export const offlineMapChunkSize = 4 * 1024 * 1024
export const undoHistoryLimit = 25

class FieldtripDatabase extends Dexie {
  stores!: Table<AppStore, string>
  mapPacks!: Table<OfflineMapPack, string>
  mapChunks!: Table<OfflineMapChunk, [string, number]>
  undoSnapshots!: Table<UndoSnapshot, number>

  constructor() {
    super("fieldtrip-v1")
    this.version(1).stores({ stores: "id" })
    this.version(2).stores({ stores: "id", mapPacks: "id" })
    this.version(3).stores({ stores: "id", mapPacks: "id", mapChunks: "[packHash+index],packHash" })
    this.version(4).stores({ stores: "id", mapPacks: "id", mapChunks: "[packHash+index],packHash", undoSnapshots: "++id,savedAt" })
  }
}

export const database = new FieldtripDatabase()
const storeKey = "root"

export async function loadStore(): Promise<AppStore> {
  const existing = await database.stores.get(storeKey)
  if (!existing) {
    const { createInitialStore } = await import("@/domain/legacy-import")
    const seed = createInitialStore()
    await saveStore(seed)
    return seed
  }
  const parsed = appStoreSchema.safeParse(existing)
  if (!parsed.success) throw new Error("Your local itinerary needs recovery. Export a backup before continuing.")
  return parsed.data
}

export async function saveStore(store: AppStore): Promise<void> {
  const validated = appStoreSchema.parse(store)
  await database.transaction("rw", database.stores, async () => {
    await database.stores.put({ ...validated, id: storeKey } as AppStore & { id: string })
  })
}

export async function replaceStore(store: AppStore): Promise<void> {
  const validated = appStoreSchema.parse(store)
  await database.transaction("rw", database.stores, async () => {
    await database.stores.put({ ...validated, id: storeKey } as AppStore & { id: string })
  })
}

export async function loadUndoHistory(): Promise<AppStore[]> {
  const entries = await database.undoSnapshots.orderBy("id").reverse().limit(undoHistoryLimit).toArray()
  return entries.reverse().map((entry) => entry.store)
}

export async function saveUndoSnapshot(store: AppStore): Promise<void> {
  await database.undoSnapshots.add({ savedAt: new Date().toISOString(), store })
  const excess = await database.undoSnapshots.orderBy("id").reverse().offset(undoHistoryLimit).primaryKeys()
  if (excess.length) await database.undoSnapshots.bulkDelete(excess)
}

export async function removeLatestUndoSnapshot(): Promise<void> {
  const latest = await database.undoSnapshots.orderBy("id").last()
  if (latest?.id !== undefined) await database.undoSnapshots.delete(latest.id)
}

export async function addTrip(store: AppStore, trip: Trip): Promise<AppStore> {
  const next = { ...store, activeTripId: trip.id, trips: [...store.trips, trip] }
  await saveStore(next)
  return next
}

export async function loadOfflineMapPack(): Promise<OfflineMapPack | null> {
  const stored = await database.mapPacks.get("active") as (OfflineMapPack & { blob?: Blob }) | undefined
  if (!stored) return null
  if (stored.blob instanceof Blob) {
    const { blob, ...metadata } = stored
    await saveOfflineMapPack(metadata, blob)
    return metadata
  }
  if (!(await database.mapChunks.get([stored.sha256, 0]))) {
    await database.mapPacks.delete("active")
    return null
  }
  return stored
}

export async function saveOfflineMapPack(pack: OfflineMapPack, file: File | Blob, onProgress?: (percent: number) => void): Promise<void> {
  const previous = await database.mapPacks.get("active")
  if (previous?.sha256 === pack.sha256 && await database.mapChunks.get([pack.sha256, 0])) {
    await database.mapPacks.put(pack)
    return
  }
  await database.mapChunks.where("packHash").equals(pack.sha256).delete()
  try {
    const chunks = Math.ceil(file.size / offlineMapChunkSize)
    for (let index = 0; index < chunks; index += 1) {
      const start = index * offlineMapChunkSize
      const data = await file.slice(start, Math.min(start + offlineMapChunkSize, file.size)).arrayBuffer()
      await database.mapChunks.put({ packHash: pack.sha256, index, data })
      onProgress?.(Math.round(((index + 1) / chunks) * 100))
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    await database.transaction("rw", database.mapPacks, database.mapChunks, async () => {
      await database.mapPacks.put(pack)
      if (previous && previous.sha256 !== pack.sha256) await database.mapChunks.where("packHash").equals(previous.sha256).delete()
    })
  } catch (error) {
    await database.mapChunks.where("packHash").equals(pack.sha256).delete()
    throw error
  }
}

export async function removeOfflineMapPack(): Promise<void> {
  const pack = await database.mapPacks.get("active")
  await database.transaction("rw", database.mapPacks, database.mapChunks, async () => {
    await database.mapPacks.delete("active")
    if (pack) await database.mapChunks.where("packHash").equals(pack.sha256).delete()
  })
}
