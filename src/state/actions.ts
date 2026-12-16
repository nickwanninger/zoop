import { getServerSettings, ZulipClient } from '@/zulip/client'
import { EventQueue } from '@/zulip/event-queue'
import { isActive, takeInputFlag } from '@/lib/activity'
import { notifyForMessage } from '@/lib/notifications'
import { clickForMessage } from '@/lib/sounds'
import { applyEvent, mergePresence, noteTopicName, pruneTyping, removeEcho, sessionFromSnapshot } from './events'
import { applyLocally, readFlagEvent } from './optimistic'
import { dmKey, matchesNarrow, mergeIds, narrowKey, parseConvKey, type NarrowSpec, toApiNarrow, topicKey } from './narrow'
import { topicPinKey } from './strip'
import { loadPersisted, secrets, startPersisting } from './persist'
import { applyStartRoute, startRouteSync } from '@/lib/route'
import {
  DEFAULT_QUICK_REACTIONS,
  emptyPrefs,
  emptySession,
  setApp,
  streamView,
  useApp,
  type Account,
  type AppState,
  type ColumnPrefs,
  streamUnread,
  viewStreamId,
  SOUND_SETTINGS,
  type Session,
  type SoundSetting,
  type Topic,
  type ViewKey,
} from './store'
import type { Message } from '@/zulip/types'

const PAGE_SIZE = 50
/** Messages that the Recent view loads across all conversations. */
const RECENT_WINDOW = 400

/** Stores a fetched message and remembers its topic's display name. */
function storeMessage(sess: Session, m: Message) {
  sess.messages[m.id] = m
  if (m.type === 'stream' && m.stream_id !== undefined) noteTopicName(sess, m.stream_id, m.subject)
}

type Connection = { client: ZulipClient; queue: EventQueue; stop: () => void }
const connections = new Map<string, Connection>()

export function clientFor(accountId: string): ZulipClient | undefined {
  return connections.get(accountId)?.client
}

/** The signed-in user of an account, for narrows such as `sender:me`. */
function selfOf(accountId: string): { id: number; email: string } {
  const state = useApp.getState()
  return {
    id: state.sessions[accountId]?.userId ?? 0,
    email: state.accounts.find((a) => a.id === accountId)?.email ?? '',
  }
}

export const accountIdOf = (realmUrl: string, email: string) => `${email}@@${realmUrl}`

// --- Startup -----------------------------------------------------------------

let booted = false

export async function boot(): Promise<void> {
  if (booted) return
  booted = true
  const saved = await loadPersisted()
  setApp((s) => {
    s.accounts = saved.accounts ?? []
    s.activeAccountId = saved.activeAccountId ?? s.accounts[0]?.id ?? null
    s.activeView = saved.activeView ?? {}
    s.columnPrefs = saved.columnPrefs ?? {}
    s.collapsedSections = saved.collapsedSections ?? {}
    s.leftSidebarOpen = saved.leftSidebarOpen ?? true
    s.rightSidebarOpen = saved.rightSidebarOpen ?? false
    s.layout = saved.layout ?? 'columns'
    s.drafts = saved.drafts ?? {}
    s.textScale = saved.textScale ?? 1
    s.messageDensity = saved.messageDensity ?? 'default'
    s.keybindProfile = saved.keybindProfile ?? 'zoop'
    s.keybindOverrides = saved.keybindOverrides ?? {}
    s.theme = saved.theme ?? 'system'
    s.quickReactions = saved.quickReactions ?? DEFAULT_QUICK_REACTIONS
    s.messageSounds = SOUND_SETTINGS.includes(saved.messageSounds as SoundSetting) ? (saved.messageSounds as SoundSetting) : 'view'
    applyStartRoute(s)
    s.hydrated = true
  })
  startPersisting()
  startRouteSync()

  await Promise.all(
    useApp.getState().accounts.map(async (account) => {
      const apiKey = await secrets.get(account.id).catch(() => null)
      if (apiKey) void connect(account, apiKey)
      else
        setApp((s) => {
          s.sessions[account.id] = { ...emptySession(), status: 'signed-out', error: 'No saved credentials.' }
        })
    }),
  )
}

// --- Connections ---------------------------------------------------------------

async function connect(account: Account, apiKey: string): Promise<void> {
  connections.get(account.id)?.stop()
  const client = new ZulipClient({ realmUrl: account.realmUrl, email: account.email, apiKey })

  setApp((s) => {
    s.sessions[account.id] = emptySession()
  })

  // The feature level decides which event types the server knows.
  const featureLevel = await getServerSettings(account.realmUrl)
    .then((settings) => settings.zulip_feature_level)
    .catch(() => 0)

  const queue = new EventQueue(client, featureLevel, {
    onRegister: (snap) => {
      setApp((s) => {
        s.sessions[account.id] = sessionFromSnapshot(snap, featureLevel)
        const acct = s.accounts.find((a) => a.id === account.id)
        if (acct) {
          acct.realmName = snap.realm_name
          acct.realmIcon = snap.realm_icon_url ? client.resolveUrl(snap.realm_icon_url) : null
        }
        if (s.activeView[account.id] == null) s.activeView[account.id] = defaultView(snap.subscriptions)
      })
      // Warm the caches in the background: recent messages seed most
      // columns, and topic lists make channels open at once.
      void ensureRecent(account.id).then(() => prefetchTopics(account.id))
    },
    onEvents: (events) => {
      // Notifications read the state after the events applied. A message
      // event carries the flags (mentioned, read) beside the message.
      queueMicrotask(() => {
        for (const e of events) {
          if (e.type !== 'message') continue
          const m = { ...(e.message as Message), flags: (e.flags as string[] | undefined) ?? [] }
          void notifyForMessage(account.id, m)
          // A message sent here clicked when its local echo showed.
          if (typeof e.local_message_id !== 'string') clickForMessage(account.id, m)
        }
      })
      setApp((s) => {
        const session = s.sessions[account.id]
        if (!session) return
        for (const e of events) {
          const { realmName } = applyEvent(session, e)
          if (realmName) {
            const acct = s.accounts.find((a) => a.id === account.id)
            if (acct) acct.realmName = realmName
          }
        }
      })
    },
    onStatus: (status, error) => {
      setApp((s) => {
        const session = s.sessions[account.id]
        if (!session) return
        session.status = status
        session.error = error
      })
    },
  })

  const stopTimers = startTimers(account.id, client)
  connections.set(account.id, {
    client,
    queue,
    stop: () => {
      queue.stop()
      stopTimers()
    },
  })
  queue.start()
}

/** How often expired typing indicators get removed. */
const TYPING_PRUNE_MS = 1000

/**
 * Per-connection timers: reports presence on the server's interval (which
 * also brings other users' presence), and removes expired typing indicators.
 */
function startTimers(accountId: string, client: ZulipClient): () => void {
  let presenceTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  async function reportPresence() {
    const session = useApp.getState().sessions[accountId]
    const pingMs = (session?.timing.presencePingSeconds ?? 60) * 1000
    if (session?.status === 'live') {
      try {
        // `last_update_id` asks for changes only; it exists from feature level 263.
        const modern = session.featureLevel >= 263
        const res = await client.updatePresence({
          status: isActive(pingMs) ? 'active' : 'idle',
          newUserInput: takeInputFlag(),
          lastUpdateId: modern ? session.presenceLastUpdateId : undefined,
        })
        setApp((s) => {
          const sess = s.sessions[accountId]
          if (!sess) return
          mergePresence(sess, res.presences)
          if (res.presence_last_update_id !== undefined) sess.presenceLastUpdateId = res.presence_last_update_id
        })
      } catch {
        // The next report retries.
      }
    }
    if (!stopped) presenceTimer = setTimeout(reportPresence, pingMs)
  }
  presenceTimer = setTimeout(reportPresence, 2000)

  const typingTimer = setInterval(() => {
    const session = useApp.getState().sessions[accountId]
    if (!session || Object.keys(session.typing).length === 0) return
    const now = Date.now()
    const expired = Object.values(session.typing).some((byUser) => Object.values(byUser).some((t) => t.expiresAt <= now))
    if (expired) setApp((s) => void (s.sessions[accountId] && pruneTyping(s.sessions[accountId], now)))
  }, TYPING_PRUNE_MS)

  return () => {
    stopped = true
    clearTimeout(presenceTimer)
    clearInterval(typingTimer)
  }
}

function defaultView(subs: { stream_id: number; pin_to_top: boolean; name: string }[]): ViewKey | null {
  const sorted = [...subs].sort(
    (a, b) => Number(b.pin_to_top) - Number(a.pin_to_top) || a.name.localeCompare(b.name),
  )
  return sorted[0] ? streamView(sorted[0].stream_id) : null
}

// --- Accounts ------------------------------------------------------------------

export async function addAccount(input: {
  realmUrl: string
  email: string
  apiKey: string
  userId: number
  realmName: string
  realmIcon: string | null
}): Promise<void> {
  const id = accountIdOf(input.realmUrl, input.email)
  await secrets.set(id, input.apiKey)
  const account: Account = {
    id,
    realmUrl: input.realmUrl,
    email: input.email,
    userId: input.userId,
    realmName: input.realmName,
    realmIcon: input.realmIcon,
  }
  setApp((s) => {
    const existing = s.accounts.findIndex((a) => a.id === id)
    if (existing >= 0) s.accounts[existing] = account
    else s.accounts.push(account)
    s.activeAccountId = id
    s.addingAccount = false
  })
  void connect(account, input.apiKey)
}

export async function signOut(accountId: string): Promise<void> {
  connections.get(accountId)?.stop()
  connections.delete(accountId)
  await secrets.delete(accountId).catch(() => {})
  setApp((s) => {
    s.accounts = s.accounts.filter((a) => a.id !== accountId)
    delete s.sessions[accountId]
    delete s.activeView[accountId]
    delete s.columnPrefs[accountId]
    delete s.collapsedSections[accountId]
    delete s.focusedColumn[accountId]
    delete s.draftOpen[accountId]
    delete s.drafts[accountId]
    if (s.activeAccountId === accountId) s.activeAccountId = s.accounts[0]?.id ?? null
  })
}

export function switchAccount(accountId: string): void {
  setApp((s) => {
    s.activeAccountId = accountId
    s.addingAccount = false
  })
}

// --- Messages ------------------------------------------------------------------

/** Loads the newest page of a narrow. Does nothing if the narrow is loaded. */
export async function ensureNarrow(accountId: string, spec: NarrowSpec): Promise<void> {
  const key = narrowKey(spec)
  const client = clientFor(accountId)
  const session = useApp.getState().sessions[accountId]
  if (!client || session?.status !== 'live' || session.narrows[key]) return
  const selfId = session.userId
  const self = selfOf(accountId)

  setApp((s) => {
    const sess = s.sessions[accountId]
    // Messages already loaded (by Recent, a feed, another column) show until
    // the server's page replaces them.
    const cached = Object.values(sess.messages)
      .filter((m) => matchesNarrow(m, spec, selfId))
      .map((m) => m.id)
      .sort((a, b) => a - b)
    sess.narrows[key] = { ids: cached, foundOldest: false, foundNewest: false, loading: true }
  })
  try {
    const res = await client.getMessages({
      narrow: toApiNarrow(spec, self),
      anchor: 'newest',
      numBefore: PAGE_SIZE,
      numAfter: 0,
    })
    setApp((s) => {
      const sess = s.sessions[accountId]
      const narrow = sess?.narrows[key]
      if (!narrow) return // The session re-registered during the request.
      for (const m of res.messages) storeMessage(sess, m)
      // Events that arrived during the request are in `messages` but not in
      // this narrow, because the narrow was not at the newest message yet.
      const newest = res.messages.at(-1)?.id ?? 0
      const late = Object.values(sess.messages)
        .filter((m) => m.id > newest && matchesNarrow(m, spec, selfId))
        .map((m) => m.id)
      narrow.ids = mergeIds(
        res.messages.map((m) => m.id),
        late,
      )
      narrow.foundOldest = res.found_oldest
      narrow.foundNewest = true
      narrow.loading = false
    })
  } catch (err) {
    setApp((s) => {
      const narrow = s.sessions[accountId]?.narrows[key]
      if (!narrow) return
      narrow.loading = false
      narrow.error = err instanceof Error ? err.message : String(err)
    })
  }
}

export async function loadOlder(accountId: string, spec: NarrowSpec): Promise<void> {
  const key = narrowKey(spec)
  const client = clientFor(accountId)
  const session = useApp.getState().sessions[accountId]
  const narrow = session?.narrows[key]
  if (!client || !narrow || narrow.loading || narrow.foundOldest || narrow.ids.length === 0) return

  const anchor = narrow.ids[0]
  setApp((s) => {
    s.sessions[accountId].narrows[key].loading = true
  })
  try {
    const res = await client.getMessages({
      narrow: toApiNarrow(spec, selfOf(accountId)),
      anchor,
      numBefore: PAGE_SIZE,
      numAfter: 0,
    })
    setApp((s) => {
      const sess = s.sessions[accountId]
      const n = sess?.narrows[key]
      if (!n) return
      for (const m of res.messages) storeMessage(sess, m)
      n.ids = mergeIds(
        n.ids,
        res.messages.map((m) => m.id),
      )
      n.foundOldest = res.found_oldest
      n.loading = false
    })
  } catch (err) {
    setApp((s) => {
      const n = s.sessions[accountId]?.narrows[key]
      if (!n) return
      n.loading = false
      n.error = err instanceof Error ? err.message : String(err)
    })
  }
}

let echoCount = 0
/** How long a local echo waits for its server event before the send's result replaces it. */
const ECHO_FALLBACK_MS = 10_000

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/**
 * Sends a message to a stream topic or a DM conversation. The message shows
 * at once as a local echo; the server's event for it replaces the echo.
 */
export async function sendTo(accountId: string, spec: NarrowSpec, content: string, topic?: string): Promise<void> {
  const conn = connections.get(accountId)
  const session = useApp.getState().sessions[accountId]
  if (!conn || !session) throw new Error('Not connected')
  if (spec.kind === 'feed') throw new Error('A feed has no recipient')

  const self = session.users[session.userId]
  const queueId = conn.queue.currentQueueId
  const localId = `${Date.now()}.${++echoCount}`
  // A temporary id above every known id, so that the echo sorts last.
  const tempId = Math.max(0, ...Object.keys(session.messages).map(Number)) + 0.5 + echoCount / 1e6
  const recipients = spec.kind === 'dm' ? [...spec.userIds, session.userId] : []
  const echo: Message = {
    id: tempId,
    sender_id: session.userId,
    sender_full_name: self?.full_name ?? '',
    sender_email: self?.email ?? '',
    avatar_url: self?.avatar_url ?? null,
    // Plain text until the server's rendering arrives.
    content: `<p>${escapeHtml(content).replace(/\n/g, '<br>')}</p>`,
    content_type: 'text/html',
    timestamp: Math.floor(Date.now() / 1000),
    type: spec.kind === 'stream' ? 'stream' : 'private',
    stream_id: spec.kind === 'stream' ? spec.streamId : undefined,
    subject: spec.kind === 'stream' ? (topic ?? spec.topic ?? '') : '',
    display_recipient:
      spec.kind === 'stream'
        ? (session.subscriptions[spec.streamId]?.name ?? '')
        : recipients.map((id) => ({ id, email: session.users[id]?.email ?? '', full_name: session.users[id]?.full_name ?? '' })),
    flags: ['read'],
    reactions: [],
    local_echo: true,
  }
  setApp((s) => {
    const sess = s.sessions[accountId]
    if (!sess) return
    applyEvent(sess, { id: -1, type: 'message', message: echo, flags: ['read'] })
    sess.localEchoes[localId] = tempId
  })
  clickForMessage(accountId, echo)

  const echoParams = queueId ? { queueId, localId } : undefined
  try {
    const { id } =
      spec.kind === 'stream'
        ? await conn.client.sendStreamMessage(spec.streamId, topic ?? spec.topic ?? '', content, echoParams)
        : await conn.client.sendDirectMessage(
            spec.userIds.length ? spec.userIds : [session.userId],
            content,
            session.featureLevel,
            echoParams,
          )
    // The event normally replaces the echo first; this covers a lost event.
    setTimeout(() => {
      setApp((s) => {
        const sess = s.sessions[accountId]
        if (sess?.localEchoes[localId] !== undefined && sess.messages[id]) removeEcho(sess, localId)
      })
    }, ECHO_FALLBACK_MS)
  } catch (err) {
    setApp((s) => {
      const sess = s.sessions[accountId]
      if (sess) removeEcho(sess, localId)
    })
    throw err
  }
}

const pendingRead = new Set<number>()

/** Marks the unread messages of a loaded narrow as read. */
export function markNarrowRead(accountId: string, spec: NarrowSpec): void {
  const client = clientFor(accountId)
  const session = useApp.getState().sessions[accountId]
  const narrow = session?.narrows[narrowKey(spec)]
  if (!client || !session || !narrow) return

  let unreadIds: number[]
  if (spec.kind === 'feed') {
    unreadIds = [...Object.values(session.unread).flatMap((t) => Object.values(t).flat()), ...Object.values(session.unreadDm).flat()]
  } else if (spec.kind === 'dm') {
    unreadIds = session.unreadDm[dmKey(spec.userIds)] ?? []
  } else {
    const byTopic = session.unread[spec.streamId] ?? {}
    unreadIds = spec.topic === undefined ? Object.values(byTopic).flat() : (byTopic[topicKey(spec.topic)] ?? [])
  }
  const unread = new Set(unreadIds)
  const ids = narrow.ids.filter((id) => unread.has(id) && !pendingRead.has(id))
  if (ids.length === 0) return

  for (const id of ids) pendingRead.add(id)
  // The unread state clears at once; the server's event confirms it.
  applyLocally(accountId, readFlagEvent(accountId, ids, 'add'))
  client
    .markRead(ids)
    .catch(() => {})
    .finally(() => ids.forEach((id) => pendingRead.delete(id)))
}

// --- Views ---------------------------------------------------------------------

/** Loads the topic list of a stream, if it is missing or stale. */
/** Topics of a stream known without a request: from loaded messages and unread data. */
function knownTopics(sess: Session, streamId: number): Topic[] {
  const byKey = new Map<string, Topic>()
  const note = (key: string, name: string, id: number) => {
    const t = byKey.get(key)
    if (!t) byKey.set(key, { name, maxId: id })
    else t.maxId = Math.max(t.maxId, id)
  }
  for (const m of Object.values(sess.messages)) {
    if (m.type === 'stream' && m.stream_id === streamId) note(topicKey(m.subject), m.subject, m.id)
  }
  for (const [key, ids] of Object.entries(sess.unread[streamId] ?? {})) {
    if (ids.length) note(key, sess.topicNames[streamId]?.[key] ?? key, Math.max(...ids))
  }
  return [...byKey.values()].sort((a, b) => b.maxId - a.maxId)
}

/** Requests that the topic prefetch runs at once, at most. */
const TOPIC_PREFETCH_CONCURRENCY = 3
/** Channels whose topics load in the background after connecting. */
const TOPIC_PREFETCH_LIMIT = 40

/**
 * Loads topic lists in the background, so that selecting a channel shows its
 * topics at once: the active channel, then channels with unread messages,
 * then pinned channels, then the rest, up to a limit.
 */
async function prefetchTopics(accountId: string): Promise<void> {
  const state = useApp.getState()
  const session = state.sessions[accountId]
  if (!session) return
  const active = viewStreamId(state.activeView[accountId])
  const subs = Object.values(session.subscriptions).filter((sub) => !sub.is_muted)
  const score = (id: number) =>
    id === active ? 0 : streamUnread(session, id) > 0 ? 1 : session.subscriptions[id]?.pin_to_top ? 2 : 3
  const queue = subs
    .map((sub) => sub.stream_id)
    .sort((a, b) => score(a) - score(b))
    .slice(0, TOPIC_PREFETCH_LIMIT)
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) await ensureTopics(accountId, id)
  }
  await Promise.all(Array.from({ length: TOPIC_PREFETCH_CONCURRENCY }, worker))
}

export async function ensureTopics(accountId: string, streamId: number): Promise<void> {
  const client = clientFor(accountId)
  const session = useApp.getState().sessions[accountId]
  const current = session?.topics[streamId]
  if (!client || session?.status !== 'live' || current?.loading || (current && !current.stale)) return

  setApp((s) => {
    const sess = s.sessions[accountId]
    // Until the server answers, the topics already known stand in.
    sess.topics[streamId] = { list: sess.topics[streamId]?.list ?? knownTopics(sess, streamId), loading: true, stale: false }
  })
  try {
    const { topics } = await client.getStreamTopics(streamId)
    setApp((s) => {
      const t = s.sessions[accountId]?.topics[streamId]
      if (!t) return
      // Events that arrived during the request can be newer than the response.
      const fetched = new Map(topics.map((x) => [topicKey(x.name), { name: x.name, maxId: x.max_id }]))
      for (const local of t.list) {
        const remote = fetched.get(topicKey(local.name))
        if (!remote || remote.maxId < local.maxId) fetched.set(topicKey(local.name), local)
      }
      t.list = [...fetched.values()].sort((a, b) => b.maxId - a.maxId)
      t.loading = false
      for (const x of t.list) noteTopicName(s.sessions[accountId], streamId, x.name)
    })
  } catch {
    setApp((s) => {
      const t = s.sessions[accountId]?.topics[streamId]
      if (t) t.loading = false
    })
  }
}

const loadingMessages = new Set<string>()
/** Single-message requests that run at once on servers without `message_ids`. */
const MESSAGE_FETCH_CONCURRENCY = 3

/** Loads messages that are not in the session yet, such as the newest message of a topic. */
export async function ensureMessages(accountId: string, ids: number[]): Promise<void> {
  const client = clientFor(accountId)
  const session = useApp.getState().sessions[accountId]
  if (!client || session?.status !== 'live') return
  const missing = ids.filter((id) => Number.isInteger(id) && !session.messages[id] && !loadingMessages.has(`${accountId}/${id}`))
  if (missing.length === 0) return
  for (const id of missing) loadingMessages.add(`${accountId}/${id}`)
  try {
    let messages: Message[] = []
    if (session.featureLevel >= 300) {
      messages = (await client.getMessagesByIds(missing)).messages
    } else {
      const queue = [...missing]
      const worker = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          const res = await client.getMessage(id).catch(() => null)
          if (res) messages.push(res.message)
        }
      }
      await Promise.all(Array.from({ length: MESSAGE_FETCH_CONCURRENCY }, worker))
    }
    setApp((s) => {
      const sess = s.sessions[accountId]
      if (sess) for (const m of messages) storeMessage(sess, m)
    })
  } catch {
    // Rows without a time stay without one.
  } finally {
    for (const id of missing) loadingMessages.delete(`${accountId}/${id}`)
  }
}

const loadingSubscribers = new Set<string>()

/** Loads a channel's subscribers once per session. Events keep them current. */
export async function ensureSubscribers(accountId: string, streamId: number): Promise<void> {
  const client = clientFor(accountId)
  const session = useApp.getState().sessions[accountId]
  const key = `${accountId}/${streamId}`
  if (!client || session?.status !== 'live' || session.subscribers[streamId] || loadingSubscribers.has(key)) return
  loadingSubscribers.add(key)
  try {
    const { subscribers } = await client.getStreamMembers(streamId)
    setApp((s) => {
      const sess = s.sessions[accountId]
      if (sess) sess.subscribers[streamId] = subscribers
    })
  } catch {
    // The list shows without the channel section.
  } finally {
    loadingSubscribers.delete(key)
  }
}

/**
 * Subscribes the user to a channel, or unsubscribes them. The subscription
 * event moves the channel into or out of the sidebar. Throws on failure.
 */
export async function setSubscribed(accountId: string, channelName: string, subscribed: boolean): Promise<void> {
  const client = clientFor(accountId)
  const userId = useApp.getState().sessions[accountId]?.userId
  if (!client || userId === undefined) return
  if (subscribed) await client.subscribeUsers(channelName, [userId])
  else await client.unsubscribeUsers(channelName, [userId])
}

/** Loads the newest messages of all conversations once per session, for Recent. */
export async function ensureRecent(accountId: string): Promise<void> {
  const client = clientFor(accountId)
  const session = useApp.getState().sessions[accountId]
  if (!client || session?.status !== 'live' || session.recentLoaded) return
  setApp((s) => {
    s.sessions[accountId].recentLoaded = true
  })
  try {
    const res = await client.getMessages({ narrow: [], anchor: 'newest', numBefore: RECENT_WINDOW, numAfter: 0 })
    setApp((s) => {
      const sess = s.sessions[accountId]
      if (sess) for (const m of res.messages) storeMessage(sess, m)
    })
  } catch {
    setApp((s) => {
      const sess = s.sessions[accountId]
      if (sess) sess.recentLoaded = false
    })
  }
}

export function selectView(accountId: string, view: ViewKey): void {
  setApp((s) => {
    if (s.activeView[accountId] === view) return
    s.activeView[accountId] = view
    s.focusedColumn[accountId] = null
    s.draftOpen[accountId] = false
  })
}

/** Moves the view selection by `delta` places in the given order. */
export function moveViewSelection(accountId: string, order: ViewKey[], delta: number): void {
  if (order.length === 0) return
  const current = order.indexOf(useApp.getState().activeView[accountId] ?? ('' as ViewKey))
  const next = Math.max(0, Math.min(order.length - 1, current + delta))
  selectView(accountId, order[next])
}

export function toggleSection(accountId: string, section: string): void {
  setApp((s) => {
    const list = (s.collapsedSections[accountId] ??= [])
    const i = list.indexOf(section)
    if (i >= 0) list.splice(i, 1)
    else list.push(section)
  })
}

// --- Column arrangement ----------------------------------------------------------

/** Applies `fn` to the column prefs of the active view. */
function updatePrefs(accountId: string, fn: (p: ColumnPrefs, s: AppState) => void): void {
  setApp((s) => {
    const view = s.activeView[accountId]
    if (!view) return
    const byView = (s.columnPrefs[accountId] ??= {})
    fn((byView[view] ??= emptyPrefs()), s)
  })
}

const without = (list: string[], key: string) => list.filter((k) => k !== key)

export function pinColumn(accountId: string, key: string, index?: number): void {
  updatePrefs(accountId, (p) => {
    p.pinned = without(p.pinned, key)
    p.pinned.splice(index ?? p.pinned.length, 0, key)
    p.hidden = without(p.hidden, key)
    p.pulled = without(p.pulled, key)
  })
}

/** Removes a pin and keeps the column open in its source view. */
function removePin(prefs: ColumnPrefs, key: string): void {
  prefs.pinned = without(prefs.pinned, key)
  if (!prefs.pulled.includes(key)) prefs.pulled.push(key)
}

export function unpinColumn(accountId: string, key: string): void {
  updatePrefs(accountId, (p, s) => {
    if (s.activeView[accountId] !== 'pinned-topics') {
      removePin(p, key)
      return
    }

    const topic = parseConvKey(key)
    if (!topic || !('streamId' in topic)) return
    for (const [view, source] of Object.entries(s.columnPrefs[accountId])) {
      const sourceKey = topicPinKey(view as ViewKey, topic.streamId, topic.topicKey)
      if (sourceKey !== null && source?.pinned.includes(sourceKey)) removePin(source, sourceKey)
    }
    p.pinned = without(p.pinned, key)
    p.collapsed = without(p.collapsed, key)
    if (s.focusedColumn[accountId] === key) s.focusedColumn[accountId] = null
  })
}

export function setPinnedOrder(accountId: string, keys: string[]): void {
  updatePrefs(accountId, (p) => {
    p.pinned = keys
  })
}

export function hideColumn(accountId: string, key: string): void {
  updatePrefs(accountId, (p, s) => {
    p.pinned = without(p.pinned, key)
    p.pulled = without(p.pulled, key)
    p.collapsed = without(p.collapsed, key)
    if (!p.hidden.includes(key)) p.hidden.push(key)
    if (s.focusedColumn[accountId] === key) s.focusedColumn[accountId] = null
  })
}

export function setCollapsed(accountId: string, key: string, collapsed: boolean): void {
  updatePrefs(accountId, (p) => {
    p.collapsed = without(p.collapsed, key)
    if (collapsed) p.collapsed.push(key)
  })
}

/** Makes sure that a column shows and is expanded, then focuses it. */
export function revealColumn(accountId: string, key: string): void {
  updatePrefs(accountId, (p, s) => {
    p.hidden = without(p.hidden, key)
    p.collapsed = without(p.collapsed, key)
    if (s.activeView[accountId] !== 'pinned-topics' && !p.pinned.includes(key) && !p.pulled.includes(key)) p.pulled.push(key)
    s.focusedColumn[accountId] = key
  })
}

/** Opens a DM conversation, also one without messages yet. */
export function openDm(accountId: string, userIds: number[]): string {
  const sorted = [...userIds].sort((a, b) => a - b)
  const key = dmKey(sorted)
  setApp((s) => {
    const sess = s.sessions[accountId]
    if (sess && !sess.dms[key]) sess.dms[key] = { userIds: sorted, maxId: 0 }
    s.activeView[accountId] = 'dm'
    s.draftOpen[accountId] = false
  })
  revealColumn(accountId, key)
  return key
}

export function focusColumn(accountId: string, key: string | null): void {
  if (useApp.getState().focusedColumn[accountId] === key) return
  setApp((s) => {
    s.focusedColumn[accountId] = key
  })
}

/** Switches the layout of all views. */
export function setLayout(layout: 'columns' | 'focus'): void {
  setApp((s) => {
    s.layout = layout
  })
}

export function setDraftOpen(accountId: string, open: boolean): void {
  setApp((s) => {
    s.draftOpen[accountId] = open
  })
}

// This module holds live state (connections, the store, the store file).
// A hot swap would leave that state split between two module copies, so a
// change to it reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload())
