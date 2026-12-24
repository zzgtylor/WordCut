export type StorageState = { persisted: boolean; usage?: number; free?: number }

/** Some browsers clear site data when the disk is tight, or after weeks without
 * a visit. These are estimates for the user, never a precondition for saving. */
export async function storageState(): Promise<StorageState> {
  const storage = globalThis.navigator?.storage
  const [persisted, estimate] = await Promise.all([
    Promise.resolve(storage?.persisted?.()).catch(() => false),
    Promise.resolve(storage?.estimate?.()).catch(() => undefined),
  ])
  const state: StorageState = { persisted: persisted === true }
  if (estimate?.usage !== undefined && estimate.quota !== undefined) {
    state.usage = estimate.usage
    state.free = Math.max(0, estimate.quota - estimate.usage)
  }
  return state
}

/** Ask the browser not to evict drafts by itself. It can decline or prompt. */
export async function keepStorage(): Promise<boolean> {
  try {
    const storage = globalThis.navigator?.storage
    if (!storage?.persist) return false
    return (await storage.persisted()) || (await storage.persist())
  } catch {
    return false
  }
}

let asking: Promise<boolean> | undefined
/** Autosave calls this after every edit. Never repeat a request the user declined. */
export const keepStorageOnce = () => (asking ??= keepStorage())
