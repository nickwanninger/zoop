import { platform } from '@/platform'
import {
  AtSign,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronsLeft,
  Code,
  Copy,
  EyeOff,
  ExternalLink,
  FolderInput,
  Link,
  ListChecks,
  MailOpen,
  MessageSquare,
  Pencil,
  Pin,
  Quote,
  SmilePlus,
  Star,
  Trash2,
  Settings,
  Type,
  UserRound,
  VolumeX,
} from 'lucide-react'
import { toast } from 'sonner'
import { ui } from '@/components/dialogs/ui'
import { openPanel } from '@/components/panels/panel-store'
import { focusColumnComposer } from '@/lib/column-focus'
import { insertIntoComposer, quoteIntoComposer } from '@/lib/composer-registry'
import { keybindHint } from '@/lib/keybinds'
import {
  clientFor,
  focusColumn,
  hideColumn,
  openDm,
  pinColumn,
  revealColumn,
  selectView,
  setCollapsed,
  unpinColumn,
} from '@/state/actions'
import {
  canDelete,
  canEdit,
  deleteMessage,
  deleteMessages,
  getRawContent,
  isResolved,
  markRead,
  markUnreadFrom,
  messageLink,
  moveMessages,
  moveTopic,
  quoteOf,
  renameTopic,
  setTopicVisibility,
  toggleReaction,
  toggleResolved,
  toggleStar,
} from '@/state/message-ops'
import { convKeyOfMessage, dmKey, dmParticipants, narrowKey, topicKey } from '@/state/narrow'
import { startEdit } from '@/lib/message-edit'
import { startSelect, stopSelect } from '@/lib/message-select'
import { canMoveInChannel, canMoveOutOfChannel, inMoveLimit } from '@/state/permissions'
import { effectiveLayout, isCrossView, streamView, topicPolicy, useApp } from '@/state/store'
import { defineAction, type Action, type Target, type TargetKind, type TargetOf } from './types'

const session = (accountId: string) => useApp.getState().sessions[accountId]

async function copy(text: string, what: string) {
  await navigator.clipboard.writeText(text)
  toast.success(`Copied ${what}`)
}

/**
 * Quotes a message, or `part` of its text, in the composer of its
 * conversation, with a reply field under the quote.
 */
export async function quoteAndReply(t: TargetOf<'message'>, part?: string): Promise<void> {
  const key = columnKeyOf(t.accountId, t)
  const quote = await quoteOf(t.accountId, t.message, part)
  revealColumn(t.accountId, key)
  // The column can be collapsed or new; its composer exists after a render.
  // The composer then puts the caret in the reply field of the quote.
  requestAnimationFrame(() => {
    focusColumnComposer(key)
    quoteIntoComposer(key, quote)
  })
}

/** Runs an action and reports a failure as a toast. */
export async function runAction<K extends TargetKind>(action: Action<K>, target: TargetOf<K>): Promise<void> {
  try {
    await action.run(target)
  } catch (err) {
    toast.error('Action failed', { description: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * The column of a message's conversation in the active view. When the
 * active view cannot show that conversation, the conversation's own view
 * opens.
 */
function columnKeyOf(accountId: string, t: TargetOf<'message'>): string {
  const m = t.message
  const state = useApp.getState()
  const selfId = session(accountId)?.userId ?? 0
  const view = state.activeView[accountId]
  if (view && isCrossView(view)) return convKeyOfMessage(m, selfId)
  if (m.type === 'stream' && m.stream_id !== undefined) {
    if (view !== streamView(m.stream_id)) selectView(accountId, streamView(m.stream_id))
    return topicKey(m.subject)
  }
  if (view !== 'dm') selectView(accountId, 'dm')
  return dmKey(dmParticipants(m, selfId))
}

/** The stream and topic of a stream column, or null for a DM column. */
function streamTopic(t: TargetOf<'column'>): { streamId: number; topic: string } | null {
  const n = t.entry.narrow
  return n.kind === 'stream' && n.topic !== undefined ? { streamId: n.streamId, topic: n.topic } : null
}

// --- Message -------------------------------------------------------------------

const messageActions = [
  defineAction({
    id: 'message.react',
    kind: 'message',
    label: 'Add reaction…',
    icon: SmilePlus,
    run: async (t) => {
      const emoji = await ui.pickEmoji(t.accountId)
      if (emoji) await toggleReaction(t.accountId, t.message, emoji)
    },
  }),
  defineAction({
    id: 'message.quote',
    kind: 'message',
    label: 'Quote and reply',
    icon: Quote,
    menuKey: 'r',
    run: async (t) => {
      await quoteAndReply(t)
    },
  }),
  defineAction({
    id: 'message.edit',
    kind: 'message',
    label: 'Edit',
    icon: Pencil,
    when: (t) => canEdit(t.message, t.accountId),
    // The message turns into an editor in place.
    run: (t) => startEdit({ accountId: t.accountId, messageId: t.message.id, narrowKey: narrowKey(t.spec) }),
  }),
  defineAction({
    id: 'message.star',
    kind: 'message',
    label: (t) => (t.message.flags.includes('starred') ? 'Unstar' : 'Star'),
    icon: Star,
    run: (t) => toggleStar(t.accountId, t.message).then(() => {}),
  }),
  defineAction({
    id: 'message.unread',
    kind: 'message',
    label: 'Mark as unread from here',
    icon: MailOpen,
    run: (t) => markUnreadFrom(t.accountId, t.spec, t.message),
  }),
  defineAction({
    id: 'message.copy-link',
    kind: 'message',
    label: 'Copy link to message',
    icon: Link,
    run: (t) => copy(messageLink(t.accountId, t.message), 'link'),
  }),
  defineAction({
    id: 'message.copy-source',
    kind: 'message',
    label: 'Copy Markdown',
    icon: Code,
    menuKey: 'c',
    run: async (t) => copy(await getRawContent(t.accountId, t.message.id), 'Markdown'),
  }),
  defineAction({
    id: 'message.select',
    kind: 'message',
    label: 'Select messages',
    icon: ListChecks,
    menuKey: 's',
    // A feed column has no composer to show the selection's actions.
    when: (t) => t.spec.kind !== 'feed',
    run: (t) => startSelect(t.accountId, narrowKey(t.spec), t.message.id),
  }),
  defineAction({
    id: 'message.delete',
    kind: 'message',
    label: 'Delete message',
    icon: Trash2,
    destructive: true,
    when: (t) => canDelete(t.message, t.accountId),
    run: async (t) => {
      const ok = await ui.confirm({
        title: 'Delete this message?',
        description: 'Everyone loses access to it. You cannot undo this.',
        confirmLabel: 'Delete',
        destructive: true,
      })
      if (ok) await deleteMessage(t.accountId, t.message.id)
    },
  }),
]

// --- Selected messages -----------------------------------------------------------

/** The channel of the messages, when all are in one channel. */
function channelOf(t: TargetOf<'messages'>): number | null {
  const ids = new Set(t.messages.map((m) => (m.type === 'stream' ? m.stream_id : undefined)))
  const [id] = ids
  return ids.size === 1 && id !== undefined ? id : null
}

const selectionMessageActions = [
  defineAction({
    id: 'messages.move',
    kind: 'messages',
    label: 'Move…',
    icon: FolderInput,
    when: (t) => {
      const s = session(t.accountId)
      const streamId = channelOf(t)
      const sub = streamId === null ? undefined : s?.subscriptions[streamId]
      return !!s && !!sub && (canMoveInChannel(s, sub) || canMoveOutOfChannel(s, sub))
    },
    run: async (t) => {
      const s = session(t.accountId)!
      const streamId = channelOf(t)!
      const sub = s.subscriptions[streamId]
      const others = canMoveOutOfChannel(s, sub) && t.messages.every((m) => inMoveLimit(s, m.timestamp, true))
      const n = t.messages.length
      const to = await ui.moveTopic(t.accountId, streamId, t.messages[0].subject, {
        title: n === 1 ? 'Move message' : `Move ${n} messages`,
        description: 'The selected messages move. The other messages of the topic stay.',
        channels: others ? undefined : [streamId],
      })
      if (!to || (to.streamId === streamId && t.messages.every((m) => m.subject === to.topic))) return
      const toChannel = to.streamId !== streamId
      const old = t.messages.filter((m) => !inMoveLimit(s, m.timestamp, toChannel))
      if (old.length) throw new Error(`${old.length} of the messages are too old to move.`)
      const moved = await moveMessages(t.accountId, t.messages, to)
      stopSelect()
      toast.success(moved === 1 ? 'Moved 1 message' : `Moved ${moved} messages`)
    },
  }),
  defineAction({
    id: 'messages.delete',
    kind: 'messages',
    label: 'Delete…',
    icon: Trash2,
    destructive: true,
    when: (t) => t.messages.length > 0 && t.messages.every((m) => canDelete(m, t.accountId)),
    run: async (t) => {
      const n = t.messages.length
      const ok = await ui.confirm({
        title: n === 1 ? 'Delete this message?' : `Delete ${n} messages?`,
        description: 'Everyone loses access to them. You cannot undo this.',
        confirmLabel: 'Delete',
        destructive: true,
      })
      if (!ok) return
      await deleteMessages(
        t.accountId,
        t.messages.map((m) => m.id),
      )
      stopSelect()
      toast.success(n === 1 ? 'Deleted 1 message' : `Deleted ${n} messages`)
    },
  }),
]

// --- Column (topic or DM conversation) ------------------------------------------------

const columnActions = [
  defineAction({
    id: 'column.read',
    kind: 'column',
    label: 'Mark as read',
    icon: CheckCheck,
    when: (t) => t.entry.unread > 0,
    run: async (t) => {
      const s = session(t.accountId)
      const n = t.entry.narrow
      const ids =
        n.kind === 'dm'
          ? s?.unreadDm[dmKey(n.userIds)]
          : n.kind === 'stream' && n.topic !== undefined
            ? s?.unread[n.streamId]?.[topicKey(n.topic)]
            : undefined
      if (ids?.length) await markRead(t.accountId, ids)
    },
  }),
  defineAction({
    id: 'column.rename',
    kind: 'column',
    label: 'Rename topic…',
    icon: Type,
    when: (t) => streamTopic(t) !== null,
    run: async (t) => {
      const st = streamTopic(t)!
      const name = await ui.prompt({ title: 'Rename topic', initial: st.topic, submitLabel: 'Rename' })
      if (name !== null && name.trim() && name !== st.topic) {
        await renameTopic(t.accountId, st.streamId, st.topic, name.trim())
      }
    },
  }),
  defineAction({
    id: 'column.resolve',
    kind: 'column',
    label: (t) => (isResolved(t.entry.title) ? 'Mark as unresolved' : 'Mark as resolved'),
    icon: Check,
    when: (t) => streamTopic(t) !== null,
    run: (t) => {
      const st = streamTopic(t)!
      return toggleResolved(t.accountId, st.streamId, st.topic)
    },
  }),
  defineAction({
    id: 'column.move',
    kind: 'column',
    label: 'Move topic…',
    icon: FolderInput,
    when: (t) => streamTopic(t) !== null,
    run: async (t) => {
      const st = streamTopic(t)!
      const to = await ui.moveTopic(t.accountId, st.streamId, st.topic)
      if (to) await moveTopic(t.accountId, st.streamId, st.topic, to)
    },
  }),
  defineAction({
    id: 'column.follow',
    kind: 'column',
    label: (t) => {
      const st = streamTopic(t)!
      return topicPolicy(session(t.accountId), st.streamId, topicKey(st.topic)) === 3 ? 'Unfollow topic' : 'Follow topic'
    },
    icon: Bell,
    when: (t) => streamTopic(t) !== null,
    run: (t) => {
      const st = streamTopic(t)!
      const followed = topicPolicy(session(t.accountId), st.streamId, topicKey(st.topic)) === 3
      return setTopicVisibility(t.accountId, st.streamId, st.topic, followed ? 0 : 3).then(() => {})
    },
  }),
  defineAction({
    id: 'column.mute',
    kind: 'column',
    label: (t) => {
      const st = streamTopic(t)!
      return topicPolicy(session(t.accountId), st.streamId, topicKey(st.topic)) === 1 ? 'Unmute topic' : 'Mute topic'
    },
    icon: BellOff,
    keybind: 'column.mute',
    when: (t) => streamTopic(t) !== null,
    run: (t) => {
      const st = streamTopic(t)!
      const muted = topicPolicy(session(t.accountId), st.streamId, topicKey(st.topic)) === 1
      return setTopicVisibility(t.accountId, st.streamId, st.topic, muted ? 0 : 1).then(() => {})
    },
  }),
  defineAction({
    id: 'column.pin',
    kind: 'column',
    label: (t) => (t.entry.pinned ? 'Unpin column' : 'Pin column'),
    icon: Pin,
    when: (t) => t.entry.narrow.kind !== 'feed',
    run: (t) => (t.entry.pinned ? unpinColumn(t.accountId, t.entry.key) : pinColumn(t.accountId, t.entry.key)),
  }),
  defineAction({
    id: 'column.collapse',
    kind: 'column',
    label: (t) => (t.entry.collapsed ? 'Expand column' : 'Collapse column'),
    icon: ChevronsLeft,
    keybind: 'column.collapse',
    // Focus layout shows one conversation: nothing to collapse or hide.
    when: (t) => t.entry.narrow.kind !== 'feed' && effectiveLayout(useApp.getState(), t.accountId) === 'columns',
    run: (t) => setCollapsed(t.accountId, t.entry.key, !t.entry.collapsed),
  }),
  defineAction({
    id: 'column.hide',
    kind: 'column',
    label: 'Hide column',
    icon: EyeOff,
    // Focus layout shows one conversation: nothing to collapse or hide.
    when: (t) => t.entry.narrow.kind !== 'feed' && effectiveLayout(useApp.getState(), t.accountId) === 'columns',
    run: (t) => hideColumn(t.accountId, t.entry.key),
  }),
]

// --- Channel ---------------------------------------------------------------------

const subOf = (t: TargetOf<'channel'>) => session(t.accountId)?.subscriptions[t.streamId]

const channelActions = [
  defineAction({
    id: 'channel.settings',
    kind: 'channel',
    label: 'Channel settings…',
    icon: Settings,
    run: (t) => openPanel({ kind: 'channel', accountId: t.accountId, streamId: t.streamId }),
  }),
  defineAction({
    id: 'channel.read',
    kind: 'channel',
    label: 'Mark channel as read',
    icon: CheckCheck,
    run: async (t) => {
      const ids = Object.values(session(t.accountId)?.unread[t.streamId] ?? {}).flat()
      if (ids.length) await markRead(t.accountId, ids)
    },
  }),
  defineAction({
    id: 'channel.pin',
    kind: 'channel',
    label: (t) => (subOf(t)?.pin_to_top ? 'Unpin channel' : 'Pin channel to top'),
    icon: Pin,
    run: (t) => clientFor(t.accountId)!.setSubscriptionProperty(t.streamId, 'pin_to_top', !subOf(t)?.pin_to_top).then(() => {}),
  }),
  defineAction({
    id: 'channel.mute',
    kind: 'channel',
    label: (t) => (subOf(t)?.is_muted ? 'Unmute channel' : 'Mute channel'),
    icon: VolumeX,
    run: (t) => clientFor(t.accountId)!.setSubscriptionProperty(t.streamId, 'is_muted', !subOf(t)?.is_muted).then(() => {}),
  }),
  defineAction({
    id: 'channel.web',
    kind: 'channel',
    label: 'Open in web app',
    icon: ExternalLink,
    run: (t) => {
      const realmUrl = useApp.getState().accounts.find((a) => a.id === t.accountId)?.realmUrl
      if (realmUrl) platform.openUrl(`${realmUrl}/#narrow/channel/${t.streamId}`)
    },
  }),
]

// --- User --------------------------------------------------------------------------

const userActions = [
  defineAction({
    id: 'user.profile',
    kind: 'user',
    label: 'View profile',
    icon: UserRound,
    run: (t) => openPanel({ kind: 'user', accountId: t.accountId, userId: t.userId }),
  }),
  defineAction({
    id: 'user.dm',
    kind: 'user',
    label: 'Send direct message',
    icon: MessageSquare,
    when: (t) => t.userId !== session(t.accountId)?.userId,
    run: (t) => {
      const key = openDm(t.accountId, [t.userId])
      requestAnimationFrame(() => focusColumnComposer(key))
    },
  }),
  defineAction({
    id: 'user.mention',
    kind: 'user',
    label: 'Mention in focused column',
    icon: AtSign,
    when: (t) => !!useApp.getState().focusedColumn[t.accountId],
    run: (t) => {
      const key = useApp.getState().focusedColumn[t.accountId]!
      const name = session(t.accountId)?.users[t.userId]?.full_name
      if (name && insertIntoComposer(key, `@**${name}** `)) {
        focusColumn(t.accountId, key)
        focusColumnComposer(key)
      }
    },
  }),
  defineAction({
    id: 'user.copy-email',
    kind: 'user',
    label: 'Copy email address',
    icon: Copy,
    run: (t) => copy(session(t.accountId)?.users[t.userId]?.email ?? '', 'email address'),
  }),
]

// --- Link and selection ------------------------------------------------------------

const linkActions = [
  defineAction({ id: 'link.open', kind: 'link', label: 'Open link', icon: ExternalLink, run: (t) => platform.openUrl(t.href) }),
  defineAction({ id: 'link.copy', kind: 'link', label: 'Copy link', icon: Link, run: (t) => copy(t.href, 'link') }),
]

const selectionActions = [
  defineAction({ id: 'selection.copy', kind: 'selection', label: 'Copy', icon: Copy, shortcut: '⌘C', run: (t) => copy(t.text, 'text') }),
]

const ALL: Action[] = [
  ...selectionActions,
  ...linkActions,
  ...messageActions,
  ...selectionMessageActions,
  ...columnActions,
  ...channelActions,
  ...userActions,
] as Action[]

/** The actions that apply to a target, in menu order. */
export function actionsFor(target: Target): Action[] {
  return ALL.filter((a) => a.kind === target.kind && (!a.when || (a.when as (t: Target) => boolean)(target)))
}

/** Plain label lookup for a target and action. */
export function labelFor(a: Action, t: Target): string {
  return typeof a.label === 'function' ? (a.label as (t: Target) => string)(t) : a.label
}

/** The shortcut hint of an action, if it has a key. */
export function shortcutFor(a: Action): string | undefined {
  return a.shortcut ?? (a.keybind && keybindHint(a.keybind))
}
