import type { RangeResponse, Source } from "pmtiles"
import { database, offlineMapChunkSize, type OfflineMapPack } from "@/lib/database"

/** Reads local PMTiles ranges from small IndexedDB ArrayBuffer chunks. */
export class IndexedDbPackSource implements Source {
  private readonly chunkCache = new Map<number, Uint8Array>()
  private readonly pack: OfflineMapPack

  constructor(pack: OfflineMapPack) {
    this.pack = pack
  }

  getKey() {
    return this.pack.fileName
  }

  private async getChunk(index: number): Promise<Uint8Array> {
    const cached = this.chunkCache.get(index)
    if (cached) {
      this.chunkCache.delete(index)
      this.chunkCache.set(index, cached)
      return cached
    }
    const chunk = await database.mapChunks.get([this.pack.sha256, index])
    if (!chunk) throw new Error(`Offline map data is incomplete at chunk ${index}. Remove this pack and install it again.`)
    const data = new Uint8Array(chunk.data)
    this.chunkCache.set(index, data)
    if (this.chunkCache.size > 4) this.chunkCache.delete(this.chunkCache.keys().next().value!)
    return data
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError")
    if (etag && etag !== this.pack.sha256) throw new Error("The active offline map changed while it was being read.")
    const end = Math.min(offset + length, this.pack.sizeBytes)
    const result = new Uint8Array(Math.max(0, end - offset))
    if (!result.byteLength) return { data: result.buffer, etag: this.pack.sha256 }
    const firstChunk = Math.floor(offset / offlineMapChunkSize)
    const lastChunk = Math.floor((end - 1) / offlineMapChunkSize)
    for (let index = firstChunk; index <= lastChunk; index += 1) {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError")
      const chunk = await this.getChunk(index)
      const chunkStart = index * offlineMapChunkSize
      const copyStart = Math.max(offset, chunkStart)
      const copyEnd = Math.min(end, chunkStart + chunk.byteLength)
      result.set(chunk.subarray(copyStart - chunkStart, copyEnd - chunkStart), copyStart - offset)
    }
    return { data: result.buffer, etag: this.pack.sha256 }
  }
}
