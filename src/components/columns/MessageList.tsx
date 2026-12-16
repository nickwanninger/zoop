import { ArrowDown, Loader2, MoreHorizontal, Quote, SmilePlus, Star } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { UserAvatar } from '@/components/shell/Identity'
import { StatusEmoji } from '@/components/shell/Presence'
import { formatDay, formatTime, sameDay } from '@/lib/format'
import { AUTH_SRC_ATTR, sanitizeServerHtml } from '@/lib/html'
import { openImageFromClick } from '@/lib/image-viewer'
import { useMessageEdit } from '@/lib/message-edit'
import { pruneSelect, toggleSelect, useMessageSelect } from '@/lib/message-select'
import { MessageEditor } from './MessageEditor'
import { MessageWidget } from './MessageWidget'
import { openExternalLink } from '@/lib/links'
import { openZulipTarget } from '@/lib/zulip-links'
import { cn } from '@/lib/utils'
import { hasWidget } from '@/lib/widgets'
import { actionsFor, runAction } from '@/actions/registry'
import type { Target } from '@/actions/types'
import { openMenu } from '@/components/ContextMenuHost'
import { openPanel } from '@/components/panels/panel-store'
import { clientFor } from '@/state/actions'
import { glyphForCode } from '@/state/emoji'
import { toggleReaction } from '@/state/message-ops'
import { convKeyOfMessage, dmParticipants, parseNarrowKey } from '@/state/narrow'
import { dmTitle, useApp } from '@/state/store'
import type { NarrowState } from '@/state/store'
import type { Message, Reaction, User } from '@/zulip/types'

/** Messages from one sender within this window share one header. */
const GROUP_WINDOW_S = 5 * 60
/** Distance from the top, in pixels, that starts a load of older messages. */
const LOAD_OLDER_THRESHOLD = 300
/** Distance from the bottom, in pixels, that still counts as "at the bottom". */
const STICK_THRESHOLD = 48
/** How long after user input a scroll event counts as the user's scroll. */
const USER_SCROLL_WINDOW_MS = 1000
/** Distance from the bottom, as a part of the viewport height, that shows the scroll-to-bottom button. */
const AWAY_FRACTION = 1 / 3
/** Classes of a selected message row: a tint and a bar on the left edge. */
const SELECTED_ROW = 'bg-sky-500/10 shadow-[inset_3px_0_0_var(--color-sky-500)] hover:bg-sky-500/15'

type Props = {
  accountId: string
  /** Key of the narrow that the list shows; message actions use it. */
  narrowKey: string
  realmUrl: string
  selfId: number
  narrow: NarrowState | undefined
  messages: Record<number, Message>
  users: Record<number, User>
  onLoadOlder: () => void
  /**
   * Feed mode: messages from many conversations. A header names each
   * conversation and opens it; `highlight` shows search matches.
   */
  feed?: { highlight: boolean; onOpen: (convKey: string) => void }
  /** Classes for the content box, such as side padding that centers it. */
  contentClassName?: string
  /** Typing row above the composer, over the faded messages. */
  typingIndicators?: ReactNode
}

export function MessageList(props: Props) {
  const { narrow, messages, users, realmUrl, onLoadOlder, selfId, typingIndicators } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const bubbles = useApp((s) => s.messageDensity === 'bubbles')

  // The user's own bubbles share one gradient the height of the list, as in
  // iMessage: each shows the part where it is, lighter at the top. CSS
  // `background-attachment: fixed` would do it, but iOS ignores it: the list
  // gives each bubble its place instead (--bubble-y; see .bubble-own).
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!bubbles || !el || !content) return
    let frame = 0
    const update = () => {
      frame = 0
      const view = el.getBoundingClientRect()
      el.style.setProperty('--view-h', `${view.height}px`)
      for (const b of content.querySelectorAll<HTMLElement>('.bubble-own')) {
        b.style.setProperty('--bubble-y', `${b.getBoundingClientRect().top - view.top}px`)
      }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    schedule()
    el.addEventListener('scroll', schedule, { passive: true })
    // New messages and loaded images change the content's height.
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    observer.observe(content)
    // A new row of the same height changes no size: the server's copy of a
    // sent message replaces its local echo.
    const mutations = new MutationObserver(schedule)
    mutations.observe(content, { childList: true, subtree: true })
    // An arriving message is measured while it slides; measure it again in place.
    content.addEventListener('animationend', schedule)
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', schedule)
      observer.disconnect()
      mutations.disconnect()
      content.removeEventListener('animationend', schedule)
    }
  }, [bubbles])
  const items = useMemo(() => (narrow?.ids ?? []).map((id) => messages[id]).filter(Boolean), [narrow?.ids, messages])

  // The selected messages, while this column has the selection.
  const selected = useMessageSelect((s) =>
    s.current?.accountId === props.accountId && s.current.narrowKey === props.narrowKey ? s.current.ids : null,
  )
  const selecting = selected !== null
  // Messages that leave the column, for example after a move, leave the selection.
  useEffect(() => {
    if (selecting) pruneSelect(new Set(narrow?.ids ?? []))
  }, [selecting, narrow?.ids])

  /** While selecting, a click on a message selects it; Shift selects the messages between. */
  const onSelectClick = (e: React.MouseEvent) => {
    if (!selecting) return
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-ctx="message"]')
    if (!row || !e.currentTarget.contains(row)) return
    e.preventDefault()
    e.stopPropagation()
    toggleSelect(Number(row.dataset.messageId), e.shiftKey ? (narrow?.ids ?? []) : undefined)
  }

  // The newest message when the list first loaded. Newer messages arrived
  // while it was open, and slide in; the first load and older messages do not.
  const [baseline, setBaseline] = useState<number | null>(null)
  if (baseline === null && narrow && !narrow.loading) setBaseline(items.at(-1)?.id ?? 0)

  // Scroll state lives in refs: it changes on each scroll event and must not
  // cause renders.
  //
  // `stuck` is the user's intent to follow the newest message. Only the user
  // unsticks the column, by scrolling away; scroll events from layout changes
  // (images, embeds, reactions) do not. While stuck, any growth of the content
  // or shrink of the viewport scrolls to the bottom again.
  const stuck = useRef(true)
  const userScrollAt = useRef(0)
  const prev = useRef<{ first?: number; last?: number; height: number }>({ height: 0 })
  const [newCount, setNewCount] = useState(0)
  // Shows the scroll-to-bottom button; set only when it changes.
  const [away, setAway] = useState(false)

  const pinToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stuck.current) el.scrollTop = el.scrollHeight
  }, [])

  const toBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    stuck.current = true
    setNewCount(0)
  }, [])

  /** Marks that the user is about to scroll: wheel, touch, keys, or the scrollbar. */
  const noteUserScroll = useCallback(() => {
    userScrollAt.current = Date.now()
  }, [])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const atBottom = distance < STICK_THRESHOLD
    setAway(distance > el.clientHeight * AWAY_FRACTION)
    if (atBottom) {
      stuck.current = true
      setNewCount(0)
    } else if (Date.now() - userScrollAt.current < USER_SCROLL_WINDOW_MS) {
      stuck.current = false
    }
    if (el.scrollTop < LOAD_OLDER_THRESHOLD && narrow && !narrow.loading && !narrow.foundOldest) onLoadOlder()
  }, [narrow, onLoadOlder])

  // Before paint: keep the reading position, or follow the bottom.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const first = items[0]?.id
    const last = items.at(-1)?.id
    const p = prev.current

    const prepended = p.first !== undefined && first !== undefined && first < p.first
    const appended = p.last === undefined ? [] : items.filter((m) => m.id > p.last!)
    const ownMessage = appended.some((m) => m.sender_id === selfId)

    if (stuck.current || ownMessage) {
      el.scrollTop = el.scrollHeight
      stuck.current = true
    } else if (prepended) {
      el.scrollTop += el.scrollHeight - p.height
    }
    if (!stuck.current && appended.length) setNewCount((n) => n + appended.length)

    prev.current = { first, last, height: el.scrollHeight }
  }, [items, selfId])

  // A stuck column follows the bottom when the content grows (images,
  // embeds, reactions) and when the viewport shrinks (a taller composer).
  // Image loads re-pin too, as they can finish between frames.
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) return
    const observer = new ResizeObserver(() => {
      pinToBottom()
      prev.current.height = el.scrollHeight
    })
    observer.observe(content)
    observer.observe(el)
    // `load` does not bubble; the capture phase sees it for every image.
    el.addEventListener('load', pinToBottom, true)
    return () => {
      observer.disconnect()
      el.removeEventListener('load', pinToBottom, true)
    }
  }, [pinToBottom])

  // A first page that is shorter than the column loads more at once.
  useEffect(() => {
    const el = scrollRef.current
    if (el && narrow?.foundNewest && !narrow.loading && !narrow.foundOldest && el.scrollHeight <= el.clientHeight) {
      onLoadOlder()
    }
  }, [narrow, onLoadOlder])

  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', typingIndicators && '[--typing-row-height:1.75rem]')}>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onWheel={noteUserScroll}
        onTouchMove={noteUserScroll}
        onKeyDown={noteUserScroll}
        onPointerDown={(e) => {
          // A press on the scrollbar, which lies right of the content box.
          if (e.nativeEvent.offsetX > e.currentTarget.clientWidth) noteUserScroll()
        }}
        onClickCapture={onSelectClick}
        // Shift-click selects messages, not text.
        onMouseDown={(e) => selecting && e.shiftKey && e.preventDefault()}
        onClick={(e) => openImageFromClick(e, props.accountId, realmUrl) || openZulipTarget(e, props.accountId, realmUrl) || openExternalLink(e)}
        className={cn(
          'min-h-0 flex-1 overflow-x-hidden overflow-y-auto',
          typingIndicators && 'message-list-fade',
          selecting && 'cursor-default select-none',
        )}
      >
        <div
          ref={contentRef}
          className={cn('flex flex-col pb-[calc(1.25rem_+_var(--typing-row-height,0px))]', props.contentClassName)}
        >
          {narrow?.foundOldest && items.length > 0 && (
            <div className="px-4 pt-6 pb-2 text-center text-xs text-muted-foreground">Start of conversation</div>
          )}
          {narrow?.loading && (
            <div className="flex justify-center py-4 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
            </div>
          )}
          {narrow?.error && <div className="px-4 py-3 text-destructive">{narrow.error}</div>}
          {narrow && !narrow.loading && items.length === 0 && !narrow.error && (
            <div className="px-4 py-10 text-center text-muted-foreground">No messages yet.</div>
          )}

          {items.map((m, i) => {
            const before = items[i - 1]
            const newDay = !before || !sameDay(before.timestamp, m.timestamp)
            const conv = props.feed ? convKeyOfMessage(m, selfId) : ''
            const newConv = !!props.feed && (!before || newDay || convKeyOfMessage(before, selfId) !== conv)
            const grouped = !!before && joinsGroup(before, m, !!props.feed, selfId)
            // The next message continues this one's group: bubbles use it for their shape and time.
            const continued = i + 1 < items.length && joinsGroup(m, items[i + 1], !!props.feed, selfId)
            return (
              <div key={m.id}>
                {newDay && <DayDivider timestamp={m.timestamp} />}
                {newConv && (
                  <ConversationHeader accountId={props.accountId} message={m} onOpen={() => props.feed!.onOpen(conv)} />
                )}
                <MessageRow
                  accountId={props.accountId}
                  narrowKey={props.narrowKey}
                  message={m}
                  sender={users[m.sender_id]}
                  grouped={grouped}
                  continued={continued}
                  // The user's own message slides in as its local echo; the server's copy replaces it in place.
                  arriving={baseline !== null && m.id > baseline && (!!m.local_echo || m.sender_id !== selfId)}
                  realmUrl={realmUrl}
                  highlight={props.feed?.highlight ?? false}
                  selection={!selecting ? 'off' : selected.includes(m.id) ? 'selected' : 'on'}
                />
              </div>
            )
          })}
        </div>
      </div>

      {typingIndicators && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[var(--typing-row-height)]">
          {typingIndicators}
        </div>
      )}
      {(away || newCount > 0) && (
        <button
          onClick={toBottom}
          aria-label="Scroll to the newest message"
          title="Scroll to the newest message"
          className={cn(
            'absolute bottom-[calc(0.75rem_+_var(--typing-row-height,0px))] left-1/2 flex h-8 -translate-x-1/2 items-center justify-center gap-1.5 rounded-full border bg-popover text-xs font-medium text-muted-foreground shadow-lg duration-200 animate-in fade-in-0 slide-in-from-bottom-3 hover:bg-accent hover:text-foreground',
            newCount > 0 ? 'px-3 text-foreground' : 'w-8',
          )}
        >
          <ArrowDown className="size-4" />
          {newCount > 0 && `${newCount} new`}
        </button>
      )}
    </div>
  )
}

/** Names the conversation of the messages below it, in a feed. A click opens it. */
function ConversationHeader(props: { accountId: string; message: Message; onOpen: () => void }) {
  const m = props.message
  const sub = useApp((s) => (m.stream_id === undefined ? undefined : s.sessions[props.accountId]?.subscriptions[m.stream_id]))
  const session = useApp((s) => s.sessions[props.accountId])
  const label =
    m.type === 'stream'
      ? null
      : `Direct message with ${dmTitle(session, dmParticipants(m, session?.userId ?? 0))}`
  return (
    <button
      onClick={props.onOpen}
      title="Open this conversation as a column"
      className="mx-3 mt-3 mb-0.5 flex w-[calc(100%-1.5rem)] min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left text-[0.75rem] text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
    >
      {label ?? (
        <>
          <span className="shrink-0 font-medium" style={{ color: sub?.color }}>
            #
          </span>
          <span className="shrink-0 font-medium">{sub?.name}</span>
          <span className="shrink-0">›</span>
          <span className={cn('truncate', m.subject === '' && 'italic')}>{m.subject || 'general chat'}</span>
        </>
      )}
    </button>
  )
}

/**
 * A color for a person's name, the same each time: hues spread by the
 * golden angle, so that near user ids differ, at one lightness that reads
 * on the theme's background (--name-lightness).
 */
function nameColor(userId: number): string {
  return `oklch(var(--name-lightness) 0.11 ${(userId * 137.508) % 360})`
}

/**
 * True when `m` joins the group of `before`, the message above it: the same
 * sender, the same day, within GROUP_WINDOW_S, and in a feed, the same
 * conversation.
 */
function joinsGroup(before: Message, m: Message, feed: boolean, selfId: number): boolean {
  return (
    sameDay(before.timestamp, m.timestamp) &&
    (!feed || convKeyOfMessage(before, selfId) === convKeyOfMessage(m, selfId)) &&
    before.sender_id === m.sender_id &&
    m.timestamp - before.timestamp < GROUP_WINDOW_S
  )
}

function DayDivider({ timestamp }: { timestamp: number }) {
  return (
    <div className="flex items-center gap-3 px-4 pt-4 pb-1 max-md:px-1.5">
      <div className="h-px flex-1 bg-border" />
      <span className="text-[0.6875rem] font-medium text-muted-foreground">{formatDay(timestamp)}</span>
      <div className="h-px flex-1 bg-border" />
    </div>
  )
}

const MessageRow = memo(function MessageRow(props: {
  accountId: string
  narrowKey: string
  message: Message
  sender: User | undefined
  grouped: boolean
  /** The next message is in the same group. */
  continued: boolean
  /** The message arrived while the list was open: it slides in. */
  arriving: boolean
  realmUrl: string
  /** Shows the server's search highlights, when the message has them. */
  highlight: boolean
  /** Whether the column selects messages, and whether this one is selected. */
  selection: 'off' | 'on' | 'selected'
}) {
  const { message: m, sender, grouped, continued, realmUrl, accountId } = props
  const source = props.highlight ? (m.match_content ?? m.content) : m.content
  const html = useMemo(() => sanitizeServerHtml(source, realmUrl), [source, realmUrl])
  const contentRef = useRef<HTMLDivElement>(null)
  const avatar = sender?.avatar_url ?? m.avatar_url
  const avatarUrl = avatar ? new URL(avatar, realmUrl).toString() : null
  const name = sender?.full_name ?? m.sender_full_name
  const starred = m.flags.includes('starred')
  const density = useApp((s) => s.messageDensity)
  const compact = density === 'compact'
  const own = useApp((s) => s.sessions[accountId]?.userId === m.sender_id)
  const editing = useMessageEdit(
    (s) => s.current?.accountId === accountId && s.current.messageId === m.id && s.current.narrowKey === props.narrowKey,
  )

  // Uploaded images need the account's credentials.
  useEffect(() => {
    const client = clientFor(accountId)
    if (!client || !contentRef.current) return
    for (const img of contentRef.current.querySelectorAll<HTMLImageElement>(`img[${AUTH_SRC_ATTR}]`)) {
      client
        .loadAuthenticated(img.getAttribute(AUTH_SRC_ATTR)!)
        .then((blobUrl) => {
          img.src = blobUrl
        })
        .catch(() => img.classList.add('zoop-image-failed'))
    }
    // After an edit, the content shows again and its images load again.
  }, [html, accountId, editing])

  const content = <div ref={contentRef} className="zulip-content" dangerouslySetInnerHTML={{ __html: html }} />
  const body = editing ? (
    <MessageEditor accountId={accountId} message={m} />
  ) : hasWidget(m) ? (
    <MessageWidget accountId={accountId} message={m} fallback={content} />
  ) : (
    content
  )
  const reactions = m.reactions.length > 0 && <Reactions accountId={accountId} message={m} realmUrl={realmUrl} />
  const toolbar = !m.local_echo && !editing && props.selection === 'off' && (
    <HoverToolbar accountId={accountId} message={m} narrowKey={props.narrowKey} side={density === 'bubbles' && own ? 'left' : 'right'} />
  )
  const rowProps = {
    // A local echo has no server id yet, so it offers no actions.
    'data-ctx': m.local_echo ? undefined : 'message',
    'data-message-id': m.id,
    'data-narrow-key': props.narrowKey,
  }

  if (density === 'bubbles') {
    return (
      <div
        {...rowProps}
        title={m.local_echo ? 'Sending…' : continued ? formatTime(m.timestamp) : undefined}
        className={cn(
          'group/msg relative flex gap-2 px-3 max-md:px-1.5',
          props.arriving && 'message-in',
          own ? 'justify-end' : 'justify-start',
          grouped ? 'pt-0.5' : 'pt-2.5',
          m.local_echo && 'opacity-60',
          props.selection === 'selected' && SELECTED_ROW,
        )}
      >
        {/* Others' messages: the avatar once per group, as in group chats. */}
        {!own && (
          <div className="w-7 shrink-0">
            {!grouped && (
              <button
                data-ctx="user"
                data-user-id={m.sender_id}
                aria-label={`View ${name}'s profile`}
                onClick={() => openPanel({ kind: 'user', accountId, userId: m.sender_id })}
                className="mt-4"
              >
                <UserAvatar src={avatarUrl} name={name} className="size-7 rounded-full" />
              </button>
            )}
          </div>
        )}
        <div className={cn('flex max-w-[80%] min-w-0 flex-col', own ? 'items-end' : 'items-start', editing && 'w-full')}>
          {!own && !grouped && (
            <div className="mb-0.5 flex items-center gap-1 px-2.5 text-[0.6875rem] font-medium text-muted-foreground">
              <button
                data-ctx="user"
                data-user-id={m.sender_id}
                onClick={() => openPanel({ kind: 'user', accountId, userId: m.sender_id })}
                className="truncate hover:underline"
              >
                {name}
              </button>
              <StatusEmoji accountId={accountId} userId={m.sender_id} />
            </div>
          )}
          <div
            className={cn(
              'max-w-full min-w-0 rounded-2xl px-3 py-1.5',
              // The own bubble is dark blue in both themes, so its content takes the dark colors.
              own ? 'bubble-own dark' : 'bg-foreground/[0.07]',
              // A run of a sender's messages: the corners between them, on the sender's side, are square, as in iMessage.
              grouped && (own ? 'rounded-tr-md' : 'rounded-tl-md'),
              continued && (own ? 'rounded-br-md' : 'rounded-bl-md'),
              editing && 'w-full',
            )}
          >
            {body}
            {/* The time shows once, on the last bubble of a run; the others show it as a tooltip. */}
            {(!continued || starred || m.last_edit_timestamp !== undefined) && (
              <div className="flex items-center justify-end gap-1 text-[0.625rem] text-foreground/50 tabular-nums">
                {starred && <Star className="size-2.5 fill-amber-400 text-amber-400" />}
                {m.last_edit_timestamp !== undefined && <span>edited</span>}
                {!continued && <span>{formatTime(m.timestamp)}</span>}
              </div>
            )}
          </div>
          {reactions}
        </div>
        {toolbar}
      </div>
    )
  }

  return (
    <div
      // A local echo has no server id yet, so it offers no actions.
      data-ctx={m.local_echo ? undefined : 'message'}
      data-message-id={m.id}
      data-narrow-key={props.narrowKey}
      // In the compact layout a message under its sender's name has no time beside it: the tooltip shows it.
      title={m.local_echo ? 'Sending…' : compact && grouped ? formatTime(m.timestamp) : undefined}
      className={cn(
        'group/msg relative flex gap-2.5 px-4 hover:bg-foreground/[0.025] max-md:px-1.5',
        props.arriving && 'message-in',
        // Compact: tight lines inside a sender's group, more space before the next sender.
        compact ? (grouped ? 'py-px' : 'pt-2.5 pb-px') : grouped ? 'py-0.5' : 'pt-2 pb-0.5',
        starred && 'bg-amber-400/[0.04]',
        m.local_echo && 'opacity-60',
        props.selection === 'selected' && SELECTED_ROW,
      )}
    >
      {/* The compact layout has no profile pictures. */}
      {!compact && (
        <div className="w-8 shrink-0">
          {grouped ? (
            <span className="invisible block pt-[3px] text-right text-[0.625rem] leading-5 text-muted-foreground tabular-nums group-hover/msg:visible">
              {formatTime(m.timestamp).replace(/\s?[AP]M$/i, '')}
            </span>
          ) : (
            <button
              data-ctx="user"
              data-user-id={m.sender_id}
              aria-label={`View ${name}'s profile`}
              onClick={() => openPanel({ kind: 'user', accountId, userId: m.sender_id })}
            >
              <UserAvatar src={avatarUrl} name={name} className="mt-0.5" />
            </button>
          )}
        </div>
      )}
      <div className="min-w-0 flex-1">
        {!grouped && (
          <div className="flex items-baseline gap-2">
            <button
              data-ctx="user"
              data-user-id={m.sender_id}
              onClick={() => openPanel({ kind: 'user', accountId, userId: m.sender_id })}
              className="truncate text-[0.8125rem] font-medium hover:underline"
              // Without profile pictures, a color tells senders apart.
              style={compact ? { color: nameColor(m.sender_id) } : undefined}
            >
              {name}
            </button>
            <StatusEmoji accountId={accountId} userId={m.sender_id} className="self-center" />
            <span className="shrink-0 text-[0.6875rem] text-muted-foreground tabular-nums">{formatTime(m.timestamp)}</span>
            {starred && <Star className="size-3 shrink-0 self-center fill-amber-400 text-amber-400" />}
          </div>
        )}
        {body}
        {m.last_edit_timestamp !== undefined && <span className="text-[0.6875rem] text-muted-foreground/70">(edited)</span>}
        {reactions}
      </div>
      {toolbar}
    </div>
  )
})

/** Reactions under a message, one chip per emoji. Click toggles one's own reaction. */
function Reactions(props: { accountId: string; message: Message; realmUrl: string }) {
  const { accountId, message: m } = props
  const users = useApp((s) => s.sessions[accountId]?.users)
  const realmEmoji = useApp((s) => s.sessions[accountId]?.realmEmoji)
  const selfId = useApp((s) => s.sessions[accountId]?.userId)

  const groups = useMemo(() => {
    const byEmoji = new Map<string, { r: Reaction; userIds: number[] }>()
    for (const r of m.reactions) {
      const key = `${r.reaction_type}:${r.emoji_code}`
      const g = byEmoji.get(key) ?? { r, userIds: [] }
      g.userIds.push(r.user_id)
      byEmoji.set(key, g)
    }
    return [...byEmoji.entries()]
  }, [m.reactions])

  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {groups.map(([key, { r, userIds }]) => {
        const mine = selfId !== undefined && userIds.includes(selfId)
        const who = userIds.map((id) => users?.[id]?.full_name ?? 'Someone').join(', ')
        const custom = r.reaction_type === 'realm_emoji' ? realmEmoji?.[r.emoji_code] : undefined
        return (
          <button
            key={key}
            title={`${who} reacted with :${r.emoji_name}:`}
            onClick={() =>
              void toggleReaction(accountId, m, { name: r.emoji_name, code: r.emoji_code, type: r.reaction_type }).catch(
                () => {},
              )
            }
            className={cn(
              'flex h-6 items-center gap-1 rounded-full border px-2 text-[0.75rem] tabular-nums transition-colors hover:border-foreground/25',
              mine ? 'border-sky-400/50 bg-sky-400/10 text-info' : 'bg-foreground/[0.03] text-muted-foreground',
            )}
          >
            {custom ? (
              <img src={new URL(custom.source_url, props.realmUrl).toString()} alt="" className="size-4 object-contain" />
            ) : (
              <span className="text-[0.875rem] leading-none">
                {r.reaction_type === 'unicode_emoji' ? glyphForCode(r.emoji_code) : `:${r.emoji_name}:`}
              </span>
            )}
            {userIds.length}
          </button>
        )
      })}
    </div>
  )
}

/** Quick actions that show when the pointer is over a message. */
/** Actions on the hover of a message. `side`: the corner it sits in; bubbles of the user's own messages put it on the left. */
function HoverToolbar(props: { accountId: string; message: Message; narrowKey: string; side: 'left' | 'right' }) {
  const target = (): Target | null => {
    const message = useApp.getState().sessions[props.accountId]?.messages[props.message.id]
    return message ? { kind: 'message', accountId: props.accountId, message, spec: parseNarrowKey(props.narrowKey) } : null
  }
  const run = (id: string) => {
    const t = target()
    const action = t && actionsFor(t).find((a) => a.id === id)
    if (t && action) void runAction(action, t as never)
  }
  return (
    <div
      data-hover-toolbar
      className={cn('absolute -top-3 z-10 hidden items-center rounded-md border bg-popover p-0.5 shadow-md group-hover/msg:flex', props.side === 'left' ? 'left-3' : 'right-3')}
      // A click on the toolbar must not open the row's menu or start a selection.
      onMouseDown={(e) => e.preventDefault()}
    >
      <ToolbarButton label="Add reaction" onClick={() => run('message.react')}>
        <SmilePlus />
      </ToolbarButton>
      <ToolbarButton label="Quote and reply" onClick={() => run('message.quote')}>
        <Quote />
      </ToolbarButton>
      <ToolbarButton
        label="More actions"
        onClick={(e) => {
          const t = target()
          const r = e.currentTarget.getBoundingClientRect()
          if (t) openMenu([t], r.left, r.bottom + 4)
        }}
      >
        <MoreHorizontal />
      </ToolbarButton>
    </div>
  )
}

function ToolbarButton(props: { label: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; children: React.ReactNode }) {
  return (
    <button
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-3.5"
    >
      {props.children}
    </button>
  )
}
