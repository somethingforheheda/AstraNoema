import { PART_SIZE, type AssetFile, type AssetLease, type AssetRepository, type Piece } from './asset-contract'

type Bytes = Uint8Array<ArrayBuffer>
export type AssetStreamRequest = {
  lease: AssetLease
  file: AssetFile
  budget: number
  start: number
  end: number
  signal: AbortSignal
  fetchPart: (start: number, end: number, signal: AbortSignal) => Promise<Bytes>
  cacheOnly?: boolean
  clientId?: string
  media?: boolean
}

const CONCURRENCY = 4
const VIDEO_START = 192 * 1024
const cancelled = () => new DOMException('Asset stream cancelled', 'AbortError')
export const sameLease = (a: AssetLease, b: AssetLease) =>
  a.scope === b.scope && a.access === b.access && a.generation === b.generation
type Consumer = {
  lease: AssetLease
  clientId?: string
  media?: boolean
  id: string
  abort: (reason: unknown) => void
  unsubscribe?: () => void
}
type Demand = {
  start: number
  end: number
  resolve: (bytes?: Bytes) => void
  reject: (reason: unknown) => void
}
// Undefined until the first lookup. Null means storage was unavailable at
// that point, so this transfer may still play but must not write later.
type Transfer = AssetStreamRequest & { writeRevision?: number | null }
type Part = {
  request: Transfer
  queuedRevision?: Promise<number | null>
  key: string
  start: number
  end: number
  controller: AbortController
  budget: number
  demands: Set<Demand>
}

// Each pending read reserves at most one part. Only overlapping requests for
// the same signed-in partition and exact file version can share a reservation.
export function createAssetPump(repo: AssetRepository) {
  const consumers = new Set<Consumer>()
  const parts = new Map<string, Set<Part>>()
  const waiting = new Set<Part>()
  const running = new Set<Part>()

  function retire(part: Part) {
    waiting.delete(part)
    // An aborted transport may settle much later. Release its slot once and
    // let a scope-wide cancellation finish removing queued requests first.
    if (running.delete(part) && waiting.size) queueMicrotask(drain)
    const group = parts.get(part.key)
    if (group?.delete(part) && !group.size) parts.delete(part.key)
  }

  async function current(part: Part) {
    const { lease, cacheOnly } = part.request
    const { signal } = part.controller
    let live: AssetLease | null
    try {
      live = await repo.current(lease.scope)
    } catch (error) {
      signal.throwIfAborted()
      if (cacheOnly) throw error
      return false // Storage unavailable. Only a verified network read is usable.
    }
    signal.throwIfAborted()
    if (!live || !sameLease(live, lease)) throw cancelled()
    return true
  }

  // A cache boundary can shorten a reservation. Wake readers beyond it so
  // they can request their actual interval without waiting for the gap.
  function shorten(part: Part, end: number) {
    if (!Number.isSafeInteger(end) || end <= part.start || end > part.end)
      throw new RangeError('Invalid cached asset interval')
    part.end = end
    for (const demand of part.demands) {
      if (demand.start < end) continue
      part.demands.delete(demand)
      demand.resolve()
    }
  }

  async function load(part: Part): Promise<Bytes> {
    const {
      start,
      request,
      controller: { signal },
    } = part
    const { lease, file, fetchPart, cacheOnly } = request
    if (part.queuedRevision) {
      request.writeRevision = await part.queuedRevision
      signal.throwIfAborted()
    }
    let piece: Piece | undefined
    try {
      piece = await repo.read(lease, file, start, part.end, part.budget > 0)
    } catch (error) {
      if (cacheOnly) throw error
    }
    signal.throwIfAborted()
    // Keep the first fence across all subsequent pulls, including cache hits.
    if (request.writeRevision === undefined) request.writeRevision = piece ? (piece.writeRevision ?? 0) : null
    if (piece) shorten(part, piece.hit ? start + piece.bytes.length : piece.end)
    // Give the decoder a smaller first verified block. Keep seeks, cached
    // bytes and explicit page preloads on the regular read path.
    if (!piece?.hit && request.media && file.kind === 'video' && request.start === 0 && request.end > PART_SIZE) {
      if (start === 0 && part.end === PART_SIZE) shorten(part, VIDEO_START)
      else if (start === VIDEO_START && part.end > PART_SIZE) shorten(part, PART_SIZE)
    }
    if (!part.demands.size) throw cancelled()
    const available = await current(part)
    if (piece?.hit && available) return piece.bytes
    if (cacheOnly) throw new DOMException('Asset bytes are not cached', 'NotFoundError')

    const bytes = await fetchPart(start, part.end, signal)
    signal.throwIfAborted()
    if (!(bytes instanceof Uint8Array) || bytes.length !== part.end - start)
      throw new RangeError('Unexpected asset response length')
    if (available && piece && request.writeRevision !== null && part.budget > 0 && (await current(part))) {
      try {
        await repo.put(lease, file, start, bytes, part.budget, request.writeRevision)
      } catch {
        // The verified bytes remain usable if storage fills up or goes away.
      }
      signal.throwIfAborted()
    }
    // A refused write may mean either quota exhaustion or a retired lease.
    await current(part)
    return bytes
  }

  async function run(part: Part) {
    try {
      const bytes = await load(part)
      for (const { start, end, resolve } of part.demands) {
        // Readers may transfer or detach their ArrayBuffer independently.
        resolve(new Uint8Array(bytes.subarray(start - part.start, Math.min(end, part.end) - part.start)))
      }
    } catch (error) {
      for (const demand of part.demands) demand.reject(error)
    } finally {
      part.demands.clear()
      retire(part)
    }
  }

  function drain() {
    for (const part of waiting) {
      if (running.size >= CONCURRENCY) break
      waiting.delete(part)
      running.add(part)
      void run(part)
    }
  }

  function read(consumer: Consumer, request: Transfer, key: string, start: number) {
    let end = Math.min(request.end, start + PART_SIZE)
    const group = parts.get(key) ?? new Set<Part>()
    let match: Part | undefined
    for (const part of group) {
      if (part.start <= start && start < part.end) {
        match = part
        break
      }
      if (part.start > start) end = Math.min(end, part.start)
    }
    const part: Part = match ?? {
      request,
      key,
      start,
      end,
      budget: request.budget,
      controller: new AbortController(),
      demands: new Set(),
    }
    if (!match) {
      // Do not reserve any payload while all byte slots are occupied.
      if (
        running.size >= CONCURRENCY &&
        request.writeRevision === undefined &&
        !request.cacheOnly &&
        request.budget > 0
      )
        part.queuedRevision = repo.writeRevision?.(request.lease).catch(() => null)
      group.add(part)
      parts.set(key, group)
      waiting.add(part)
    } else {
      // Budget changes do not affect byte identity. Respect the lower limit.
      part.budget = Math.min(part.budget, request.budget)
    }
    return new Promise<Bytes | undefined>((resolve, reject) => {
      const demand: Demand = {
        start,
        end,
        reject,
        resolve(bytes) {
          // A follower may reuse another stream's entire first reservation.
          if (request.writeRevision === undefined) request.writeRevision = part.request.writeRevision
          resolve(bytes)
        },
      }
      part.demands.add(demand)
      consumer.unsubscribe = () => {
        if (!part.demands.delete(demand)) return
        resolve(undefined)
        if (!part.demands.size) {
          retire(part)
          part.controller.abort()
        }
      }
      drain()
    })
  }

  function stream(input: AssetStreamRequest): ReadableStream<Bytes> {
    const request = { ...input, lease: { ...input.lease }, file: { ...input.file } }
    const { lease, file, signal, start, end } = request
    if (![start, end, file.size].every(Number.isSafeInteger) || start < 0 || end < start || end > file.size)
      throw new RangeError('Invalid asset byte range')
    const key = JSON.stringify([
      lease.scope,
      lease.access,
      lease.generation,
      file.id,
      file.etag,
      file.size,
      file.kind,
      !!request.cacheOnly,
    ])
    let offset = start
    let controller: ReadableStreamDefaultController<Bytes>
    const consumer: Consumer = {
      lease,
      clientId: request.clientId,
      media: request.media,
      id: file.id,
      abort(reason) {
        if (finish()) controller.error(reason)
      },
    }
    const abort = () => consumer.abort(signal.reason ?? cancelled())
    function finish() {
      if (!consumers.delete(consumer)) return false
      signal.removeEventListener('abort', abort)
      consumer.unsubscribe?.()
      consumer.unsubscribe = undefined
      return true
    }
    return new ReadableStream<Bytes>(
      {
        start(target) {
          controller = target
          consumers.add(consumer)
          if (signal.aborted) abort()
          else if (start === end) {
            finish()
            controller.close()
          } else signal.addEventListener('abort', abort, { once: true })
        },
        async pull() {
          try {
            while (consumers.has(consumer)) {
              const bytes = await read(consumer, request, key, offset)
              consumer.unsubscribe = undefined
              if (!bytes || !consumers.has(consumer)) continue
              offset += bytes.length
              controller.enqueue(bytes)
              if (offset === end && finish()) controller.close()
              return
            }
          } catch (error) {
            consumer.abort(error)
          }
        },
        cancel() {
          finish()
        },
      },
      { highWaterMark: 0 },
    )
  }

  function cancel(
    scope?: string,
    id?: string,
    owner?: { lease?: AssetLease; clientId?: string; mediaOnly?: boolean },
  ) {
    for (const consumer of consumers) {
      if ((scope !== undefined && scope !== consumer.lease.scope) || (id !== undefined && id !== consumer.id))
        continue
      if (owner?.lease && !sameLease(owner.lease, consumer.lease)) continue
      if (owner?.mediaOnly && !consumer.media) continue
      if (owner?.clientId !== undefined && owner.clientId !== consumer.clientId) continue
      consumer.abort(cancelled())
    }
  }
  return { stream, cancel }
}
