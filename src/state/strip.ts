import {
  convKeyOfMessage,
  dmConvKey,
  dmKey,
  parseConvKey,
  topicConvKey,
  topicKey,
  type FeedId,
  type NarrowSpec,
} from './narrow'
import {
  dmTitle,
  emptyPrefs,
  isCrossView,
  isFeedView,
  topicName,
  topicPolicy,
  viewStreamId,
  type ColumnPrefs,
  type Session,
  type ViewKey,
  type ViewPrefs,
} from './store'

/** Number of recent columns that show without user action. */
export const RECENT_COLUMN_COUNT = 12

/** Key of the feed column in feed views. */
export const FEED_KEY = 'feed'

export type StripEntry = {
  /** Topic key, DM key, conversation key or FEED_KEY. Unique within the view. */
  key: string
  title: string
  /** The channel of a topic column in a view that spans channels. */
  streamId?: number
  /** Newest message id; orders recent columns. */
  maxId: number
  unread: number
  pinned: boolean
  collapsed: boolean
  narrow: NarrowSpec
}

const FEED_TITLES: Record<string, string> = { mentions: 'Mentions', starred: 'Starred messages' }
const NO_PREFS = emptyPrefs()

const isMuted = (session: Session | undefined, streamId: number, key: string) =>
  !!session?.subscriptions[streamId]?.is_muted || topicPolicy(session, streamId, key) === 1

/** A conversation column in a view that spans channels. */
function conversationEntry(session: Session | undefined, key: string, prefs: ColumnPrefs, maxId = 0): StripEntry | null {
  const parts = parseConvKey(key)
  if (!parts) return null
  const base = { key, maxId, pinned: prefs.pinned.includes(key), collapsed: prefs.collapsed.includes(key) }
  if ('userIds' in parts) {
    const dk = dmKey(parts.userIds)
    return {
      ...base,
      title: dmTitle(session, parts.userIds),
      maxId: Math.max(maxId, session?.dms[dk]?.maxId ?? 0),
      unread: session?.unreadDm[dk]?.length ?? 0,
      narrow: { kind: 'dm', userIds: parts.userIds },
    }
  }
  const name = topicName(session, parts.streamId, parts.topicKey)
  return {
    ...base,
    title: name,
    streamId: parts.streamId,
    unread: isMuted(session, parts.streamId, parts.topicKey) ? 0 : (session?.unread[parts.streamId]?.[parts.topicKey]?.length ?? 0),
    narrow: { kind: 'stream', streamId: parts.streamId, topic: name },
  }
}

/** Conversations with unread messages, newest first. Muted ones do not count. */
function inboxEntries(session: Session | undefined, prefs: ColumnPrefs): StripEntry[] {
  const out: StripEntry[] = []
  for (const [sid, byTopic] of Object.entries(session?.unread ?? {})) {
    const streamId = Number(sid)
    for (const [key, ids] of Object.entries(byTopic)) {
      if (ids.length === 0 || isMuted(session, streamId, key)) continue
      const e = conversationEntry(session, topicConvKey(streamId, key), prefs, Math.max(...ids))
      if (e) out.push(e)
    }
  }
  for (const [key, ids] of Object.entries(session?.unreadDm ?? {})) {
    if (ids.length === 0) continue
    const e = conversationEntry(session, dmConvKey(key === '' ? [] : key.split(',').map(Number)), prefs, Math.max(...ids))
    if (e) out.push(e)
  }
  return out.sort((a, b) => b.maxId - a.maxId)
}

/** Conversations by their newest loaded message, newest first. */
function recentEntries(session: Session | undefined, prefs: ColumnPrefs): StripEntry[] {
  const newest = new Map<string, number>()
  const selfId = session?.userId ?? 0
  for (const m of Object.values(session?.messages ?? {})) {
    if (m.type === 'stream' && m.stream_id !== undefined && isMuted(session, m.stream_id, topicKey(m.subject))) continue
    const key = convKeyOfMessage(m, selfId)
    newest.set(key, Math.max(newest.get(key) ?? 0, m.id))
  }
  for (const c of Object.values(session?.dms ?? {})) {
    const key = dmConvKey(c.userIds)
    newest.set(key, Math.max(newest.get(key) ?? 0, c.maxId))
  }
  return [...newest.entries()]
    .map(([key, maxId]) => conversationEntry(session, key, prefs, maxId))
    .filter((e): e is StripEntry => e !== null)
    .sort((a, b) => b.maxId - a.maxId)
}

/** The key of a pinned topic in its source view, or null if the view cannot pin it. */
export function topicPinKey(view: ViewKey, streamId: number, key: string): string | null {
  const channel = viewStreamId(view)
  if (channel !== null) return channel === streamId ? key : null
  return view !== 'pinned-topics' && isCrossView(view) ? topicConvKey(streamId, key) : null
}

/** Topics with a pin in any source view, in the saved order. */
function pinnedTopicEntries(session: Session | undefined, byView: ViewPrefs, prefs: ColumnPrefs): StripEntry[] {
  if (!session) return []
  const keys = new Set<string>()
  for (const [view, source] of Object.entries(byView)) {
    const sourceView = view as ViewKey
    if (sourceView === 'pinned-topics') continue
    const channel = viewStreamId(sourceView)
    if (channel === null && !isCrossView(sourceView)) continue
    for (const key of source?.pinned ?? []) {
      const topic = channel === null ? parseConvKey(key) : { streamId: channel, topicKey: key }
      if (!topic || !('streamId' in topic)) continue
      if (session.subscriptions[topic.streamId] || session.otherStreams[topic.streamId]) {
        keys.add(topicConvKey(topic.streamId, topic.topicKey))
      }
    }
  }

  const ordered = [...prefs.pinned.filter((key) => keys.delete(key)), ...keys]
  return ordered.flatMap((key) => {
    const entry = conversationEntry(session, key, prefs)
    return entry ? [{ ...entry, pinned: true }] : []
  })
}

/** Every column candidate of a view. */
export function viewEntries(session: Session | undefined, view: ViewKey, byView: ViewPrefs = {}): StripEntry[] {
  const prefs = byView[view] ?? NO_PREFS
  if (view === 'pinned-topics') return pinnedTopicEntries(session, byView, prefs)

  const pinned = new Set(prefs.pinned)
  const collapsed = new Set(prefs.collapsed)
  const streamId = viewStreamId(view)

  if (streamId !== null) {
    const unread = session?.unread[streamId] ?? {}
    return (session?.topics[streamId]?.list ?? []).map((t) => {
      const key = topicKey(t.name)
      return {
        key,
        title: t.name,
        maxId: t.maxId,
        // Muted topics do not count as unread, as in Zulip.
        unread: topicPolicy(session, streamId, key) === 1 ? 0 : (unread[key]?.length ?? 0),
        pinned: pinned.has(key),
        collapsed: collapsed.has(key),
        narrow: { kind: 'stream', streamId, topic: t.name },
      }
    })
  }

  if (view === 'dm') {
    return Object.values(session?.dms ?? {})
      .map((c) => {
        const key = dmKey(c.userIds)
        return {
          key,
          title: dmTitle(session, c.userIds),
          maxId: c.maxId,
          unread: session?.unreadDm[key]?.length ?? 0,
          pinned: pinned.has(key),
          collapsed: collapsed.has(key),
          narrow: { kind: 'dm' as const, userIds: c.userIds },
        }
      })
      .sort((a, b) => b.maxId - a.maxId)
  }

  if (view === 'inbox') return inboxEntries(session, prefs)
  if (view === 'recent') return recentEntries(session, prefs)

  // Feed views: the feed, then the conversations opened from it.
  const feed = view as FeedId
  const feedEntry: StripEntry = {
    key: FEED_KEY,
    title: FEED_TITLES[feed] ?? `Search: ${feed.slice('search:'.length)}`,
    maxId: Number.MAX_SAFE_INTEGER,
    unread: 0,
    pinned: false,
    collapsed: false,
    narrow: { kind: 'feed', feed },
  }
  const opened = [...prefs.pinned, ...prefs.pulled]
    .map((key) => conversationEntry(session, key, prefs))
    .filter((e): e is StripEntry => e !== null)
  return [feedEntry, ...opened]
}

/**
 * The columns of one view, left to right: pinned columns in the user's
 * order, then recent columns newest first. "Recent" means the newest
 * RECENT_COLUMN_COUNT, plus columns that the user opened explicitly, plus
 * `keep`: columns to hold while the view is open. Older conversations, read
 * or unread, are in the sidebar's full topic list. Feed views show the feed,
 * then pinned and opened conversations.
 */
export function computeStrip(
  session: Session | undefined,
  view: ViewKey,
  byView: ViewPrefs | undefined,
  keep: ReadonlySet<string> = new Set(),
): StripEntry[] {
  const entries = viewEntries(session, view, byView)
  const prefs = byView?.[view] ?? NO_PREFS
  if (view === 'pinned-topics') {
    const hidden = new Set(prefs.hidden)
    return entries.filter((entry) => !hidden.has(entry.key))
  }
  if (isFeedView(view)) {
    const [feed, ...rest] = entries
    const hidden = new Set(prefs.hidden)
    const visible = rest.filter((e) => !hidden.has(e.key))
    return [feed, ...visible.filter((e) => e.pinned), ...visible.filter((e) => !e.pinned)]
  }

  const byKey = new Map(entries.map((e) => [e.key, e]))
  const hidden = new Set(prefs.hidden)
  const pulled = new Set(prefs.pulled)
  const out: StripEntry[] = []
  for (const key of prefs.pinned) {
    const e = byKey.get(key) ?? conversationEntry(session, key, prefs)
    if (e) out.push(e)
  }

  const streamId = viewStreamId(view)
  const muted = (key: string) => streamId !== null && topicPolicy(session, streamId, key) === 1
  let recent = 0
  const shown = new Set(out.map((e) => e.key))
  for (const e of entries) {
    if (e.pinned || hidden.has(e.key)) continue
    // Muted topics show only when the user opened them.
    if (muted(e.key)) {
      if (pulled.has(e.key)) out.push(e)
      continue
    }
    const isRecent = recent < RECENT_COLUMN_COUNT
    if (isRecent) recent++
    if (isRecent || pulled.has(e.key) || keep.has(e.key)) {
      out.push(e)
      shown.add(e.key)
    }
  }

  // Opened or held conversations that no longer qualify, for example read
  // inbox conversations, stay at the end.
  for (const key of [...pulled, ...keep]) {
    if (shown.has(key) || hidden.has(key) || prefs.pinned.includes(key)) continue
    const e = byKey.get(key) ?? conversationEntry(session, key, prefs)
    if (e) {
      out.push(e)
      shown.add(key)
    }
  }
  return out
}
