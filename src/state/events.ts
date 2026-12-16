import type {
  ChannelFolder,
  GroupSettingValue,
  Message,
  PresenceTimes,
  Reaction,
  RealmEmoji,
  RegisterResponse,
  Stream,
  Submessage,
  Subscription,
  User,
  UserGroup,
  VisibilityPolicy,
  ZulipEvent,
} from '@/zulip/types'
import {
  convKeyOfMessage,
  dmConvKey,
  dmKey,
  dmParticipants,
  isMention,
  matchesNarrow,
  mergeIds,
  parseNarrowKey,
  topicConvKey,
  topicKey,
} from './narrow'
import { isDraft, original, type Draft } from 'immer'
import { emptySession, type Session } from './store'

const TYPING_PAUSE_MS = 6000

/** Builds a fresh session from a /register snapshot. Cached narrows are dropped. */
export function sessionFromSnapshot(snap: RegisterResponse, featureLevel: number): Session {
  const s = emptySession()
  s.status = 'live'
  s.userId = snap.user_id
  s.featureLevel = featureLevel
  for (const u of snap.realm_users) s.users[u.user_id] = u
  for (const u of snap.cross_realm_bots ?? []) s.users[u.user_id] = u
  for (const sub of snap.subscriptions) s.subscriptions[sub.stream_id] = sub
  for (const st of [...(snap.unsubscribed ?? []), ...(snap.never_subscribed ?? [])]) s.otherStreams[st.stream_id] = st
  s.folders = snap.channel_folders ?? []
  s.realmEmoji = snap.realm_emoji ?? {}
  s.emojiDataUrl = snap.server_emoji_data_url ?? null
  s.realm = {
    allowEditing: snap.realm_allow_message_editing ?? true,
    editLimitSeconds: snap.realm_message_content_edit_limit_seconds ?? null,
    deleteLimitSeconds: snap.realm_message_content_delete_limit_seconds ?? null,
    moveTopicLimitSeconds: snap.realm_move_messages_within_stream_limit_seconds ?? null,
    moveChannelLimitSeconds: snap.realm_move_messages_between_streams_limit_seconds ?? null,
  }
  s.role = {
    owner: !!snap.is_owner,
    admin: !!snap.is_admin,
    moderator: !!snap.is_moderator,
    guest: !!snap.is_guest,
  }
  for (const g of snap.realm_user_groups ?? []) s.groups[g.id] = g
  s.defaultStreams = [...(snap.realm_default_streams ?? [])]
  const groupSettings: Record<string, GroupSettingValue> = {}
  for (const [key, value] of Object.entries(snap)) {
    if (key.startsWith('realm_can_') && key.endsWith('_group')) groupSettings[key.slice('realm_'.length)] = value as GroupSettingValue
  }
  s.org = {
    topicsPolicy: snap.realm_topics_policy ?? s.org.topicsPolicy,
    retentionDays: snap.realm_message_retention_days ?? null,
    planType: snap.realm_plan_type ?? null,
    webPublicEnabled: !!snap.server_web_public_streams_enabled && !!snap.realm_enable_spectator_access,
    groupSettings,
    channelSettingConfig: snap.server_supported_permission_settings?.stream ?? {},
    maxNameLength: snap.max_stream_name_length ?? s.org.maxNameLength,
    maxDescriptionLength: snap.max_stream_description_length ?? s.org.maxDescriptionLength,
  }
  for (const t of snap.user_topics ?? []) setTopicPolicy(s, t.stream_id, t.topic_name, t.visibility_policy)

  for (const entry of snap.unread_msgs.streams) {
    noteTopicName(s, entry.stream_id, entry.topic)
    for (const id of entry.unread_message_ids) addUnreadId(s, entry.stream_id, entry.topic, id)
  }
  s.unreadMentions = [...(snap.unread_msgs.mentions ?? [])]
  mergePresence(s, snap.presences)
  s.presenceLastUpdateId = snap.presence_last_update_id ?? -1
  s.settings = { ...s.settings, ...snap.user_settings }
  for (const [id, status] of Object.entries(snap.user_status ?? {})) s.userStatus[Number(id)] = status
  s.timing = {
    presencePingSeconds: snap.server_presence_ping_interval_seconds ?? s.timing.presencePingSeconds,
    presenceOfflineSeconds: snap.server_presence_offline_threshold_seconds ?? s.timing.presenceOfflineSeconds,
    typingStartedWaitMs: snap.server_typing_started_wait_period_milliseconds ?? s.timing.typingStartedWaitMs,
    typingStoppedWaitMs: snap.server_typing_stopped_wait_period_milliseconds ?? s.timing.typingStoppedWaitMs,
    typingExpiryMs: snap.server_typing_started_expiry_period_milliseconds ?? s.timing.typingExpiryMs,
  }
  s.starred = [...(snap.starred_messages ?? [])]
  for (const pm of snap.unread_msgs.pms ?? []) {
    // `sender_id` is the name of `other_user_id` before feature level 119.
    const other = pm.other_user_id ?? pm.sender_id
    if (other === undefined) continue
    const key = dmKey(other === s.userId ? [] : [other])
    for (const id of pm.unread_message_ids) addUnreadDm(s, key, id)
  }
  for (const group of snap.unread_msgs.huddles ?? []) {
    const others = group.user_ids_string.split(',').map(Number).filter((id) => id !== s.userId)
    for (const id of group.unread_message_ids) addUnreadDm(s, dmKey(others), id)
  }
  for (const conv of snap.recent_private_conversations ?? []) {
    const userIds = conv.user_ids.filter((id) => id !== s.userId)
    s.dms[dmKey(userIds)] = { userIds: [...userIds].sort((a, b) => a - b), maxId: conv.max_message_id }
  }
  return s
}

/** Merges presence in the modern format (keyed by user id). Times only move forward. */
export function mergePresence(s: Session, presences: Record<string, PresenceTimes> | undefined) {
  for (const [id, p] of Object.entries(presences ?? {})) {
    const cur = (s.presence[Number(id)] ??= { active: 0, idle: 0 })
    cur.active = Math.max(cur.active, p.active_timestamp ?? 0)
    cur.idle = Math.max(cur.idle, p.idle_timestamp ?? 0)
  }
}

/** Removes typing indicators that expired. Returns true when any did. */
export function pruneTyping(s: Session, now: number): boolean {
  let changed = false
  for (const [conv, byUser] of Object.entries(s.typing)) {
    for (const [id, typing] of Object.entries(byUser)) {
      if (typing.expiresAt > now) continue
      delete byUser[Number(id)]
      changed = true
    }
    if (Object.keys(byUser).length === 0) delete s.typing[conv]
  }
  return changed
}

/** Removes a local echo from the session and its narrows. */
export function removeEcho(s: Session, localId: string) {
  const tempId = s.localEchoes[localId]
  if (tempId === undefined) return
  delete s.localEchoes[localId]
  delete s.messages[tempId]
  for (const narrow of Object.values(s.narrows)) narrow.ids = narrow.ids.filter((id) => id !== tempId)
}

/** Remembers the display name of a topic. */
export function noteTopicName(s: Session, streamId: number, topic: string) {
  const names = (s.topicNames[streamId] ??= {})
  names[topicKey(topic)] ??= topic
}

function setTopicPolicy(s: Session, streamId: number, topic: string, policy: VisibilityPolicy) {
  noteTopicName(s, streamId, topic)
  const byTopic = (s.userTopics[streamId] ??= {})
  if (policy === 0) delete byTopic[topicKey(topic)]
  else byTopic[topicKey(topic)] = policy
}

const sameEmoji = (a: Reaction, b: Reaction) => a.reaction_type === b.reaction_type && a.emoji_code === b.emoji_code

function addUnreadId(s: Session, streamId: number, topic: string, id: number) {
  const byTopic = (s.unread[streamId] ??= {})
  const list = (byTopic[topicKey(topic)] ??= [])
  if (!list.includes(id)) list.push(id)
}

function addUnreadDm(s: Session, key: string, id: number) {
  const list = (s.unreadDm[key] ??= [])
  if (!list.includes(id)) list.push(id)
}

/** The state before the current immer update: reads of it make no drafts. */
const base = <T extends object>(value: T): T => (isDraft(value) ? (original(value as Draft<T>) as T) : value)

/**
 * Removes ids from the stream and DM unread indexes. Returns the removed
 * stream entries. The search reads the base state, so that only the lists
 * that change become drafts: there can be thousands of them.
 */
function takeUnread(s: Session, ids: Set<number>): { id: number; streamId: number }[] {
  const taken: { id: number; streamId: number }[] = []
  for (const [streamId, byTopic] of Object.entries(base(s.unread))) {
    for (const [key, list] of Object.entries(byTopic)) {
      if (!list.some((id) => ids.has(id))) continue
      for (const id of list) if (ids.has(id)) taken.push({ id, streamId: Number(streamId) })
      const rest = list.filter((id) => !ids.has(id))
      if (rest.length) s.unread[Number(streamId)][key] = rest
      else delete s.unread[Number(streamId)][key]
    }
  }
  for (const [key, list] of Object.entries(base(s.unreadDm))) {
    if (!list.some((id) => ids.has(id))) continue
    const rest = list.filter((id) => !ids.has(id))
    if (rest.length) s.unreadDm[key] = rest
    else delete s.unreadDm[key]
  }
  return taken
}

/** Records new activity in a stream's topic list, if that list is loaded. */
function touchTopic(s: Session, streamId: number, name: string, id: number) {
  const topics = s.topics[streamId]
  if (!topics) return
  const key = topicKey(name)
  const index = topics.list.findIndex((t) => topicKey(t.name) === key)
  if (index >= 0) {
    if (topics.list[index].maxId >= id) return
    const [t] = topics.list.splice(index, 1)
    t.maxId = id
    topics.list.unshift(t)
  } else {
    topics.list.unshift({ name, maxId: id })
  }
}

function markTopicsStale(s: Session, streamId: number | undefined) {
  if (streamId !== undefined && s.topics[streamId]) s.topics[streamId].stale = true
}

/** Drops ids from cached narrows where the message no longer matches. */
function refilterNarrows(s: Session) {
  for (const [key, narrow] of Object.entries(s.narrows)) {
    const spec = parseNarrowKey(key)
    narrow.ids = narrow.ids.filter((id) => {
      const m = s.messages[id]
      return m !== undefined && matchesNarrow(m, spec, s.userId)
    })
  }
}

/** Adds or drops these messages in a loaded feed after their flags changed. */
function refreshFeed(s: Session, key: string, ids: number[]) {
  const narrow = s.narrows[key]
  if (!narrow) return
  const spec = parseNarrowKey(key)
  const keep = new Set(narrow.ids)
  for (const id of ids) {
    const m = s.messages[id]
    if (m && matchesNarrow(m, spec, s.userId)) keep.add(id)
    else keep.delete(id)
  }
  narrow.ids = [...keep].sort((a, b) => a - b)
}

/** Adds a message to the session and to each loaded narrow it belongs to. */
function insertMessage(s: Session, m: Message) {
  s.messages[m.id] = m
  for (const [key, narrow] of Object.entries(s.narrows)) {
    // A narrow that is not loaded through the newest message gets this
    // message when it loads that far.
    if (!narrow.foundNewest) continue
    if (matchesNarrow(m, parseNarrowKey(key), s.userId)) narrow.ids = mergeIds(narrow.ids, [m.id])
  }
}

/** Applies one server event to a session. Mutates the (immer draft) session. */
export function applyEvent(s: Session, e: ZulipEvent): { realmName?: string } {
  switch (e.type) {
    case 'message': {
      // The server's copy of a message sent here replaces its local echo.
      if (typeof e.local_message_id === 'string') removeEcho(s, e.local_message_id)
      const m = { ...(e.message as Message), flags: (e.flags as string[]) ?? [] }
      m.reactions ??= []
      insertMessage(s, m)
      const typingKey = convKeyOfMessage(m, s.userId)
      const byUser = s.typing[typingKey]
      if (byUser?.[m.sender_id]) {
        delete byUser[m.sender_id]
        if (Object.keys(byUser).length === 0) delete s.typing[typingKey]
      }
      const unread = !m.flags.includes('read')
      if (unread && isMention(m) && !s.unreadMentions.includes(m.id)) s.unreadMentions.push(m.id)
      if (m.type === 'stream' && m.stream_id !== undefined) {
        noteTopicName(s, m.stream_id, m.subject)
        touchTopic(s, m.stream_id, m.subject, m.id)
        if (unread) addUnreadId(s, m.stream_id, m.subject, m.id)
      } else if (m.type === 'private') {
        const userIds = dmParticipants(m, s.userId)
        const key = dmKey(userIds)
        const conv = (s.dms[key] ??= { userIds, maxId: 0 })
        conv.maxId = Math.max(conv.maxId, m.id)
        if (unread) addUnreadDm(s, key, m.id)
      }
      break
    }

    case 'update_message': {
      const id = e.message_id as number | undefined
      if (id !== undefined && s.messages[id] && typeof e.rendered_content === 'string') {
        s.messages[id].content = e.rendered_content
        s.messages[id].last_edit_timestamp = e.edit_timestamp as number
      }
      const ids = (e.message_ids as number[] | undefined) ?? []
      const newTopic = e.subject as string | undefined
      const newStream = e.new_stream_id as number | undefined
      if (newTopic === undefined && newStream === undefined) break

      const origStream = e.stream_id as number | undefined
      if (newTopic !== undefined) noteTopicName(s, newStream ?? origStream ?? 0, newTopic)
      for (const mid of ids) {
        const m = s.messages[mid]
        if (!m) continue
        if (newTopic !== undefined) m.subject = newTopic
        if (newStream !== undefined) m.stream_id = newStream
      }
      // Move unread entries to the new location.
      const moved = takeUnread(s, new Set(ids))
      const targetTopic = newTopic ?? (e.orig_subject as string)
      for (const { id: mid, streamId } of moved) addUnreadId(s, newStream ?? streamId, targetTopic, mid)

      refilterNarrows(s)
      markTopicsStale(s, origStream)
      markTopicsStale(s, newStream)
      break
    }

    case 'delete_message': {
      const ids = new Set<number>(
        (e.message_ids as number[] | undefined) ?? (e.message_id !== undefined ? [e.message_id as number] : []),
      )
      for (const id of ids) delete s.messages[id]
      for (const narrow of Object.values(s.narrows)) narrow.ids = narrow.ids.filter((id) => !ids.has(id))
      takeUnread(s, ids)
      s.unreadMentions = s.unreadMentions.filter((id) => !ids.has(id))
      s.starred = s.starred.filter((id) => !ids.has(id))
      // A topic can lose its last message.
      markTopicsStale(s, e.stream_id as number | undefined)
      break
    }

    case 'update_message_flags': {
      const flag = e.flag as string
      const ids = (e.messages as number[]) ?? []
      for (const id of ids) {
        const m = s.messages[id]
        if (!m) continue
        if (e.op === 'add' && !m.flags.includes(flag)) m.flags.push(flag)
        if (e.op === 'remove') m.flags = m.flags.filter((f) => f !== flag)
      }
      if (flag === 'starred') {
        const set = new Set(s.starred)
        for (const id of ids) {
          if (e.op === 'add') set.add(id)
          else set.delete(id)
        }
        s.starred = [...set]
        refreshFeed(s, 'feed:starred', ids)
      }
      if (flag !== 'read') break
      if (e.op === 'add') {
        const read = new Set(ids)
        s.unreadMentions = s.unreadMentions.filter((id) => !read.has(id))
        takeUnread(s, new Set(ids))
      } else if (e.op === 'remove') {
        type Detail = { type: string; stream_id?: number; topic?: string; user_ids?: number[] }
        const details = (e.message_details ?? {}) as Record<string, Detail>
        for (const id of ids) {
          const d = details[String(id)]
          const m = s.messages[id]
          if (m && isMention(m) && !s.unreadMentions.includes(id)) s.unreadMentions.push(id)
          if (d?.type === 'stream' && d.stream_id !== undefined && d.topic !== undefined) {
            addUnreadId(s, d.stream_id, d.topic, id)
          } else if (d?.type === 'private' && d.user_ids) {
            addUnreadDm(s, dmKey(d.user_ids.filter((u) => u !== s.userId)), id)
          }
        }
      }
      break
    }

    case 'reaction': {
      const m = s.messages[e.message_id as number]
      if (!m) break
      const r: Reaction = {
        emoji_name: e.emoji_name as string,
        emoji_code: e.emoji_code as string,
        reaction_type: e.reaction_type as Reaction['reaction_type'],
        user_id: e.user_id as number,
      }
      if (e.op === 'add') {
        if (!m.reactions.some((x) => sameEmoji(x, r) && x.user_id === r.user_id)) m.reactions.push(r)
      } else if (e.op === 'remove') {
        m.reactions = m.reactions.filter((x) => !(sameEmoji(x, r) && x.user_id === r.user_id))
      }
      break
    }

    case 'submessage': {
      const m = s.messages[e.message_id as number]
      if (!m) break
      const list = (m.submessages ??= [])
      if (list.some((x) => x.id === e.submessage_id)) break
      const sub: Submessage = {
        id: e.submessage_id as number,
        message_id: m.id,
        sender_id: e.sender_id as number,
        msg_type: e.msg_type as string,
        content: e.content as string,
      }
      if (sub.id < 0) {
        list.push(sub)
        break
      }
      // The server's copy of an optimistic submessage replaces it. Server
      // submessages keep the server's order, before the optimistic ones.
      const local = list.findIndex((x) => x.id < 0 && x.sender_id === sub.sender_id && x.content === sub.content)
      if (local >= 0) list.splice(local, 1)
      const firstLocal = list.findIndex((x) => x.id < 0)
      list.splice(firstLocal < 0 ? list.length : firstLocal, 0, sub)
      break
    }

    case 'submessage_local_remove': {
      // Not a server event: the undo of an optimistic submessage whose request failed.
      const m = s.messages[e.message_id as number]
      if (m?.submessages) m.submessages = m.submessages.filter((x) => x.id !== e.submessage_id)
      break
    }

    case 'user_topic': {
      setTopicPolicy(s, e.stream_id as number, e.topic_name as string, e.visibility_policy as VisibilityPolicy)
      break
    }

    case 'subscription': {
      if (e.op === 'add') {
        for (const sub of e.subscriptions as Subscription[]) {
          s.subscriptions[sub.stream_id] = sub
          delete s.otherStreams[sub.stream_id]
        }
      } else if (e.op === 'remove') {
        for (const { stream_id } of e.subscriptions as { stream_id: number }[]) {
          // The channel stays visible in the channel browser.
          const sub = s.subscriptions[stream_id]
          if (sub) s.otherStreams[stream_id] = sub
          delete s.subscriptions[stream_id]
          delete s.unread[stream_id]
        }
      } else if (e.op === 'update') {
        const sub = s.subscriptions[e.stream_id as number]
        if (sub) (sub as Record<string, unknown>)[e.property as string] = e.value
      } else if (e.op === 'peer_add' || e.op === 'peer_remove') {
        // Plural fields from feature level 35; the singular ones before.
        const streamIds = (e.stream_ids as number[] | undefined) ?? [e.stream_id as number]
        const userIds = (e.user_ids as number[] | undefined) ?? [e.user_id as number]
        for (const sid of streamIds) {
          const stream = s.subscriptions[sid] ?? s.otherStreams[sid]
          if (stream?.subscriber_count !== undefined) {
            stream.subscriber_count = Math.max(0, stream.subscriber_count + (e.op === 'peer_add' ? userIds.length : -userIds.length))
          }
          const list = s.subscribers[sid]
          if (!list) continue
          s.subscribers[sid] =
            e.op === 'peer_add' ? [...new Set([...list, ...userIds])] : list.filter((id) => !userIds.includes(id))
        }
      }
      break
    }

    case 'stream': {
      if (e.op === 'update') {
        const stream = s.subscriptions[e.stream_id as number] ?? s.otherStreams[e.stream_id as number]
        if (stream) {
          ;(stream as Record<string, unknown>)[e.property as string] = e.value
          // A description change carries its HTML; a privacy change carries
          // the history and web-public settings.
          for (const extra of ['rendered_description', 'history_public_to_subscribers', 'is_web_public'] as const) {
            if (extra in e) (stream as Record<string, unknown>)[extra] = e[extra]
          }
        }
      } else if (e.op === 'create') {
        for (const st of e.streams as Stream[]) if (!s.subscriptions[st.stream_id]) s.otherStreams[st.stream_id] = st
      } else if (e.op === 'delete') {
        for (const st of e.streams as { stream_id: number }[]) {
          delete s.subscriptions[st.stream_id]
          delete s.otherStreams[st.stream_id]
        }
      }
      break
    }

    case 'channel_folder': {
      if (e.op === 'add') {
        // The folder object is nested or flat; the docs do not say which.
        const folder = (e.channel_folder ?? e) as ChannelFolder
        if (!s.folders.some((f) => f.id === folder.id)) s.folders.push(folder)
      } else if (e.op === 'update') {
        const folder = s.folders.find((f) => f.id === e.channel_folder_id)
        if (folder) Object.assign(folder, e.data as Partial<ChannelFolder>)
      } else if (e.op === 'reorder') {
        const order = e.order as number[]
        for (const f of s.folders) f.order = order.indexOf(f.id)
      }
      break
    }

    case 'realm_emoji': {
      if (e.op === 'update') s.realmEmoji = e.realm_emoji as Record<string, RealmEmoji>
      break
    }

    case 'presence': {
      if (e.presences) {
        // Modern format (simplified_presence_events).
        mergePresence(s, e.presences as Record<string, PresenceTimes>)
      } else if (typeof e.user_id === 'number') {
        // Legacy format: one user, per client name.
        const times: PresenceTimes = { active_timestamp: 0, idle_timestamp: 0 }
        for (const c of Object.values((e.presence ?? {}) as Record<string, { status: string; timestamp: number }>)) {
          if (c.status === 'active') times.active_timestamp = Math.max(times.active_timestamp, c.timestamp)
          else times.idle_timestamp = Math.max(times.idle_timestamp, c.timestamp)
        }
        mergePresence(s, { [e.user_id]: times })
      }
      break
    }

    case 'user_status': {
      const id = e.user_id as number
      const cur = (s.userStatus[id] ??= {})
      for (const field of ['away', 'status_text', 'emoji_name', 'emoji_code', 'reaction_type'] as const) {
        if (field in e) (cur as Record<string, unknown>)[field] = e[field]
      }
      break
    }

    case 'typing': {
      const sender = (e.sender as { user_id: number } | undefined)?.user_id
      if (sender === undefined || sender === s.userId) break
      let conv: string
      if (e.message_type === 'stream' || e.message_type === 'channel') {
        if (typeof e.stream_id !== 'number' || typeof e.topic !== 'string') break
        conv = topicConvKey(e.stream_id, e.topic)
      } else {
        const ids = ((e.recipients ?? []) as { user_id: number }[]).map((r) => r.user_id).filter((id) => id !== s.userId)
        conv = dmConvKey(ids)
      }
      const now = Date.now()
      if (e.op === 'start') {
        const byUser = (s.typing[conv] ??= {})
        const typing = byUser[sender]
        byUser[sender] = {
          startedAt: typing && typing.expiresAt > now ? typing.startedAt : now,
          expiresAt: now + s.timing.typingExpiryMs,
          paused: false,
        }
      } else if (e.op === 'stop') {
        const typing = s.typing[conv]?.[sender]
        if (typing && !typing.paused && typing.expiresAt > now) {
          typing.expiresAt = now + TYPING_PAUSE_MS
          typing.paused = true
        }
      }
      break
    }

    case 'user_settings': {
      if (e.op === 'update' && typeof e.property === 'string' && e.property in s.settings) {
        ;(s.settings as Record<string, unknown>)[e.property] = e.value
      }
      break
    }

    case 'realm_user': {
      const person = e.person as Partial<User> & { user_id: number }
      if (e.op === 'add') s.users[person.user_id] = person as User
      else if (e.op === 'update' && s.users[person.user_id]) Object.assign(s.users[person.user_id], person)
      if (e.op === 'update' && person.user_id === s.userId && typeof person.role === 'number') {
        const r = person.role
        s.role = { ...s.role, owner: r === 100, admin: r <= 200, moderator: r === 300, guest: r === 600 }
      }
      else if (e.op === 'remove' && s.users[person.user_id]) s.users[person.user_id].is_active = false
      break
    }

    case 'realm': {
      const data: Record<string, unknown> =
        e.op === 'update_dict' ? ((e.data ?? {}) as Record<string, unknown>) : e.op === 'update' ? { [e.property as string]: e.value } : {}
      for (const [key, value] of Object.entries(data)) {
        if (key.startsWith('can_') && key.endsWith('_group')) s.org.groupSettings[key] = value as GroupSettingValue
        else if (key === 'topics_policy') s.org.topicsPolicy = value as Session['org']['topicsPolicy']
        else if (key === 'message_retention_days') s.org.retentionDays = value as number | null
        else if (key === 'plan_type') s.org.planType = value as number
        else if (key === 'move_messages_within_stream_limit_seconds') s.realm.moveTopicLimitSeconds = value as number | null
        else if (key === 'move_messages_between_streams_limit_seconds') s.realm.moveChannelLimitSeconds = value as number | null
      }
      if (typeof data.name === 'string') return { realmName: data.name }
      break
    }

    case 'user_group': {
      const id = e.group_id as number
      const group = s.groups[id]
      if (e.op === 'add') {
        const g = e.group as UserGroup
        s.groups[g.id] = g
      } else if (e.op === 'remove') {
        delete s.groups[id]
      } else if (!group) {
        break
      } else if (e.op === 'update') {
        Object.assign(group, e.data as Partial<UserGroup>)
      } else if (e.op === 'add_members') {
        group.members = [...new Set([...group.members, ...(e.user_ids as number[])])]
      } else if (e.op === 'remove_members') {
        const gone = new Set(e.user_ids as number[])
        group.members = group.members.filter((u) => !gone.has(u))
      } else if (e.op === 'add_subgroups') {
        group.direct_subgroup_ids = [...new Set([...group.direct_subgroup_ids, ...(e.direct_subgroup_ids as number[])])]
      } else if (e.op === 'remove_subgroups') {
        const gone = new Set(e.direct_subgroup_ids as number[])
        group.direct_subgroup_ids = group.direct_subgroup_ids.filter((g) => !gone.has(g))
      }
      break
    }

    case 'default_streams': {
      s.defaultStreams = [...(e.default_streams as number[])]
      break
    }
  }
  return {}
}
