import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Bell, BellOff, ChevronsLeft, EyeOff, Pin, PinOff } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { focusColumnComposer, registerColumn } from '@/lib/column-focus'
import { attachToComposer } from '@/lib/composer-registry'
import { TypingNotifier } from '@/lib/typing'
import { cn } from '@/lib/utils'
import {
  ensureNarrow,
  focusColumn,
  hideColumn,
  loadOlder,
  markNarrowRead,
  pinColumn,
  revealColumn,
  sendTo,
  setCollapsed,
  unpinColumn,
} from '@/state/actions'
import { dmConvKey, narrowKey, topicConvKey, topicKey } from '@/state/narrow'
import type { StripEntry } from '@/state/strip'
import { canEdit, isOwn } from '@/state/message-ops'
import { useApp, type Account } from '@/state/store'
import { startEdit } from '@/lib/message-edit'
import { useMessageSelect } from '@/lib/message-select'
import { PresenceDot } from '@/components/shell/Presence'
import { Composer } from './Composer'
import { MessageList } from './MessageList'
import { SelectionBar } from './SelectionBar'
import { TopicSwitcher } from './TopicSwitcher'
import { TypingIndicators } from './TypingIndicators'

export const COLUMN_WIDTH = 440

/**
 * Side padding that centers content at most 650px wide, as in the focus
 * layout. A phone screen is narrow, so the padding there is small.
 */
export const FOCUS_PADDING = 'px-[max(0.875rem,calc((100%-650px)/2))] max-md:px-2'
export const TAB_WIDTH = 36

const EMPTY = {}

type Props = {
  account: Account
  entry: StripEntry
  color: string | undefined
  /** Shows the topic's channel, in views that span channels. */
  showChannel?: boolean
  focused: boolean
  scrollRoot: HTMLElement | null
  /** Focus layout: the only column, full width, with its content centered. */
  focusLayout?: boolean
}

/** One column of the strip: a topic or a DM conversation. Collapsed, a vertical tab. */
export const StripColumn = memo(function StripColumn(props: Props) {
  // The feed column stays first in its view.
  const sortable = useSortable({ id: props.entry.key, disabled: props.entry.narrow.kind === 'feed' })
  const style = {
    transform: CSS.Translate.toString(sortable.transform),
    transition: sortable.transition,
  }
  const dragProps = { ...sortable.attributes, ...sortable.listeners }

  return (
    <div
      ref={sortable.setNodeRef}
      style={style}
      className={cn('h-full shrink-0', props.focusLayout && 'w-full', sortable.isDragging && 'z-10 opacity-60 shadow-2xl')}
    >
      {props.entry.collapsed && !props.focusLayout ? (
        <CollapsedTab {...props} dragProps={dragProps} />
      ) : (
        <ExpandedColumn {...props} dragProps={dragProps} setHandleRef={sortable.setActivatorNodeRef} />
      )}
    </div>
  )
})

type DragProps = Record<string, unknown>

function CollapsedTab(props: Props & { dragProps: DragProps }) {
  const { account, entry } = props
  return (
    <button
      {...props.dragProps}
      onClick={() => setCollapsed(account.id, entry.key, false)}
      title={`Expand ${entry.title || 'general chat'}`}
      className="flex h-full flex-col items-center gap-2 border-r py-3 text-muted-foreground hover:bg-foreground/[0.03] hover:text-foreground"
      style={{ width: TAB_WIDTH }}
    >
      {entry.pinned && <Pin className="size-3 shrink-0 -rotate-45" />}
      {entry.unread > 0 && (
        <span className="rounded-full bg-sky-500/15 px-1 text-[0.625rem] font-medium text-info tabular-nums">
          {entry.unread}
        </span>
      )}
      <span
        className={cn(
          'min-h-0 overflow-hidden text-ellipsis whitespace-nowrap text-[0.75rem] font-medium',
          entry.unread > 0 && 'text-foreground',
          entry.title === '' && 'italic',
        )}
        style={{ writingMode: 'vertical-rl' }}
      >
        {entry.title || 'general chat'}
      </span>
    </button>
  )
}

function ExpandedColumn(props: Props & { dragProps: DragProps; setHandleRef: (el: HTMLElement | null) => void }) {
  const { account, entry, focused } = props
  const accountId = account.id
  const key = narrowKey(entry.narrow)
  // Keep one spec object per narrow, so that effects run only when it changes.
  const spec = useStable(entry.narrow, `${key}|${entry.narrow.kind === 'stream' ? entry.narrow.topic : ''}`)

  const status = useApp((s) => s.sessions[accountId]?.status)
  const selfId = useApp((s) => s.sessions[accountId]?.userId ?? 0)
  const narrow = useApp((s) => s.sessions[accountId]?.narrows[key])
  const messages = useApp((s) => s.sessions[accountId]?.messages)
  const users = useApp((s) => s.sessions[accountId]?.users)
  const policy = useApp((s) =>
    spec.kind === 'stream' && spec.topic !== undefined
      ? s.sessions[accountId]?.userTopics[spec.streamId]?.[topicKey(spec.topic)] ?? 0
      : 0,
  )

  // The selected messages, while this column has the selection.
  const selected = useMessageSelect((s) =>
    s.current?.accountId === accountId && s.current.narrowKey === key ? s.current.ids : null,
  )

  const rootRef = useRef<HTMLElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const seen = useSeen(rootRef, props.scrollRoot)
  const isFeed = spec.kind === 'feed'
  // Feed columns have no composer, so they take no files.
  const fileDrop = useFileDrop(entry.key, !isFeed)

  useEffect(() => {
    if (!rootRef.current) return
    return registerColumn(entry.key, { root: rootRef.current, composer: composerRef.current })
  }, [entry.key])

  useEffect(() => {
    if (seen && status === 'live' && !narrow) void ensureNarrow(accountId, spec)
  }, [seen, status, narrow, accountId, spec])

  // Messages in the focused column count as read while the window has focus.
  useEffect(() => {
    if (!focused || !narrow?.foundNewest) return
    const mark = () => document.hasFocus() && markNarrowRead(accountId, spec)
    mark()
    window.addEventListener('focus', mark)
    return () => window.removeEventListener('focus', mark)
  }, [focused, narrow?.ids, narrow?.foundNewest, accountId, spec])

  const onLoadOlder = useCallback(() => void loadOlder(accountId, spec), [accountId, spec])
  // Up arrow in the empty composer edits the user's newest message here, if it is still editable.
  const editLast = useCallback(() => {
    const session = useApp.getState().sessions[accountId]
    const ids = session?.narrows[key]?.ids ?? []
    for (let i = ids.length - 1; i >= 0; i--) {
      const m = session?.messages[ids[i]]
      if (!m || m.local_echo || !isOwn(m, accountId)) continue
      if (!canEdit(m, accountId)) return false
      startEdit({ accountId, messageId: m.id, narrowKey: key })
      return true
    }
    return false
  }, [accountId, key])
  const onFocus = useCallback(() => focusColumn(accountId, entry.key), [accountId, entry.key])
  const title = entry.title || 'general chat'
  // Typing: who else types here, and this user's own notifications.
  const convKey =
    spec.kind === 'dm' ? dmConvKey(spec.userIds) : spec.kind === 'stream' && spec.topic !== undefined ? topicConvKey(spec.streamId, spec.topic) : ''
  const notifier = useMemo(() => {
    if (spec.kind === 'dm') return new TypingNotifier(accountId, { userIds: spec.userIds.length ? spec.userIds : [selfId] })
    if (spec.kind === 'stream' && spec.topic !== undefined) return new TypingNotifier(accountId, { streamId: spec.streamId, topic: spec.topic })
    return null
  }, [accountId, spec, selfId])
  useEffect(() => () => notifier?.stop(), [notifier])

  // The other person of a one-to-one DM, for the presence dot.
  const dmPartner = spec.kind === 'dm' && spec.userIds.length === 1 ? spec.userIds[0] : undefined
  const channelName = useApp((s) => {
    if (entry.streamId === undefined) return undefined
    const session = s.sessions[accountId]
    return session?.subscriptions[entry.streamId]?.name ?? session?.otherStreams[entry.streamId]?.name
  })
  const openConversation = useCallback(
    (convKey: string) => {
      revealColumn(accountId, convKey)
      requestAnimationFrame(() => focusColumnComposer(convKey))
    },
    [accountId],
  )

  return (
    <section
      ref={rootRef}
      onPointerDownCapture={onFocus}
      {...fileDrop.handlers}
      className={cn(
        'relative flex h-full flex-col bg-background transition-colors',
        !props.focusLayout && 'border-r',
        focused && !props.focusLayout && 'bg-[color-mix(in_oklch,var(--background),white_1.8%)]',
      )}
      style={{ width: props.focusLayout ? '100%' : COLUMN_WIDTH }}
    >
      <div
        className={cn('absolute inset-x-0 top-0 z-10 h-[2px] transition-opacity', focused ? 'opacity-100' : 'opacity-0')}
        style={{ backgroundColor: props.color ?? 'var(--ring)' }}
      />
      {fileDrop.over && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-sky-400/60 bg-sky-400/10 text-[0.8125rem] font-medium text-info">
          Drop to attach
        </div>
      )}

      <header
        // In the column layout the header is the drag handle; it is not a
        // button for the keyboard. Focus layout has nothing to drag or collapse.
        {...(props.focusLayout
          ? {}
          : { ref: props.setHandleRef, ...props.dragProps, tabIndex: -1, onDoubleClick: () => setCollapsed(accountId, entry.key, true) })}
        data-ctx="column"
        data-column-key={entry.key}
        className={cn(
          'group/header flex h-10 shrink-0 items-center gap-1.5',
          // The focus layout shows one conversation: its title runs straight into the messages.
          props.focusLayout ? FOCUS_PADDING : 'cursor-grab border-b pr-2 pl-3.5 active:cursor-grabbing',
        )}
      >
        {entry.pinned && <Pin className="size-3 shrink-0 -rotate-45 text-muted-foreground" />}
        {dmPartner !== undefined && <PresenceDot accountId={accountId} userId={dmPartner} />}
        {policy === 3 && <Bell className="size-3 shrink-0 text-muted-foreground" aria-label="Followed" />}
        {policy === 1 && <BellOff className="size-3 shrink-0 text-muted-foreground" aria-label="Muted" />}
        <span className="flex min-w-0 flex-col leading-tight">
          {props.showChannel && channelName && (
            <span className="truncate text-[0.6875rem] text-muted-foreground">
              <span style={{ color: props.color }}>#</span> {channelName}
            </span>
          )}
          {props.focusLayout ? (
            // One conversation shows at a time: its title picks another.
            <TopicSwitcher accountId={accountId} current={entry.key} title={entry.title} />
          ) : (
            <span className={cn('truncate text-[0.8125rem] font-medium', entry.title === '' && 'italic')} title={title}>
              {title}
            </span>
          )}
        </span>
        {entry.unread > 0 && (
          <span className="rounded-full bg-sky-500/15 px-1.5 text-[0.6875rem] font-medium text-info tabular-nums">
            {entry.unread}
          </span>
        )}
        <div
          className={cn(
            'ml-auto flex items-center opacity-0 transition-opacity group-hover/header:opacity-100',
            isFeed && 'hidden',
          )}
          // Buttons must not start a drag.
          onPointerDown={(e) => e.stopPropagation()}
        >
          <HeaderButton
            label={entry.pinned ? 'Unpin' : 'Pin'}
            onClick={() => (entry.pinned ? unpinColumn(accountId, entry.key) : pinColumn(accountId, entry.key))}
          >
            {entry.pinned ? <PinOff /> : <Pin />}
          </HeaderButton>
          {!props.focusLayout && (
            <>
              <HeaderButton label="Hide" onClick={() => hideColumn(accountId, entry.key)}>
                <EyeOff />
              </HeaderButton>
              <HeaderButton label="Collapse" onClick={() => setCollapsed(accountId, entry.key, true)}>
                <ChevronsLeft />
              </HeaderButton>
            </>
          )}
        </div>
      </header>

      <MessageList
        accountId={accountId}
        narrowKey={key}
        realmUrl={account.realmUrl}
        selfId={selfId}
        narrow={narrow}
        messages={messages ?? EMPTY}
        users={users ?? EMPTY}
        onLoadOlder={onLoadOlder}
        contentClassName={props.focusLayout ? FOCUS_PADDING : undefined}
        typingIndicators={convKey ? (
          <TypingIndicators
            key={`${accountId}:${convKey}`}
            accountId={accountId}
            convKey={convKey}
            realmUrl={account.realmUrl}
            className={props.focusLayout ? FOCUS_PADDING : undefined}
          />
        ) : undefined}
        feed={isFeed ? { highlight: spec.kind === 'feed' && spec.feed.startsWith('search:'), onOpen: openConversation } : undefined}
      />
      {selected && (
        <SelectionBar
          accountId={accountId}
          narrowKey={key}
          ids={selected}
          className={cn('pb-0', props.focusLayout && FOCUS_PADDING)}
        />
      )}
      {!isFeed && (
        <Composer
          className={cn(props.focusLayout && FOCUS_PADDING, selected && 'hidden')}
          onInput={(text) => notifier?.input(text.trim() !== '')}
          accountId={accountId}
          columnKey={entry.key}
          draftKey={convKey || undefined}
          onEditLast={editLast}
          ref={composerRef}
          placeholder={spec.kind === 'dm' ? `Message ${title}` : `Reply in ${title}`}
          onFocus={onFocus}
          onSend={(content) => sendTo(accountId, spec, content)}
        />
      )}
    </section>
  )
}

function HeaderButton(props: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={props.label}
          onClick={props.onClick}
          className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-3.5"
        >
          {props.children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{props.label}</TooltipContent>
    </Tooltip>
  )
}

/** Returns `value` from the first render with this `id`. */
function useStable<T>(value: T, id: string): T {
  const [state, setState] = useState({ id, value })
  if (state.id !== id) {
    setState({ id, value })
    return value
  }
  return state.value
}

/** True once the element comes within one column width of the visible strip. */
function useSeen(ref: React.RefObject<HTMLElement | null>, root: HTMLElement | null): boolean {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (seen || !el || !root) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true)
      },
      { root, rootMargin: `0px ${COLUMN_WIDTH}px` },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, root, seen])
  return seen
}

/**
 * Files dropped anywhere on a column attach to its composer. Drag events fire
 * on each child the pointer crosses, so a depth count tells when the drag leaves.
 */
function useFileDrop(columnKey: string, enabled: boolean) {
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const hasFiles = (e: React.DragEvent) => enabled && e.dataTransfer.types.includes('Files')
  const handlers = {
    onDragEnter: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      depth.current++
      setOver(true)
    },
    onDragOver: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setOver(false)
    },
    onDrop: (e: React.DragEvent) => {
      depth.current = 0
      setOver(false)
      // A composer that takes the drop itself prevents the default.
      if (!enabled || e.defaultPrevented || !e.dataTransfer.files.length) return
      e.preventDefault()
      if (attachToComposer(columnKey, [...e.dataTransfer.files])) focusColumnComposer(columnKey)
    },
  }
  return { over, handlers }
}
