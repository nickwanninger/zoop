import { useMemo, useState } from 'react'
import { computeStrip, type StripEntry } from '@/state/strip'
import { useApp, type ViewKey } from '@/state/store'

type Snapshot = { view: ViewKey; keys: string[] }

/**
 * The columns to display for a view.
 *
 * While `frozen` is true (the user has focus or the pointer in the strip),
 * the recency order of unpinned columns stays as it was when the strip froze,
 * so that columns do not move under the user. Pinned columns follow user
 * actions at once. Columns that are new while frozen go in after the pinned
 * columns. Entry data (unread counts, titles) stays live.
 */
export function useStrip(
  accountId: string,
  view: ViewKey,
  frozen: boolean,
  keep?: ReadonlySet<string>,
): StripEntry[] {
  const session = useApp((s) => s.sessions[accountId])
  const prefs = useApp((s) => s.columnPrefs[accountId])
  const computed = useMemo(() => computeStrip(session, view, prefs, keep), [session, view, prefs, keep])

  // Take the snapshot during render, when the frozen state changes.
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  if (frozen && snapshot?.view !== view) setSnapshot({ view, keys: computed.map((e) => e.key) })
  if (!frozen && snapshot) setSnapshot(null)

  return useMemo(() => {
    if (!frozen || snapshot?.view !== view) return computed
    const pinned = computed.filter((e) => e.pinned)
    const unpinned = new Map(computed.filter((e) => !e.pinned).map((e) => [e.key, e]))
    const kept = snapshot.keys.filter((k) => unpinned.has(k)).map((k) => unpinned.get(k)!)
    const known = new Set(snapshot.keys)
    const added = [...unpinned.values()].filter((e) => !known.has(e.key))
    return [...pinned, ...added, ...kept]
  }, [computed, frozen, snapshot, view])
}
