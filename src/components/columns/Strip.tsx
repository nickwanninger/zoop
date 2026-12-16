import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type Modifier } from '@dnd-kit/core'
import { SortableContext, arrayMove, horizontalListSortingStrategy } from '@dnd-kit/sortable'
import { Columns3, Plus, RectangleVertical } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { useStrip } from '@/hooks/useStrip'
import { setDisplayedOrder } from '@/lib/column-focus'
import { PeopleToggle, SidebarToggle } from '@/components/shell/TitleBar'
import { useIsMobile } from '@/lib/mobile'
import { modKey } from '@/lib/platform'
import { platform } from '@/platform'
import { cn } from '@/lib/utils'
import { viewMeta } from '@/lib/view-meta'
import { ensureRecent, ensureTopics, focusColumn, setDraftOpen, setLayout, setPinnedOrder, unpinColumn } from '@/state/actions'
import type { StripEntry } from '@/state/strip'
import { effectiveLayout, setApp, useApp, viewStreamId, type Account, type ViewKey } from '@/state/store'
import { DRAFT_KEY, DraftColumn } from './DraftColumn'
import { COLUMN_WIDTH, StripColumn } from './StripColumn'
import { TopicSwitcher } from './TopicSwitcher'

/**
 * The header in the mobile layout: it reaches under the status bar, and is
 * sticky and opaque. An installed iOS web app draws a blur over the top of
 * the page unless a full-width, opaque, fixed or sticky element is there.
 * See https://github.com/rexdotsh/ios-pwa-top-blur.
 */
const MOBILE_HEADER = 'sticky top-0 z-20 h-[calc(2.75rem+env(safe-area-inset-top))] bg-background pt-[env(safe-area-inset-top)]'

/** True in a browser, where the main header holds the sidebar toggles. */
const web = platform.kind === 'web'

/** The main panel: a header for the selected view and its columns. */
export function Strip({ account }: { account: Account }) {
  const mobile = useIsMobile()
  const view = useApp((s) => s.activeView[account.id] ?? null)
  const session = useApp((s) => s.sessions[account.id])
  const layout = useApp((s) => effectiveLayout(s, account.id))
  const focusedKey = useApp((s) => s.focusedColumn[account.id])
  const streamId = viewStreamId(view)
  const sub = streamId == null ? undefined : session?.subscriptions[streamId]

  if (!view || (streamId !== null && !sub)) {
    return (
      <div className="flex h-full flex-col">
        {(web || mobile) && (
          <header className={cn('flex h-11 shrink-0 items-center px-2', mobile && MOBILE_HEADER)}>
            <SidebarToggle />
            <span className="ml-auto">
              <PeopleToggle />
            </span>
          </header>
        )}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-muted-foreground">
          <p>Select a channel to see its topics.</p>
          <Button variant="outline" size="sm" onClick={() => setApp((s) => void (s.paletteOpen = true))}>
            Find a channel
            <Kbd>{modKey}K</Kbd>
          </Button>
        </div>
      </div>
    )
  }

  const meta = viewMeta(view, session)
  const canCompose = streamId !== null || view === 'dm'
  return (
    <div className="relative flex h-full flex-col">
      {/* A container: narrow headers drop the text labels first. */}
      <header className={cn('@container flex h-11 shrink-0 items-center gap-2 border-b', web || mobile ? 'px-2' : 'px-3.5', mobile && MOBILE_HEADER)}>
        {(web || mobile) && <SidebarToggle />}
        <meta.icon className="size-4 shrink-0" style={{ color: meta.color }} strokeWidth={2.25} />
        <span className="truncate font-medium">{meta.title}</span>
        <ColumnCount accountId={account.id} view={view} />
        {/* The mobile layout is always the focus layout. */}
        {view !== 'dm' && !mobile && <LayoutSwitch className="ml-auto" />}
        {view === 'pinned-topics' && layout === 'columns' && (
          <TopicSwitcher accountId={account.id} current={focusedKey} title="Find a topic" className="m-0" />
        )}
        {canCompose && (
          // Same height and surface as the layout switch beside it.
          <button
            onClick={() => setDraftOpen(account.id, true)}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-md bg-muted px-2.5 text-[0.75rem] text-muted-foreground transition-colors hover:text-foreground',
              (view === 'dm' || mobile) && 'ml-auto',
            )}
          >
            <Plus className="size-3.5" />
            <span className="@max-md:hidden">{streamId === null ? 'New message' : 'New topic'}</span>
          </button>
        )}
        {(web || mobile) && (
          <span className={cn(mobile && !canCompose && 'ml-auto')}>
            <PeopleToggle />
          </span>
        )}
      </header>

      <Columns key={view} account={account} view={view} streamName={sub?.name} />
    </div>
  )
}

/** Columns or Focus, as a two-button group. */
function LayoutSwitch({ className }: { className?: string }) {
  const layout = useApp((s) => s.layout)
  const options = [
    { value: 'columns' as const, label: 'Columns', icon: Columns3 },
    { value: 'focus' as const, label: 'Focus', icon: RectangleVertical },
  ]
  return (
    <div role="radiogroup" aria-label="Layout" className={cn('flex h-7 gap-0.5 rounded-md bg-muted p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={layout === o.value}
          title={o.label}
          onClick={() => setLayout(o.value)}
          className={cn(
            'flex h-6 items-center gap-1.5 rounded px-2 text-[0.75rem] text-muted-foreground transition-colors hover:text-foreground',
            layout === o.value && 'bg-background text-foreground shadow-sm',
          )}
        >
          <o.icon className="size-3.5" />
          <span className="@max-lg:hidden">{o.label}</span>
        </button>
      ))}
    </div>
  )
}

function ColumnCount({ accountId, view }: { accountId: string; view: ViewKey }) {
  const streamId = viewStreamId(view)
  const count = useApp((s) =>
    streamId !== null
      ? s.sessions[accountId]?.topics[streamId]?.list.length
      : view === 'dm'
        ? Object.keys(s.sessions[accountId]?.dms ?? {}).length
        : undefined,
  )
  if (!count) return null
  const noun = streamId === null ? 'conversation' : 'topic'
  return (
    <span className="shrink-0 text-muted-foreground @max-xl:hidden">
      {count} {count === 1 ? noun : `${noun}s`}
    </span>
  )
}

/** Keeps a dragged column on the horizontal axis. */
const horizontalOnly: Modifier = ({ transform }) => ({ ...transform, y: 0 })

function Columns(props: { account: Account; view: ViewKey; streamName?: string }) {
  const { account, view } = props
  // The layout below reads the mobile state; this renders again when it changes.
  useIsMobile()
  const streamId = viewStreamId(view)
  const status = useApp((s) => s.sessions[account.id]?.status)
  const topics = useApp((s) => (streamId === null ? undefined : s.sessions[account.id]?.topics[streamId]))
  const focusedKey = useApp((s) => s.focusedColumn[account.id])
  const draftOpen = useApp((s) => s.draftOpen[account.id] ?? false)
  const layout = useApp((s) => effectiveLayout(s, account.id))
  const hasHiddenTopics = useApp((s) => view === 'pinned-topics' && !!s.columnPrefs[account.id]?.[view]?.hidden.length)

  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null)
  const [pointerInside, setPointerInside] = useState(false)
  const [focusInside, setFocusInside] = useState(false)
  // The inbox holds conversations that were shown, so that reading one does
  // not remove its column while the view is open.
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set())
  const entries = useStrip(account.id, view, pointerInside || focusInside, view === 'inbox' ? held : undefined)
  const subscriptions = useApp((s) => s.sessions[account.id]?.subscriptions)

  if (view === 'inbox' && entries.some((e) => !held.has(e.key))) {
    setHeld(new Set([...held, ...entries.map((e) => e.key)]))
  }

  useEffect(() => {
    if (view === 'recent' && status === 'live') void ensureRecent(account.id)
  }, [view, status, account.id])
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  useEffect(() => {
    if (streamId !== null && status === 'live' && (!topics || topics.stale)) void ensureTopics(account.id, streamId)
  }, [status, topics, account.id, streamId])

  // Keyboard navigation skips collapsed columns.
  useEffect(() => {
    setDisplayedOrder([...(draftOpen ? [DRAFT_KEY] : []), ...entries.filter((e) => !e.collapsed).map((e) => e.key)])
  }, [entries, draftOpen])

  // Focus layout shows the focused column, or the first one.
  const focusEntry = entries.find((e) => e.key === focusedKey) ?? entries[0]
  useEffect(() => {
    if (layout === 'focus' && focusEntry && focusEntry.key !== focusedKey && !draftOpen) focusColumn(account.id, focusEntry.key)
  }, [layout, focusEntry, focusedKey, draftOpen, account.id])

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    applyDrop(account.id, entries, String(active.id), String(over.id))
  }

  if (streamId !== null && (!topics || (topics.loading && topics.list.length === 0))) {
    return <StripSkeleton />
  }

  if (layout === 'focus') {
    return (
      <div ref={setScrollRoot} className="flex min-h-0 flex-1 overflow-hidden">
        {draftOpen ? (
          <div className="flex flex-1 justify-center">
            <DraftColumn account={account} view={view} streamName={props.streamName} />
          </div>
        ) : focusEntry ? (
          <DndContext>
            <SortableContext items={[focusEntry.key]}>
              <StripColumn
                key={focusEntry.key}
                account={account}
                entry={focusEntry}
                color={subscriptions?.[focusEntry.narrow.kind === 'stream' ? focusEntry.narrow.streamId : -1]?.color}
                showChannel={streamId === null && focusEntry.streamId !== undefined}
                focused
                focusLayout
                scrollRoot={scrollRoot}
              />
            </SortableContext>
          </DndContext>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
            {hasHiddenTopics ? (
              <TopicSwitcher accountId={account.id} title="Find a topic" />
            ) : emptyText(view)}
          </div>
        )}
      </div>
    )
  }

  const pinnedCount = entries.filter((e) => e.pinned).length

  return (
    <div
      ref={setScrollRoot}
      onPointerEnter={() => setPointerInside(true)}
      onPointerLeave={() => setPointerInside(false)}
      onFocus={() => setFocusInside(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusInside(false)
      }}
      className="flex min-h-0 flex-1 overflow-x-auto overflow-y-hidden"
    >
      {draftOpen && <DraftColumn account={account} view={view} streamName={props.streamName} />}
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[horizontalOnly]} onDragEnd={onDragEnd}>
        <SortableContext items={entries.map((e) => e.key)} strategy={horizontalListSortingStrategy}>
          {entries.map((entry, i) => (
            <div key={entry.key} className="contents">
              {/* The boundary between pinned and recent columns. */}
              {i === pinnedCount && pinnedCount > 0 && <div className="w-1 shrink-0 bg-foreground/[0.06]" />}
              <StripColumn
                account={account}
                entry={entry}
                color={subscriptions?.[entry.narrow.kind === 'stream' ? entry.narrow.streamId : -1]?.color}
                showChannel={streamId === null && entry.streamId !== undefined}
                focused={entry.key === focusedKey}
                scrollRoot={scrollRoot}
              />
            </div>
          ))}
        </SortableContext>
      </DndContext>
      {entries.length === 0 && !draftOpen && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted-foreground">
          <p>{emptyText(view)}</p>
          {(streamId !== null || view === 'dm') && (
            <Button variant="outline" size="sm" onClick={() => setDraftOpen(account.id, true)}>
              <Plus />
              {streamId === null ? 'New message' : 'Start a topic'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Applies a column drop. Pinned columns form a prefix of the strip. A column
 * dropped inside that prefix, or right after it, gets pinned at that place.
 * A pinned column dropped further right gets unpinned and returns to its
 * recency place.
 */
function applyDrop(accountId: string, entries: StripEntry[], activeKey: string, overKey: string) {
  const keys = entries.map((e) => e.key)
  const next = arrayMove(keys, keys.indexOf(activeKey), keys.indexOf(overKey))
  const pinned = new Set(entries.filter((e) => e.pinned && e.key !== activeKey).map((e) => e.key))
  const index = next.indexOf(activeKey)

  if (index <= pinned.size) {
    setPinnedOrder(
      accountId,
      next.filter((k) => k === activeKey || pinned.has(k)),
    )
  } else if (entries.find((e) => e.key === activeKey)?.pinned) {
    unpinColumn(accountId, activeKey)
  }
}

function emptyText(view: ViewKey): string {
  if (view === 'inbox') return 'You have no unread messages.'
  if (view === 'pinned-topics') return 'No pinned topics to show.'
  if (view === 'recent') return 'No recent conversations.'
  if (view === 'dm') return 'No conversations yet.'
  return 'No topics in this channel yet.'
}

function StripSkeleton() {
  return (
    <div className="flex flex-1 gap-px overflow-hidden">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="shrink-0 space-y-3 border-r p-4" style={{ width: COLUMN_WIDTH }}>
          <div className="h-4 w-1/2 animate-pulse rounded bg-muted" />
          <div className="h-3 w-5/6 animate-pulse rounded bg-muted/60" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-muted/60" />
        </div>
      ))}
    </div>
  )
}
