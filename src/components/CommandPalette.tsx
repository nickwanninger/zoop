import { Hash, LayoutList, LineSquiggle, Lock, MessagesSquare, Search, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { actionsFor, labelFor, runAction, shortcutFor } from '@/actions/registry'
import { targetOf } from '@/actions/resolve'
import type { Target } from '@/actions/types'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command'
import { focusColumnComposer } from '@/lib/column-focus'
import { matchDms, matchPeople, matchTopics } from '@/lib/palette-search'
import { viewMeta } from '@/lib/view-meta'
import { UserAvatar } from '@/components/shell/Identity'
import { openPanel } from '@/components/panels/panel-store'
import { openDm, revealColumn, selectView } from '@/state/actions'
import { FIXED_VIEWS, dmUnread, setApp, streamUnread, streamView, useApp, useSession, type Account, type ViewKey } from '@/state/store'

/**
 * ⌘K: a message search for the typed text, the actions of the focused
 * column, then navigation to views and channels.
 */
export function CommandPalette({ account }: { account: Account }) {
  const open = useApp((s) => s.paletteOpen)
  const session = useSession(account.id)
  const subscriptions = session?.subscriptions
  const subs = useMemo(
    () => Object.values(subscriptions ?? {}).sort((a, b) => a.name.localeCompare(b.name)),
    [subscriptions],
  )

  const [query, setQuery] = useState('')
  const setOpen = (value: boolean) => {
    setApp((s) => void (s.paletteOpen = value))
    if (!value) setQuery('')
  }

  // The focused column, resolved through its header like a right-click would.
  const focused: Target | null = useMemo(() => {
    if (!open) return null
    const key = useApp.getState().focusedColumn[account.id]
    const header = key ? document.querySelector<HTMLElement>(`[data-ctx="column"][data-column-key="${CSS.escape(key)}"]`) : null
    return header ? targetOf(header) : null
  }, [open, account.id])

  function go(view: ViewKey) {
    setOpen(false)
    selectView(account.id, view)
  }

  // Topics, DMs and people: the best few matches, once the query has two characters.
  const q = query.trim()
  const matches = useMemo(() => {
    if (!open || !session || q.length < 2) return null
    const dms = matchDms(session, q)
    // A person with a one-to-one DM in the list shows there only.
    const inDms = new Set(dms.filter((d) => d.userIds.length === 1).map((d) => d.userIds[0]))
    return { topics: matchTopics(session, q), dms, people: matchPeople(session, q, inDms) }
  }, [open, session, q])

  function openTopic(streamId: number, key: string) {
    setOpen(false)
    selectView(account.id, streamView(streamId))
    revealColumn(account.id, key)
    requestAnimationFrame(() => focusColumnComposer(key))
  }

  function messageUsers(userIds: number[]) {
    setOpen(false)
    const key = openDm(account.id, userIds)
    requestAnimationFrame(() => focusColumnComposer(key))
  }

  const avatarOf = (userId: number) => {
    const url = session?.users[userId]?.avatar_url
    return url ? new URL(url, account.realmUrl).toString() : null
  }

  const columnTitle = focused?.kind === 'column' ? focused.entry.title || 'general chat' : ''

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Command palette" description="Run an action or go to a channel">
      <Command>
        <CommandInput value={query} onValueChange={setQuery} placeholder="Search messages, or go to a channel, topic or person…" />
        <CommandList>
          <CommandEmpty>Nothing found.</CommandEmpty>
          {query.trim() && (
            <CommandGroup heading="Search">
              {/* Always shown: the query itself is the search, whatever the fuzzy match says. */}
              <CommandItem forceMount value={`search ${query}`} onSelect={() => go(`search:${query.trim()}`)}>
                <Search />
                Search messages for “{query.trim()}”
                <CommandShortcut>↵</CommandShortcut>
              </CommandItem>
            </CommandGroup>
          )}
          {focused && (
            <CommandGroup heading={columnTitle}>
              {actionsFor(focused).map((a) => {
                const Icon = a.icon
                const label = labelFor(a, focused)
                return (
                  <CommandItem
                    key={a.id}
                    value={`${label} ${a.id}`}
                    onSelect={() => {
                      setOpen(false)
                      void runAction(a, focused as never)
                    }}
                  >
                    {Icon && <Icon />}
                    {label}
                    {shortcutFor(a) && <CommandShortcut>{shortcutFor(a)}</CommandShortcut>}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}
          {matches && matches.topics.length > 0 && (
            <CommandGroup heading="Topics">
              {matches.topics.map((t) => {
                const sub = session?.subscriptions[t.streamId]
                return (
                  <CommandItem key={`${t.streamId}:${t.key}`} value={`topic ${t.name} ${sub?.name ?? ''} ${t.streamId}:${t.key}`} onSelect={() => openTopic(t.streamId, t.key)}>
                    <LineSquiggle style={{ color: sub?.color }} />
                    <span className="truncate">{t.name || 'general chat'}</span>
                    <span className="shrink-0 truncate text-xs text-muted-foreground">#{sub?.name}</span>
                    {t.unread > 0 && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{t.unread}</span>}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}
          {matches && matches.dms.length > 0 && (
            <CommandGroup heading="Direct messages">
              {matches.dms.map((d) => (
                <CommandItem key={d.key} value={`dm ${d.title} ${d.key}`} onSelect={() => messageUsers(d.userIds)}>
                  {d.userIds.length === 1 ? (
                    <UserAvatar src={avatarOf(d.userIds[0])} name={d.title} className="size-4 rounded text-[0.4375rem]" />
                  ) : (
                    <Users />
                  )}
                  <span className="truncate">{d.title}</span>
                  {d.unread > 0 && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{d.unread}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {matches && matches.people.length > 0 && (
            <CommandGroup heading="People">
              {matches.people.map((id) => {
                const u = session!.users[id]
                return (
                  <CommandItem key={id} value={`person ${u.full_name} ${u.email} ${id}`} onSelect={() => messageUsers([id])}>
                    <UserAvatar src={avatarOf(id)} name={u.full_name} className="size-4 rounded text-[0.4375rem]" />
                    <span className="truncate">{u.full_name}</span>
                    <span className="ml-auto truncate text-xs text-muted-foreground">Message</span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )}
          <CommandGroup heading="Go to">
            {FIXED_VIEWS.map((view) => {
              const meta = viewMeta(view, session)
              return (
                <CommandItem key={view} value={`${meta.title} ${view}`} onSelect={() => go(view)}>
                  <meta.icon />
                  {meta.title}
                </CommandItem>
              )
            })}
            <CommandItem
              value="Browse channels subscribe join"
              onSelect={() => {
                setOpen(false)
                openPanel({ kind: 'channels', accountId: account.id, filter: 'not-subscribed' })
              }}
            >
              <LayoutList />
              Browse channels
            </CommandItem>
            <CommandItem value="Direct messages dm" onSelect={() => go('dm')}>
              <MessagesSquare />
              Direct messages
              {dmUnread(session) > 0 && (
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">{dmUnread(session)}</span>
              )}
            </CommandItem>
            {subs.map((sub) => {
              const Icon = sub.invite_only ? Lock : Hash
              const unread = streamUnread(session, sub.stream_id)
              return (
                <CommandItem
                  key={sub.stream_id}
                  value={`${sub.name} ${sub.stream_id}`}
                  onSelect={() => go(streamView(sub.stream_id))}
                >
                  <Icon style={{ color: sub.color }} />
                  <span className="truncate">{sub.name}</span>
                  {unread > 0 && !sub.is_muted && (
                    <span className="ml-auto text-xs text-muted-foreground tabular-nums">{unread}</span>
                  )}
                </CommandItem>
              )
            })}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
