import { narrowKey } from './narrow'
import { viewEntries } from './strip'
import { presenceOf, viewStreamId, type PresenceState, type Session, type ViewKey, type ViewPrefs } from './store'

export type PeopleGroup = { id: 'conversation' | 'channel' | 'others'; title: string; userIds: number[] }

const PRESENCE_RANK: Record<PresenceState, number> = { active: 0, idle: 1, offline: 2 }

/** The people of a conversation: DM participants, or the senders of its loaded messages. */
function conversationPeople(session: Session, view: ViewKey, prefs: ViewPrefs | undefined, columnKey: string | null): number[] {
  if (!columnKey) return []
  const entry = viewEntries(session, view, prefs).find((e) => e.key === columnKey)
  if (!entry) return []
  const n = entry.narrow
  if (n.kind === 'dm') return [...n.userIds, session.userId]
  if (n.kind !== 'stream') return []
  const ids = session.narrows[narrowKey(n)]?.ids ?? []
  return [...new Set(ids.map((id) => session.messages[id]?.sender_id).filter((id): id is number => id !== undefined))]
}

/**
 * The people list, grouped as the Zulip web app does: the focused
 * conversation, then the rest of the channel's subscribers, then everyone
 * else. Each group lists active, then idle, then offline people, by name.
 * Bots show only where they took part in the conversation.
 */
export function peopleGroups(
  session: Session,
  view: ViewKey,
  prefs: ViewPrefs | undefined,
  focusedColumn: string | null,
): PeopleGroup[] {
  const order = nameOrder(session.users)
  const rank = new Map<number, number>()
  const rankOf = (id: number) => {
    let r = rank.get(id)
    if (r === undefined) rank.set(id, (r = PRESENCE_RANK[presenceOf(session, id)]))
    return r
  }
  // Groups keep the name order inside each presence state: a linear pass, not a sort.
  const sort = (ids: Iterable<number>) => {
    const wanted = new Set(ids)
    const buckets: number[][] = [[], [], []]
    for (const id of order) if (wanted.has(id)) buckets[rankOf(id)].push(id)
    return buckets.flat()
  }

  const seen = new Set<number>()
  const groups: PeopleGroup[] = []

  const conversation = conversationPeople(session, view, prefs, focusedColumn)
  if (conversation.length) {
    const ids = sort(conversation)
    ids.forEach((id) => seen.add(id))
    groups.push({ id: 'conversation', title: 'This conversation', userIds: ids })
  }

  const streamId = viewStreamId(view)
  const subscribers = streamId === null ? undefined : session.subscribers[streamId]
  if (subscribers) {
    const ids = sort(subscribers.filter((id) => !seen.has(id) && !session.users[id]?.is_bot))
    ids.forEach((id) => seen.add(id))
    if (ids.length) groups.push({ id: 'channel', title: 'This channel', userIds: ids })
  }

  const buckets: number[][] = [[], [], []]
  for (const id of order) if (!session.users[id].is_bot && !seen.has(id)) buckets[rankOf(id)].push(id)
  const others = buckets.flat()
  if (others.length) groups.push({ id: 'others', title: groups.length ? 'Others' : 'People', userIds: others })
  return groups
}

const collator = new Intl.Collator()
const nameOrders = new WeakMap<Session['users'], number[]>()

/** Ids of active users, by name. Cached until the user list changes. */
function nameOrder(users: Session['users']): number[] {
  let order = nameOrders.get(users)
  if (!order) {
    order = Object.values(users)
      .filter((u) => u.is_active !== false)
      .sort((a, b) => collator.compare(a.full_name, b.full_name))
      .map((u) => u.user_id)
    nameOrders.set(users, order)
  }
  return order
}
