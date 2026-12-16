import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  Hash,
  LayoutList,
  Lock,
  LogOut,
  MessageCircle,
  Pin,
  Plus,
  Search,
  Settings,
  SmilePlus,
  Users,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { timeAgo } from '@/lib/format'
import { cn } from '@/lib/utils'
import { modKey } from '@/lib/platform'
import { focusColumnComposer } from '@/lib/column-focus'
import { ui } from '@/components/dialogs/ui'
import { openPanel } from '@/components/panels/panel-store'
import { closeDrawer } from '@/lib/mobile'
import { clientFor, ensureMessages, ensureTopics, openDm, revealColumn, selectView, signOut, switchAccount, toggleSection } from '@/state/actions'
import { computeStrip, viewEntries } from '@/state/strip'
import { dmKey } from '@/state/narrow'
import {
  FIXED_VIEWS,
  dmTitle,
  dmUnread,
  setApp,
  streamUnread,
  streamView,
  topicName,
  topicPolicy,
  useApp,
  useSession,
  type Account,
  type Session,
  type ViewKey,
} from '@/state/store'
import { viewMeta } from '@/lib/view-meta'
import { channelGroups } from '@/state/subscriptions'
import type { Subscription } from '@/zulip/types'
import { TypingDots } from '@/components/TypingDots'
import { useChannelTyping, useTyping } from '@/hooks/useTyping'
import { dmConvKey, topicConvKey } from '@/state/narrow'
import { RealmIcon, UserAvatar } from './Identity'
import { PresenceDot, StatusEmoji } from './Presence'

function unreadTotal(session: Session | undefined): number {
  if (!session) return 0
  let total = dmUnread(session)
  for (const streamId of Object.keys(session.unread)) {
    if (!session.subscriptions[Number(streamId)]?.is_muted) total += streamUnread(session, Number(streamId))
  }
  return total
}

export function LeftSidebar({ account, className }: { account: Account; className?: string }) {
  const session = useSession(account.id)

  return (
    <aside className={cn('flex w-60 shrink-0 flex-col pb-2 pl-2', className)}>
      {/* Same height as the panel header, below the panel's 1px border, so both rows share a center line. */}
      <div data-tauri-drag-region="deep" className="mt-px mb-2 flex h-11 shrink-0 items-center gap-1 px-1">
        <OrgSwitcher account={account} />
        <button
          className="ml-auto flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          aria-label="Open channel"
          onClick={() => {
            closeDrawer()
            setApp((s) => void (s.paletteOpen = true))
          }}
        >
          <Search className="size-4" />
        </button>
      </div>

      <ChannelList account={account} session={session} />

      <SidebarFooter account={account} session={session} />
    </aside>
  )
}

async function setStatusText(accountId: string) {
  const session = useApp.getState().sessions[accountId]
  const current = session ? (session.userStatus[session.userId]?.status_text ?? '') : ''
  const text = await ui.prompt({
    title: 'Set status',
    initial: current,
    placeholder: 'In a meeting',
    description: 'Up to 60 characters. Leave it empty to clear the text.',
    submitLabel: 'Save',
  })
  if (text !== null) await clientFor(accountId)?.setStatus({ status_text: text.slice(0, 60) })
}

async function setStatusEmoji(accountId: string) {
  const emoji = await ui.pickEmoji(accountId)
  if (emoji) await clientFor(accountId)?.setStatus({ emoji_name: emoji.name, emoji_code: emoji.code, reaction_type: emoji.type })
}

function OrgSwitcher({ account }: { account: Account }) {
  const accounts = useApp((s) => s.accounts)
  const sessions = useApp((s) => s.sessions)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-[0.8125rem] font-medium outline-none hover:bg-foreground/5 data-[state=open]:bg-foreground/10">
        <RealmIcon src={account.realmIcon} name={account.realmName} />
        <span className="truncate">{account.realmName}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Organizations</DropdownMenuLabel>
        {accounts.map((a, i) => {
          const unread = unreadTotal(sessions[a.id])
          return (
            <DropdownMenuItem key={a.id} onSelect={() => switchAccount(a.id)} className="gap-2">
              <RealmIcon src={a.realmIcon} name={a.realmName} />
              <div className="min-w-0 flex-1">
                <div className="truncate">{a.realmName}</div>
                <div className="truncate text-xs text-muted-foreground">{a.email}</div>
              </div>
              {a.id === account.id ? (
                <Check className="size-4" />
              ) : unread > 0 ? (
                <span className="size-1.5 rounded-full bg-sky-400" />
              ) : null}
              {i < 9 && (
                <DropdownMenuShortcut>
                  {modKey}
                  {i + 1}
                </DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openPanel({ kind: 'settings', section: 'notifications' })}>
          <Settings />
          Settings…
          <DropdownMenuShortcut>{modKey},</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void setStatusText(account.id)}>
          <MessageCircle />
          Set status…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void setStatusEmoji(account.id)}>
          <SmilePlus />
          Set status emoji…
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => void clientFor(account.id)?.setStatus({ status_text: '', emoji_name: '', emoji_code: '', reaction_type: '' })}
        >
          <CircleSlash />
          Clear status
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setApp((s) => void (s.addingAccount = true))}>
          <Plus />
          Add organization
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={() => void signOut(account.id)}>
          <LogOut />
          Sign out of {account.realmName}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const DM_LIST_SIZE = 8

function ChannelList({ account, session }: { account: Account; session: Session | undefined }) {
  const activeView = useApp((s) => s.activeView[account.id])
  const collapsed = useApp((s) => s.collapsedSections[account.id])
  const subscriptions = session?.subscriptions
  const folders = session?.folders
  const groups = useMemo(() => channelGroups(subscriptions, folders), [subscriptions, folders])
  const isCollapsed = (id: string) => collapsed?.includes(id) ?? false

  if (!session || (session.status !== 'live' && groups.length === 0)) {
    return (
      <div className="flex-1 space-y-2 px-3 pt-2">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-4 animate-pulse rounded bg-foreground/5" style={{ width: `${50 + ((i * 37) % 40)}%` }} />
        ))}
      </div>
    )
  }

  return (
    <nav className="-mr-1 flex-1 space-y-2 overflow-y-auto pr-1 max-md:space-y-3">
      {/* Rows are taller in the mobile layout (max-md), for touch. */}
      <FixedViews accountId={account.id} session={session} activeView={activeView ?? null} />
      <DmSection account={account} session={session} collapsed={isCollapsed('dm')} active={activeView === 'dm'} />
      {groups.map((g) => {
        const unmuted = g.subs.filter((s) => !s.is_muted)
        const muted = g.subs.filter((s) => s.is_muted)
        const unread = unmuted.reduce((n, s) => n + streamUnread(session, s.stream_id), 0)
        return (
          <Section
            key={g.id}
            title={g.title}
            unread={unread}
            collapsed={isCollapsed(g.id)}
            onToggle={() => toggleSection(account.id, g.id)}
          >
            {unmuted.map((sub) => (
              <ChannelRow
                key={sub.stream_id}
                accountId={account.id}
                sub={sub}
                unread={streamUnread(session, sub.stream_id)}
                active={activeView === streamView(sub.stream_id)}
                onClick={() => selectView(account.id, streamView(sub.stream_id))}
              />
            ))}
            {muted.length > 0 && (
              <MutedChannels
                accountId={account.id}
                session={session}
                subs={muted}
                activeView={activeView ?? null}
              />
            )}
          </Section>
        )
      })}
      <BrowseChannels accountId={account.id} count={Object.keys(session.otherStreams).length} />
    </nav>
  )
}

/** Opens the channel browser on the channels the user is not subscribed to. */
function BrowseChannels({ accountId, count }: { accountId: string; count: number }) {
  return (
    <button
      onClick={() => {
        closeDrawer()
        openPanel({ kind: 'channels', accountId, filter: count > 0 ? 'not-subscribed' : 'all' })
      }}
      className="flex h-7 w-full max-md:h-9 max-md:text-[0.9375rem] items-center gap-2 rounded-md px-2 text-left text-[0.75rem] text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
    >
      <LayoutList className="size-4" />
      {count > 0 ? `Browse ${count} more ${count === 1 ? 'channel' : 'channels'}` : 'Browse channels'}
    </button>
  )
}

/** Fixed views and their counts. */
function FixedViews(props: { accountId: string; session: Session; activeView: ViewKey | null }) {
  const { session } = props
  const counts: Partial<Record<ViewKey, number>> = {
    inbox: unreadTotal(session),
    mentions: session.unreadMentions.length,
    starred: session.starred.length,
  }
  return (
    <div className="space-y-px max-md:space-y-0.5">
      {FIXED_VIEWS.map((view) => {
        const meta = viewMeta(view, session)
        const count = counts[view] ?? 0
        const active = props.activeView === view
        return (
          <button
            key={view}
            onClick={() => {
              selectView(props.accountId, view)
              closeDrawer()
            }}
            className={cn(
              'flex h-7 w-full max-md:h-9 max-md:text-[0.9375rem] items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground',
              active && 'bg-foreground/10 font-medium text-foreground',
            )}
          >
            <meta.icon className="size-4 shrink-0" />
            <span className="truncate">{meta.title}</span>
            {count > 0 && <span className="ml-auto text-xs tabular-nums text-muted-foreground">{count}</span>}
          </button>
        )
      })}
    </div>
  )
}

function DmSection(props: { account: Account; session: Session; collapsed: boolean; active: boolean }) {
  const { account, session } = props
  const focusedKey = useApp((s) => s.focusedColumn[account.id])
  const [showAll, setShowAll] = useState(false)
  const all = useMemo(() => Object.values(session.dms).sort((a, b) => b.maxId - a.maxId), [session.dms])
  const conversations = showAll ? all : all.slice(0, DM_LIST_SIZE)

  function open(userIds: number[]) {
    closeDrawer()
    const key = openDm(account.id, userIds)
    requestAnimationFrame(() => focusColumnComposer(key))
  }

  return (
    <Section
      title="Direct messages"
      unread={dmUnread(session)}
      collapsed={props.collapsed}
      onToggle={() => toggleSection(account.id, 'dm')}
    >
      {conversations.map((c) => {
        const key = dmKey(c.userIds)
        const unread = session.unreadDm[key]?.length ?? 0
        const other = c.userIds.length === 1 ? session.users[c.userIds[0]] : undefined
        return (
          <button
            key={key}
            onClick={() => open(c.userIds)}
            {...(c.userIds.length === 1 ? { 'data-ctx': 'user', 'data-user-id': c.userIds[0] } : {})}
            className={cn(
              'flex h-7 w-full max-md:h-9 max-md:text-[0.9375rem] items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground',
              props.active && focusedKey === key && 'bg-foreground/10 font-medium text-foreground',
              unread > 0 && 'font-medium text-foreground',
              unread > 0 && !(props.active && focusedKey === key) && UNREAD_ROW,
            )}
          >
            {c.userIds.length > 1 ? (
              <Users className="size-4 shrink-0" />
            ) : (
              <span className="relative shrink-0">
                <UserAvatar
                  src={other?.avatar_url ? new URL(other.avatar_url, account.realmUrl).toString() : null}
                  name={other?.full_name ?? '?'}
                  className="size-4 rounded-[4px] text-[0.4375rem]"
                />
                {other && (
                  <PresenceDot
                    accountId={account.id}
                    userId={other.user_id}
                    className="absolute -right-0.5 -bottom-0.5 size-[7px] ring-2 ring-shell"
                  />
                )}
              </span>
            )}
            <span className="truncate">{dmTitle(session, c.userIds)}</span>
            {other && <StatusEmoji accountId={account.id} userId={other.user_id} />}
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <RowTyping accountId={account.id} convKey={dmConvKey(c.userIds)} />
              {unread > 0 && <span className={cn('text-xs tabular-nums', UNREAD_COUNT)}>{unread}</span>}
            </span>
          </button>
        )
      })}
      {all.length > DM_LIST_SIZE && (
        <button
          onClick={() => setShowAll(!showAll)}
          className="flex h-6 w-full max-md:h-8 max-md:text-[0.875rem] items-center rounded-md px-2 text-left text-[0.75rem] text-muted-foreground/70 hover:text-foreground"
        >
          {showAll ? 'Show fewer' : `Show all ${all.length}`}
        </button>
      )}
    </Section>
  )
}

function MutedChannels(props: {
  accountId: string
  session: Session
  subs: Subscription[]
  activeView: string | null
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        onClick={() => setOpen(!open)}
        className="flex h-6 w-full max-md:h-8 items-center gap-1.5 rounded-md px-2 text-left text-[0.6875rem] font-medium text-muted-foreground/70 hover:text-muted-foreground"
      >
        <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
        {props.subs.length} muted
      </button>
      {open &&
        props.subs.map((sub) => (
          <ChannelRow
            key={sub.stream_id}
            accountId={props.accountId}
            sub={sub}
            unread={0}
            active={props.activeView === streamView(sub.stream_id)}
            onClick={() => selectView(props.accountId, streamView(sub.stream_id))}
          />
        ))}
    </>
  )
}

function Section(props: {
  title: string
  unread: number
  collapsed: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div>
      <button
        onClick={props.onToggle}
        aria-expanded={!props.collapsed}
        className="flex h-6 w-full max-md:h-8 items-center gap-1 rounded-md pr-2 pl-0.5 text-left text-[0.6875rem] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
      >
        <ChevronDown className={cn('size-3 shrink-0 transition-transform', props.collapsed && '-rotate-90')} />
        <span className="min-w-0 flex-1 truncate">{props.title}</span>
        {props.collapsed && props.unread > 0 && <span className="text-[0.6875rem] tabular-nums normal-case">{props.unread}</span>}
      </button>
      {!props.collapsed && <div className="mt-0.5 space-y-px max-md:space-y-0.5">{props.children}</div>}
    </div>
  )
}

/** The current time, updated every `intervalMs`, for labels such as "5m". */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

/** Height animation of the topic list, in ms. */
const EXPAND_MS = 200

/**
 * A channel in the sidebar. The selected channel's highlight is a block that
 * grows to hold the channel's topics, as if the row opens up. A channel that is
 * not selected opens to show only its topics with unread messages.
 */
function ChannelRow(props: {
  accountId: string
  sub: Subscription
  unread: number
  active: boolean
  onClick: () => void
}) {
  const { sub, unread, active } = props
  const Icon = sub.invite_only ? Lock : Hash
  const showUnread = unread > 0 && !sub.is_muted
  const open = active || showUnread

  // The topic list stays rendered while it closes, so the close animates too.
  const [rendered, setRendered] = useState(open)
  if (open && !rendered) setRendered(true)
  useEffect(() => {
    if (open || !rendered) return
    const t = setTimeout(() => setRendered(false), EXPAND_MS)
    return () => clearTimeout(t)
  }, [open, rendered])

  return (
    <div
      className={cn('rounded-md transition-colors', active && 'bg-foreground/10', !active && showUnread && UNREAD_BLOCK)}
      style={{ transitionDuration: `${EXPAND_MS}ms` }}
    >
      <button
        onClick={props.onClick}
        // Resting the pointer on a channel loads its topics before the click.
        onPointerEnter={() => void ensureTopics(props.accountId, sub.stream_id)}
        data-ctx="channel"
        data-stream-id={sub.stream_id}
        className={cn(
          'group flex h-7 w-full max-md:h-9 max-md:text-[0.9375rem] items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] text-muted-foreground transition-colors hover:text-foreground',
          !active && 'hover:bg-foreground/5',
          active && 'font-medium text-foreground',
          showUnread && 'font-medium text-foreground',
          // An open channel shows its unread topics in gold instead.
          showUnread && !active && UNREAD_IN_BLOCK,
          sub.is_muted && 'opacity-50',
        )}
      >
        <Icon className="size-4 shrink-0" style={{ color: sub.color }} strokeWidth={2} />
        <span className="truncate">{sub.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {!sub.is_muted && <ChannelTyping accountId={props.accountId} streamId={sub.stream_id} />}
          {showUnread && <span className={cn('text-xs tabular-nums', active ? 'text-muted-foreground' : UNREAD_COUNT)}>{unread}</span>}
        </span>
      </button>
      <div
        className={cn('grid transition-[grid-template-rows] ease-out', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}
        style={{ transitionDuration: `${EXPAND_MS}ms` }}
      >
        <div className="min-h-0 overflow-hidden">
          {rendered &&
            (active ? (
              <ChannelTopics accountId={props.accountId} streamId={sub.stream_id} />
            ) : (
              <UnreadTopics accountId={props.accountId} streamId={sub.stream_id} />
            ))}
        </div>
      </div>
    </div>
  )
}

/** A sidebar row with unread messages: a gold tint. The selected row keeps its own color. */
const UNREAD_ROW = 'bg-unread text-attention-strong hover:bg-unread-hover'
/** A channel that is not selected and its unread topics: one gold block, as the selected channel has one gray block. */
const UNREAD_BLOCK = 'bg-unread'
/** A row inside the gold block. */
const UNREAD_IN_BLOCK = 'text-attention-strong hover:bg-unread-hover-inner'
/** The unread count on a gold row. */
const UNREAD_COUNT = 'text-attention/80'

/** Rows of the full topic list that render at a time. */
const TOPIC_BATCH = 100

/** The topics of the selected channel: the columns of the strip, or all of them. */
function ChannelTopics({ accountId, streamId }: { accountId: string; streamId: number }) {
  const view = streamView(streamId)
  const session = useApp((s) => s.sessions[accountId])
  const prefs = useApp((s) => s.columnPrefs[accountId])
  const focusedKey = useApp((s) => s.focusedColumn[accountId])
  const [showAll, setShowAll] = useState(false)
  const [limit, setLimit] = useState(TOPIC_BATCH)

  const strip = useMemo(() => computeStrip(session, view, prefs), [session, view, prefs])
  const all = useMemo(() => viewEntries(session, view, prefs), [session, view, prefs])
  // The full list renders in batches: a large channel has thousands of topics.
  const entries = showAll ? all.slice(0, limit) : strip
  const more = all.length - strip.length
  const hiddenUnread = useMemo(() => {
    const shown = new Set(strip.map((e) => e.key))
    return all.reduce((n, e) => (shown.has(e.key) ? n : n + e.unread), 0)
  }, [all, strip])
  const now = useNow(60_000)
  const sentinel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = sentinel.current
    if (!showAll || !el) return
    const observer = new IntersectionObserver((records) => {
      if (records.some((r) => r.isIntersecting)) setLimit((n) => n + TOPIC_BATCH)
    })
    // Observing again after each batch reports a sentinel that is still in view.
    observer.observe(el)
    return () => observer.disconnect()
  }, [showAll, limit])

  // Rows show the age of each topic's newest message; load the ones not in
  // the session yet.
  const missing = entries.map((e) => e.maxId).filter((id) => Number.isInteger(id) && !session?.messages[id])
  const missingKey = missing.join(',')
  useEffect(() => {
    if (missingKey) void ensureMessages(accountId, missingKey.split(',').map(Number))
  }, [accountId, missingKey])

  const open = (key: string) => {
    revealColumn(accountId, key)
    closeDrawer()
    requestAnimationFrame(() => focusColumnComposer(key))
  }

  if (entries.length === 0) {
    const loading = !session?.topics[streamId] || session.topics[streamId].loading
    return (
      <div className="h-6 pl-8 text-[0.75rem] leading-6 text-muted-foreground/70 max-md:h-8 max-md:leading-8 max-md:text-[0.875rem]">{loading ? 'Loading…' : 'No topics yet'}</div>
    )
  }

  return (
    <div className="space-y-px pb-1 max-md:space-y-0.5">
      {entries.map((e) => (
        <TopicRow key={e.key} accountId={accountId} streamId={streamId} entry={e} session={session} focused={e.key === focusedKey} now={now} onClick={() => open(e.key)} />
      ))}
      {showAll && limit < all.length && <div ref={sentinel} className="h-px" />}
      {more > 0 && (
        <button
          onClick={() => {
            setShowAll(!showAll)
            setLimit(TOPIC_BATCH)
          }}
          className="flex h-6 w-full max-md:h-8 max-md:text-[0.875rem] items-center rounded-md pr-2 pl-8 text-left text-[0.75rem] text-muted-foreground/70 hover:text-foreground"
        >
          {showAll ? 'Show fewer' : `Show all ${all.length}`}
          {!showAll && hiddenUnread > 0 && <span className="ml-auto text-[0.6875rem] tabular-nums">{hiddenUnread}</span>}
        </button>
      )}
    </div>
  )
}

/** The topics of a channel that is not selected and that have unread messages, newest first. */
function UnreadTopics({ accountId, streamId }: { accountId: string; streamId: number }) {
  const session = useApp((s) => s.sessions[accountId])
  const now = useNow(60_000)

  const entries = useMemo(() => {
    const out: { key: string; title: string; maxId: number; unread: number }[] = []
    for (const [key, ids] of Object.entries(session?.unread[streamId] ?? {})) {
      // Muted topics do not count as unread, as in Zulip.
      if (ids.length === 0 || topicPolicy(session, streamId, key) === 1) continue
      out.push({ key, title: topicName(session, streamId, key), maxId: Math.max(...ids), unread: ids.length })
    }
    return out.sort((a, b) => b.maxId - a.maxId)
  }, [session, streamId])

  const open = (key: string) => {
    selectView(accountId, streamView(streamId))
    revealColumn(accountId, key)
    closeDrawer()
    requestAnimationFrame(() => focusColumnComposer(key))
  }

  if (!session || entries.length === 0) return null
  return (
    <div className="space-y-px pb-1 max-md:space-y-0.5">
      {entries.map((e) => (
        <TopicRow key={e.key} accountId={accountId} streamId={streamId} entry={e} session={session} focused={false} inBlock now={now} onClick={() => open(e.key)} />
      ))}
    </div>
  )
}

/** A topic under a channel in the sidebar, with its unread count and the age of its newest message. */
function TopicRow(props: {
  accountId: string
  streamId: number
  entry: { key: string; title: string; maxId: number; unread: number; pinned?: boolean }
  session: Session
  focused: boolean
  /** The row is inside a gold block, so it does not show its own tint. */
  inBlock?: boolean
  now: number
  onClick: () => void
}) {
  const { entry: e, session, focused, now } = props
  return (
    <button
      onClick={props.onClick}
      data-ctx="column"
      data-column-key={e.key}
      className={cn(
        // Relative: the selection mark below is placed in the row, so it scrolls with it.
        'relative flex h-6 w-full max-md:h-8 max-md:text-[0.875rem] items-center gap-1.5 rounded-md pr-2 pl-8 text-left text-[0.78125rem] text-muted-foreground transition-colors hover:text-foreground',
        focused && 'text-foreground',
        e.unread > 0 && 'font-medium text-foreground',
        e.unread > 0 && !focused && (props.inBlock ? UNREAD_IN_BLOCK : UNREAD_ROW),
      )}
    >
      {focused && <span className="absolute -ml-3.5 h-3.5 w-0.5 rounded-full bg-foreground/60" />}
      {e.pinned && <Pin className="size-3 shrink-0 -rotate-45" />}
      <span className={cn('truncate', e.title === '' && 'italic')}>{e.title || 'general chat'}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[0.6875rem] tabular-nums">
        {topicPolicy(session, props.streamId, e.key) !== 1 && (
          <RowTyping accountId={props.accountId} convKey={topicConvKey(props.streamId, e.key)} />
        )}
        {e.unread > 0 && <span className={UNREAD_COUNT}>{e.unread}</span>}
        {session.messages[e.maxId] && (
          <span className="font-normal text-muted-foreground/60" title={new Date(session.messages[e.maxId].timestamp * 1000).toLocaleString()}>
            {timeAgo(session.messages[e.maxId].timestamp, now)}
          </span>
        )}
      </span>
    </button>
  )
}

/** Dots at the end of a sidebar row while someone types in its conversation. */
function RowTyping({ accountId, convKey }: { accountId: string; convKey: string }) {
  const typing = useTyping(accountId, convKey)
  return typing ? <TypingDots className="text-muted-foreground" /> : null
}

/** Dots at the end of a channel row while someone types in one of its unmuted topics. */
function ChannelTyping({ accountId, streamId }: { accountId: string; streamId: number }) {
  const typing = useChannelTyping(accountId, streamId)
  return typing ? <TypingDots className="text-muted-foreground" /> : null
}

function SidebarFooter({ account, session }: { account: Account; session: Session | undefined }) {
  const me = session?.users[account.userId]
  const status = session?.status ?? 'connecting'
  const label =
    status === 'live'
      ? 'Connected'
      : status === 'connecting'
        ? 'Connecting…'
        : status === 'reconnecting'
          ? 'Reconnecting…'
          : status === 'signed-out'
            ? 'Signed out'
            : 'Disconnected'

  return (
    <div className="mt-2 flex items-center gap-2 px-1.5 pt-2">
      <UserAvatar
        src={me?.avatar_url ? new URL(me.avatar_url, account.realmUrl).toString() : null}
        name={me?.full_name ?? account.email}
        className="size-6 rounded-full"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[0.75rem]">
          <span className="truncate">{me?.full_name ?? account.email}</span>
          <StatusEmoji accountId={account.id} userId={account.userId} />
        </div>
        <div className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground" title={session?.error}>
          <span
            className={cn(
              'size-1.5 rounded-full',
              status === 'live' ? 'bg-emerald-500' : status === 'error' || status === 'signed-out' ? 'bg-red-500' : 'bg-amber-500',
            )}
          />
          {label}
        </div>
      </div>
    </div>
  )
}
