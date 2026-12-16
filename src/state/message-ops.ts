import type { Message, VisibilityPolicy } from '@/zulip/types'
import { clientFor } from './actions'
import type { EmojiEntry } from './emoji'
import { optimistic, readFlagEvent } from './optimistic'
import { canDeleteMessage } from './permissions'
import { dmParticipants, narrowKey, topicConvKey, topicKey, type NarrowSpec } from './narrow'
import { emptyPrefs, isCrossView, setApp, streamView, useApp, type Quote, type ViewKey } from './store'

/** Zulip marks resolved topics with this prefix. */
export const RESOLVED_PREFIX = '✔ '

function client(accountId: string) {
  const c = clientFor(accountId)
  if (!c) throw new Error('Not connected')
  return c
}

const selfId = (accountId: string) => useApp.getState().sessions[accountId]?.userId ?? 0

export function hasReacted(m: Message, accountId: string, emoji: Pick<EmojiEntry, 'code' | 'type'>): boolean {
  const me = selfId(accountId)
  return m.reactions.some((r) => r.user_id === me && r.emoji_code === emoji.code && r.reaction_type === emoji.type)
}

/** Adds the reaction, or removes it when the user already reacted with it. */
export async function toggleReaction(
  accountId: string,
  m: Message,
  emoji: Pick<EmojiEntry, 'name' | 'code' | 'type'>,
): Promise<void> {
  const c = client(accountId)
  const reacted = hasReacted(m, accountId, emoji)
  const event = (op: 'add' | 'remove') => ({
    type: 'reaction',
    op,
    message_id: m.id,
    user_id: selfId(accountId),
    emoji_name: emoji.name,
    emoji_code: emoji.code,
    reaction_type: emoji.type,
  })
  await optimistic(accountId, event(reacted ? 'remove' : 'add'), event(reacted ? 'add' : 'remove'), () =>
    reacted ? c.removeReaction(m.id, emoji) : c.addReaction(m.id, emoji),
  )
}

export function isOwn(m: Message, accountId: string): boolean {
  return m.sender_id === selfId(accountId)
}

/** True when the organization's rules allow editing this own message now. */
export function canEdit(m: Message, accountId: string): boolean {
  const realm = useApp.getState().sessions[accountId]?.realm
  if (!realm?.allowEditing || !isOwn(m, accountId)) return false
  const limit = realm.editLimitSeconds
  return limit === null || Date.now() / 1000 - m.timestamp < limit
}

/** True when the user can delete this message (see canDeleteMessage). The server makes the final decision. */
export function canDelete(m: Message, accountId: string): boolean {
  const s = useApp.getState().sessions[accountId]
  return !!s && !m.local_echo && canDeleteMessage(s, m)
}

export const getRawContent = (accountId: string, id: number) => client(accountId).getRawContent(id)
export const editContent = (accountId: string, id: number, content: string) => client(accountId).editContent(id, content)
export const deleteMessage = (accountId: string, id: number) => client(accountId).deleteMessage(id)

/** Deletes messages, one request each. On a failure it throws with the count of deleted messages. */
export async function deleteMessages(accountId: string, ids: number[]): Promise<void> {
  const c = client(accountId)
  for (const [i, id] of ids.entries()) {
    try {
      await c.deleteMessage(id)
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(i ? `Deleted ${i} of ${ids.length} messages. ${reason}` : reason)
    }
  }
}

export function toggleStar(accountId: string, m: Message): Promise<void> {
  const op = m.flags.includes('starred') ? 'remove' : 'add'
  const event = (o: 'add' | 'remove') => ({ type: 'update_message_flags', op: o, flag: 'starred', messages: [m.id] })
  return optimistic(accountId, event(op), event(op === 'add' ? 'remove' : 'add'), () =>
    client(accountId).setFlag([m.id], 'starred', op),
  )
}

/** Marks messages as read, at once locally. */
export function markRead(accountId: string, ids: number[]): Promise<void> {
  return optimistic(accountId, readFlagEvent(accountId, ids, 'add'), readFlagEvent(accountId, ids, 'remove'), () =>
    client(accountId).markRead(ids),
  )
}

/** Marks this message and the later loaded messages of the narrow as unread. */
export async function markUnreadFrom(accountId: string, spec: NarrowSpec, m: Message): Promise<void> {
  const narrow = useApp.getState().sessions[accountId]?.narrows[narrowKey(spec)]
  const ids = (narrow?.ids ?? [m.id]).filter((id) => id >= m.id)
  await optimistic(accountId, readFlagEvent(accountId, ids, 'remove'), readFlagEvent(accountId, ids, 'add'), () =>
    client(accountId).setFlag(ids, 'read', 'remove'),
  )
}

let nextLocalSubmessage = -1

/**
 * Sends an event to the poll or to-do list of a message. It shows at once;
 * the server's copy replaces it, and a failed request takes it away.
 */
export async function sendWidgetEvent(accountId: string, m: Message, data: object): Promise<void> {
  const id = nextLocalSubmessage--
  const content = JSON.stringify(data)
  await optimistic(
    accountId,
    { type: 'submessage', message_id: m.id, submessage_id: id, sender_id: selfId(accountId), msg_type: 'widget', content },
    { type: 'submessage_local_remove', message_id: m.id, submessage_id: id },
    () => client(accountId).sendWidgetEvent(m.id, data),
  )
}

/**
 * A quote of a message, or of `part` of its text. Its markdown is in Zulip's
 * quote-and-reply format.
 */
export async function quoteOf(accountId: string, m: Message, part?: string): Promise<Quote> {
  const raw = part ?? (await getRawContent(accountId, m.id))
  const link = messageLink(accountId, m)
  // A fence longer than any backtick run inside the message.
  const longest = Math.max(2, ...[...raw.matchAll(/`+/g)].map((x) => x[0].length))
  const fence = '`'.repeat(longest + 1)
  return {
    messageId: m.id,
    sender: m.sender_full_name,
    excerpt: raw,
    markdown: `@_**${m.sender_full_name}|${m.sender_id}** [said](${link}):\n${fence}quote\n${raw}\n${fence}`,
  }
}

// --- Links -----------------------------------------------------------------------

/** Encodes a Zulip narrow URL component: like encodeURIComponent, with `.` for `%`. */
function encodeHashComponent(s: string): string {
  const replacements: Record<string, string> = { '%': '.', '(': '.28', ')': '.29', '.': '.2E' }
  return encodeURIComponent(s).replace(/[%().]/g, (c) => replacements[c])
}

/** A permanent link to a message, as the web app makes it. */
export function messageLink(accountId: string, m: Message): string {
  const state = useApp.getState()
  const realmUrl = state.accounts.find((a) => a.id === accountId)?.realmUrl ?? ''
  if (m.type === 'stream' && m.stream_id !== undefined) {
    const name = state.sessions[accountId]?.subscriptions[m.stream_id]?.name ?? ''
    const channel = encodeHashComponent(`${m.stream_id}-${name.replace(/ /g, '-')}`)
    return `${realmUrl}/#narrow/channel/${channel}/topic/${encodeHashComponent(m.subject)}/near/${m.id}`
  }
  const others = dmParticipants(m, selfId(accountId))
  const ids = (others.length ? others : [selfId(accountId)]).join(',')
  return `${realmUrl}/#narrow/dm/${ids}-${others.length > 1 ? 'group' : 'dm'}/near/${m.id}`
}

// --- Topics ----------------------------------------------------------------------

/** The newest message id of a topic, needed to address the topic in the API. */
function topicAnchor(accountId: string, streamId: number, topic: string): number {
  const session = useApp.getState().sessions[accountId]
  const listed = session?.topics[streamId]?.list.find((x) => topicKey(x.name) === topicKey(topic))
  const loaded = session?.narrows[narrowKey({ kind: 'stream', streamId, topic })]?.ids.at(-1)
  const anchor = Math.max(listed?.maxId ?? 0, loaded ?? 0)
  if (!anchor) throw new Error('Topic is not loaded')
  return anchor
}

/** Updates column keys after a topic changes its name or channel. */
function renamePrefs(accountId: string, streamId: number, from: string, targetId: number, to: string) {
  setApp((s) => {
    const channel = streamView(streamId)
    const byView = s.columnPrefs[accountId]
    const moved = targetId !== streamId
    const convFrom = topicConvKey(streamId, from)
    const convTo = topicConvKey(targetId, to)

    if (moved && byView?.[channel]?.pinned.includes(from)) {
      const target = (byView[streamView(targetId)] ??= emptyPrefs())
      if (!target.pinned.includes(to)) target.pinned.push(to)
      target.hidden = target.hidden.filter((key) => key !== to)
      target.pulled = target.pulled.filter((key) => key !== to)
    }

    for (const [view, prefs] of Object.entries(byView ?? {})) {
      if (!prefs || (view !== channel && !isCrossView(view as ViewKey))) continue
      const oldKey = view === channel ? from : convFrom
      const newKey = view === channel ? (moved ? null : to) : convTo
      if (oldKey === newKey) continue
      for (const list of [prefs.pinned, prefs.hidden, prefs.pulled, prefs.collapsed]) {
        const i = list.indexOf(oldKey)
        if (i < 0) continue
        if (newKey === null || list.includes(newKey)) list.splice(i, 1)
        else list[i] = newKey
      }
    }

    const activeView = s.activeView[accountId]
    const focused = s.focusedColumn[accountId]
    if (activeView === channel && focused === from) s.focusedColumn[accountId] = moved ? null : to
    if (activeView && isCrossView(activeView) && focused === convFrom) s.focusedColumn[accountId] = convTo
  })
}

export async function renameTopic(accountId: string, streamId: number, topic: string, newTopic: string): Promise<void> {
  await client(accountId).moveMessages(topicAnchor(accountId, streamId, topic), { topic: newTopic }, 'change_all')
  renamePrefs(accountId, streamId, topicKey(topic), streamId, topicKey(newTopic))
}

export async function moveTopic(
  accountId: string,
  streamId: number,
  topic: string,
  to: { streamId: number; topic: string },
): Promise<void> {
  const target = { streamId: to.streamId === streamId ? undefined : to.streamId, topic: to.topic }
  await client(accountId).moveMessages(topicAnchor(accountId, streamId, topic), target, 'change_all')
  renamePrefs(accountId, streamId, topicKey(topic), to.streamId, topicKey(to.topic))
}

/**
 * Moves single messages, one request each: the API moves one message, the
 * messages after it, or the whole topic. The requests post no automated
 * notices, as each notice names one message. Returns how many moved; on a
 * failure it throws with that count in the message.
 */
export async function moveMessages(
  accountId: string,
  messages: Message[],
  to: { streamId: number; topic: string },
): Promise<number> {
  const c = client(accountId)
  let moved = 0
  for (const m of messages) {
    const target = { streamId: to.streamId === m.stream_id ? undefined : to.streamId, topic: to.topic }
    try {
      await c.moveMessages(m.id, target, 'change_one', { oldThread: false, newThread: false })
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(moved ? `Moved ${moved} of ${messages.length} messages. ${reason}` : reason)
    }
    moved++
  }
  return moved
}

export const isResolved = (topic: string) => topic.startsWith(RESOLVED_PREFIX)

export function toggleResolved(accountId: string, streamId: number, topic: string): Promise<void> {
  const next = isResolved(topic) ? topic.slice(RESOLVED_PREFIX.length) : RESOLVED_PREFIX + topic
  return renameTopic(accountId, streamId, topic, next)
}

export function setTopicVisibility(accountId: string, streamId: number, topic: string, policy: VisibilityPolicy) {
  const before = useApp.getState().sessions[accountId]?.userTopics[streamId]?.[topicKey(topic)] ?? 0
  const event = (p: VisibilityPolicy) => ({ type: 'user_topic', stream_id: streamId, topic_name: topic, visibility_policy: p })
  return optimistic(accountId, event(policy), event(before), () => client(accountId).setTopicVisibility(streamId, topic, policy))
}
