import { topicPolicy, viewStreamId, type Session } from './store'
import { viewOrder } from './subscriptions'

type TopicPlace = { streamId: number; key: string }

/**
 * Unread topics in reading order, as Zulip's N key goes through them:
 * channels in sidebar order, newest topic first within a channel. Muted
 * topics are skipped, and so are muted channels except for their followed
 * topics. `followedOnly` keeps only followed topics.
 */
function unreadTopics(session: Session, followedOnly: boolean): TopicPlace[] {
  const places: TopicPlace[] = []
  for (const view of viewOrder(session)) {
    const streamId = viewStreamId(view)
    if (streamId === null) continue
    const channelMuted = session.subscriptions[streamId]?.is_muted ?? false
    const topics = Object.entries(session.unread[streamId] ?? {})
      .filter(([key, ids]) => {
        if (ids.length === 0) return false
        const policy = topicPolicy(session, streamId, key)
        if (followedOnly) return policy === 3
        return policy !== 1 && (!channelMuted || policy === 3)
      })
      .sort(([, a], [, b]) => Math.max(...b) - Math.max(...a))
    for (const [key] of topics) places.push({ streamId, key })
  }
  return places
}

/**
 * The unread topic after the current one. Without a current topic, or when
 * it has nothing unread, the first unread topic from the current channel on.
 * Wraps around to the start.
 */
export function nextUnreadTopic(
  session: Session,
  current: { streamId: number | null; key: string | null },
  followedOnly: boolean,
): TopicPlace | null {
  const places = unreadTopics(session, followedOnly)
  if (places.length === 0) return null
  const at = places.findIndex((p) => p.streamId === current.streamId && p.key === current.key)
  if (at >= 0) return places.length > 1 ? places[(at + 1) % places.length] : null

  const channels = viewOrder(session).map(viewStreamId)
  const from = current.streamId === null ? -1 : channels.indexOf(current.streamId)
  return places.find((p) => channels.indexOf(p.streamId) >= from) ?? places[0]
}

/** The DM conversation with unread messages after the current one, newest first. Wraps around. */
export function nextUnreadDm(session: Session, currentKey: string | null): string | null {
  const keys = Object.entries(session.unreadDm)
    .filter(([, ids]) => ids.length > 0)
    .sort(([, a], [, b]) => Math.max(...b) - Math.max(...a))
    .map(([key]) => key)
  if (keys.length === 0) return null
  const at = currentKey ? keys.indexOf(currentKey) : -1
  const next = keys[(at + 1) % keys.length]
  return next === currentKey ? null : next
}
