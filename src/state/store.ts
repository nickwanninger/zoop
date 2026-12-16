import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import type { Chord, CommandId, KeybindProfile } from '@/lib/keybinds'
import { isMobileNow } from '@/lib/mobile'
import type { QueueStatus } from '@/zulip/event-queue'
import type {
  ChannelFolder,
  GroupSettingValue,
  Message,
  NotificationSettings,
  PermissionSettingConfig,
  RealmEmoji,
  Stream,
  Subscription,
  User,
  UserGroup,
  UserStatus,
  VisibilityPolicy,
} from '@/zulip/types'

/** The default quick reactions, by Zulip emoji name. Settings can change them. */
export const DEFAULT_QUICK_REACTIONS = ['+1', 'tada', 'heart', 'joy', 'eyes']

/** When a new message clicks: always, in the active view, or never. */
export type SoundSetting = 'all' | 'view' | 'off'
export const SOUND_SETTINGS: SoundSetting[] = ['all', 'view', 'off']

/** A signed-in identity on one Zulip server. Persisted, without the API key. */
export type Account = {
  id: string
  realmUrl: string
  email: string
  userId: number
  realmName: string
  realmIcon: string | null
}

/**
 * What the main panel shows: the topics of one channel (`stream:<id>`), the
 * direct message conversations (`dm`), conversations across channels
 * (`inbox`, `pinned-topics`, `recent`), or a message feed (`mentions`, `starred`,
 * `search:<query>`) with the conversations opened from it.
 */
export type ViewKey = `stream:${number}` | 'dm' | 'inbox' | 'pinned-topics' | 'recent' | 'mentions' | 'starred' | `search:${string}`

/** Fixed views in sidebar order. */
export const FIXED_VIEWS: ViewKey[] = ['inbox', 'pinned-topics', 'recent', 'mentions', 'starred']

/** Views that show a feed column first. */
export const isFeedView = (view: ViewKey): view is 'mentions' | 'starred' | `search:${string}` =>
  view === 'mentions' || view === 'starred' || view.startsWith('search:')

/** Views whose columns come from several channels. */
export const isCrossView = (view: ViewKey) =>
  view === 'inbox' || view === 'pinned-topics' || view === 'recent' || isFeedView(view)

export const streamView = (streamId: number): ViewKey => `stream:${streamId}`
export const viewStreamId = (view: ViewKey | null | undefined): number | null =>
  view?.startsWith('stream:') ? Number(view.slice(7)) : null

/**
 * How the user arranged the columns of one view. Persisted.
 * Lists hold column keys: topic keys or DM keys.
 */
export type ColumnPrefs = {
  /** Pinned columns in the user's order. In Pinned Topics, this only stores order. */
  pinned: string[]
  /** Columns that never show. */
  hidden: string[]
  /** Older columns that the user opened explicitly. */
  pulled: string[]
  /** Columns that show as a narrow vertical tab. */
  collapsed: string[]
}

export type ViewPrefs = Partial<Record<ViewKey, ColumnPrefs>>

export type Topic = { name: string; maxId: number }

export type TopicList = {
  /** Most recent first. */
  list: Topic[]
  loading: boolean
  /** True when events made the list unreliable, for example a topic move. */
  stale: boolean
}

export type DmConversation = { userIds: number[]; maxId: number }

export type NarrowState = {
  /** Message ids, sorted ascending. */
  ids: number[]
  foundOldest: boolean
  foundNewest: boolean
  loading: boolean
  error?: string
}

/** Live server state for one account. Not persisted: rebuilt from /register. */
export type Session = {
  status: QueueStatus | 'signed-out'
  error?: string
  userId: number
  featureLevel: number
  users: Record<number, User>
  subscriptions: Record<number, Subscription>
  /** Channels the user can see but is not subscribed to, by id. */
  otherStreams: Record<number, Stream>
  folders: ChannelFolder[]
  realmEmoji: Record<string, RealmEmoji>
  /** URL of Zulip's Unicode emoji table. */
  emojiDataUrl: string | null
  /** Message edit, delete and move rules of the organization. Null: no time limit. */
  realm: {
    allowEditing: boolean
    editLimitSeconds: number | null
    deleteLimitSeconds: number | null
    /** Time limit to move a message to another topic. Administrators and moderators have no limit. */
    moveTopicLimitSeconds: number | null
    /** Time limit to move a message to another channel. Administrators and moderators have no limit. */
    moveChannelLimitSeconds: number | null
  }
  /** The user's role in the organization. */
  role: { owner: boolean; admin: boolean; moderator: boolean; guest: boolean }
  /** User groups, system groups included, by id. */
  groups: Record<number, UserGroup>
  /** Ids of the channels that new users join. */
  defaultStreams: number[]
  /** Organization settings that channel permissions use. */
  org: OrgSettings
  /** Topic mute and follow settings, by stream id, then by topic key. */
  userTopics: Record<number, Record<string, VisibilityPolicy>>
  /** Unread stream message ids, by stream id, then by topic key. */
  unread: Record<number, Record<string, number[]>>
  /** Unread DM ids, by DM key. */
  unreadDm: Record<string, number[]>
  /** Unread messages that mention the user. */
  unreadMentions: number[]
  /** Starred message ids. */
  starred: number[]
  /** Display names of topics, by stream id, then by topic key. */
  topicNames: Record<number, Record<string, string>>
  /** True after the newest messages of all conversations loaded, for Recent. */
  recentLoaded: boolean
  /** Last active and idle times (UNIX seconds), by user id. */
  presence: Record<number, { active: number; idle: number }>
  presenceLastUpdateId: number
  /** User statuses (text and emoji), by user id. */
  userStatus: Record<number, UserStatus>
  /** Local echoes of sent messages: the temporary message id, by local id. */
  localEchoes: Record<string, number>
  /** Subscriber user ids, by stream id, for channels that were opened. */
  subscribers: Record<number, number[]>
  /** The user's notification settings. */
  settings: NotificationSettings
  /** Typing indicators by conversation and user. Times are in ms. */
  typing: Record<string, Record<number, { startedAt: number; expiresAt: number; paused: boolean }>>
  /** Server timing rules for presence and typing. */
  timing: {
    presencePingSeconds: number
    presenceOfflineSeconds: number
    typingStartedWaitMs: number
    typingStoppedWaitMs: number
    typingExpiryMs: number
  }
  topics: Record<number, TopicList>
  /** DM conversations, by DM key. */
  dms: Record<string, DmConversation>
  messages: Record<number, Message>
  narrows: Record<string, NarrowState>
}

export type MessageDensity = 'default' | 'compact' | 'bubbles'

/** Light or dark colors. System: the same as the operating system. */
export type ThemeSetting = 'system' | 'light' | 'dark'

/** A file uploaded for an unsent message. Its link goes into the message when it sends. */
export type DraftAttachment = { url: string; filename: string }

/** A quoted message in a composer. `markdown` is the quote as it goes into the message. */
export type Quote = { messageId: number; sender: string; excerpt: string; markdown: string }

/** An addon card of an unsent message: a reply, a poll, a to-do list. `kind` names its kind in the composer's addons. */
export type DraftAddon = { kind: string; state: unknown }

/** An unsent message. `topic` belongs to a draft of a new topic. `addons` are in card order. */
export type Draft = { content: string; topic?: string; attachments?: DraftAttachment[]; addons?: DraftAddon[] }

export type OrgSettings = {
  topicsPolicy: 'allow_empty_topic' | 'disable_empty_topic'
  /** -1 or null: forever. */
  retentionDays: number | null
  /** 2: Zulip Cloud Free, which has no retention settings. */
  planType: number | null
  webPublicEnabled: boolean
  /** Organization group settings, by their names without the `realm_` prefix. */
  groupSettings: Record<string, GroupSettingValue>
  /** Limits on channel setting values, by setting name. */
  channelSettingConfig: Record<string, PermissionSettingConfig>
  maxNameLength: number
  maxDescriptionLength: number
}

export type AppState = {
  /** True after the persisted state loads from disk. */
  hydrated: boolean
  accounts: Account[]
  activeAccountId: string | null
  sessions: Record<string, Session>
  /** Selected view, by account id. */
  activeView: Record<string, ViewKey | null>
  /** Column arrangement, by account id, then by view. */
  columnPrefs: Record<string, ViewPrefs>
  /** Size of text and spacing, as a factor of the default (see text-scale.ts). */
  textScale: number
  /**
   * How messages show. Compact: no profile pictures, less space between
   * messages. Bubbles: chat bubbles, the user's own on the right.
   */
  messageDensity: MessageDensity
  /** The base set of keyboard shortcuts. */
  keybindProfile: KeybindProfile
  /** Custom shortcuts by command. An empty list removes all shortcuts for the command. */
  keybindOverrides: Partial<Record<CommandId, Chord[]>>
  /** Light or dark colors (see theme.ts). */
  theme: ThemeSetting
  /** Emoji names for one-click reactions at the top of a message's menu. */
  quickReactions: string[]
  /** When a new message clicks (see sounds.ts). */
  messageSounds: SoundSetting
  /** Unsent messages, by account id, then by draft key (see drafts.ts). */
  drafts: Record<string, Record<string, Draft>>
  /** Collapsed sidebar sections, by account id. */
  collapsedSections: Record<string, string[]>
  /** Column key of the focused column, by account id. */
  focusedColumn: Record<string, string | null>
  /** True while the new-topic or new-message column shows, by account id. */
  draftOpen: Record<string, boolean>
  leftSidebarOpen: boolean
  rightSidebarOpen: boolean
  /** Columns: all columns side by side. Focus: one conversation, full width. */
  layout: 'columns' | 'focus'
  /** True while the add-organization flow shows over the signed-in app. */
  addingAccount: boolean
  paletteOpen: boolean
}

export const emptySession = (): Session => ({
  status: 'connecting',
  userId: 0,
  featureLevel: 0,
  users: {},
  subscriptions: {},
  otherStreams: {},
  folders: [],
  realmEmoji: {},
  emojiDataUrl: null,
  realm: { allowEditing: true, editLimitSeconds: null, deleteLimitSeconds: null, moveTopicLimitSeconds: null, moveChannelLimitSeconds: null },
  role: { owner: false, admin: false, moderator: false, guest: false },
  groups: {},
  defaultStreams: [],
  org: {
    topicsPolicy: 'allow_empty_topic',
    retentionDays: null,
    planType: null,
    webPublicEnabled: false,
    groupSettings: {},
    channelSettingConfig: {},
    maxNameLength: 60,
    maxDescriptionLength: 1024,
  },
  userTopics: {},
  unread: {},
  unreadDm: {},
  unreadMentions: [],
  starred: [],
  topicNames: {},
  recentLoaded: false,
  presence: {},
  presenceLastUpdateId: -1,
  userStatus: {},
  typing: {},
  subscribers: {},
  localEchoes: {},
  // Zulip's defaults, until /register sends the user's own settings.
  settings: {
    enable_desktop_notifications: true,
    enable_sounds: true,
    pm_content_in_desktop_notifications: true,
    desktop_icon_count_display: 1,
    enable_stream_desktop_notifications: false,
    enable_stream_audible_notifications: false,
    enable_followed_topic_desktop_notifications: true,
    enable_followed_topic_audible_notifications: true,
    wildcard_mentions_notify: true,
  },
  // Zulip's documented fallbacks for servers that do not send these values.
  timing: {
    presencePingSeconds: 60,
    presenceOfflineSeconds: 140,
    typingStartedWaitMs: 10_000,
    typingStoppedWaitMs: 5_000,
    typingExpiryMs: 15_000,
  },
  topics: {},
  dms: {},
  messages: {},
  narrows: {},
})

export const emptyPrefs = (): ColumnPrefs => ({ pinned: [], hidden: [], pulled: [], collapsed: [] })

export const useApp = create<AppState>()(
  immer(() => ({
    hydrated: false,
    accounts: [],
    activeAccountId: null,
    sessions: {},
    activeView: {},
    columnPrefs: {},
    drafts: {},
    textScale: 1,
    messageDensity: 'default',
    keybindProfile: 'zoop',
    keybindOverrides: {},
    theme: 'system',
    quickReactions: DEFAULT_QUICK_REACTIONS,
    messageSounds: 'view',
    collapsedSections: {},
    focusedColumn: {},
    draftOpen: {},
    leftSidebarOpen: true,
    rightSidebarOpen: false,
    layout: 'columns',
    addingAccount: false,
    paletteOpen: false,
  })),
)

export const setApp = useApp.setState

export function useActiveAccount(): Account | null {
  return useApp((s) => s.accounts.find((a) => a.id === s.activeAccountId) ?? null)
}

export function useSession(accountId: string | null | undefined): Session | undefined {
  return useApp((s) => (accountId ? s.sessions[accountId] : undefined))
}

export const topicPolicy = (session: Session | undefined, streamId: number, key: string): VisibilityPolicy =>
  session?.userTopics[streamId]?.[key] ?? 0

/** The layout in effect for an account's active view. Direct messages always use focus. */
/** The layout that shows: DMs and the mobile layout always use focus. */
export function effectiveLayout(state: AppState, accountId: string): 'columns' | 'focus' {
  return state.activeView[accountId] === 'dm' || isMobileNow() ? 'focus' : state.layout
}

/** Total unread count of one stream. Muted topics do not count. */
export function streamUnread(session: Session | undefined, streamId: number): number {
  const byTopic = session?.unread[streamId]
  if (!byTopic) return 0
  let n = 0
  for (const [key, ids] of Object.entries(byTopic)) {
    if (topicPolicy(session, streamId, key) !== 1) n += ids.length
  }
  return n
}

/** Total unread count of all DM conversations. */
export function dmUnread(session: Session | undefined): number {
  let n = 0
  for (const ids of Object.values(session?.unreadDm ?? {})) n += ids.length
  return n
}

export type PresenceState = 'active' | 'idle' | 'offline'

/** A user's presence now, from their last active and idle times. */
export function presenceOf(session: Session | undefined, userId: number): PresenceState {
  const p = session?.presence[userId]
  if (!p) return 'offline'
  const cutoff = Date.now() / 1000 - (session?.timing.presenceOfflineSeconds ?? 140)
  if (p.active >= cutoff) return 'active'
  if (p.idle >= cutoff) return 'idle'
  return 'offline'
}

/** Display name of a topic. Falls back to its key, which is lower case. */
export const topicName = (session: Session | undefined, streamId: number, key: string): string =>
  session?.topicNames[streamId]?.[key] ?? key

/** Display name of a DM conversation. */
export function dmTitle(session: Session | undefined, userIds: number[]): string {
  if (userIds.length === 0) {
    const self = session?.users[session.userId]
    return self ? `${self.full_name} (you)` : 'You'
  }
  return userIds.map((id) => session?.users[id]?.full_name ?? `User ${id}`).join(', ')
}

// This module holds live state (connections, the store, the store file).
// A hot swap would leave that state split between two module copies, so a
// change to it reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload())
