// Some private or restricted contexts throw just reading this property.
// Resolve it on demand so an unavailable store never blocks the online app.
export function localDatabase(): IDBFactory | undefined {
  try {
    return globalThis.indexedDB
  } catch {
    return undefined
  }
}
