import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { actionsFor, labelFor, runAction, shortcutFor } from '@/actions/registry'
import { targetsAt } from '@/actions/resolve'
import type { Action, Target } from '@/actions/types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Kbd } from '@/components/ui/kbd'
import { useQuickEmoji } from '@/hooks/useEmoji'
import type { EmojiEntry } from '@/state/emoji'
import { hasReacted, toggleReaction } from '@/state/message-ops'
import { dmTitle, useApp } from '@/state/store'
import { cn } from '@/lib/utils'

/** How long a touch must rest to open the menu. */
const LONG_PRESS_MS = 450

/** Keys for the menu's rows, in menu order: all on the left hand of a QWERTY keyboard. */
const MENU_KEYS = 'qwertasdfgzxcvb'
/** Keys for the quick reactions, in order. */
const REACTION_KEYS = '12345'

type Row = { action: Action; target: Target; key?: string }
type Section = { target: Target; rows: Row[] }

/**
 * The menu's sections, with a key for each row. A row whose action has a
 * menuKey gets that key, if no row before it took it. The other rows get the
 * free keys of MENU_KEYS in menu order, until none are left.
 */
function buildSections(targets: Target[]): Section[] {
  const sections = targets
    .map((target): Section => ({ target, rows: actionsFor(target).map((action) => ({ action, target })) }))
    .filter((s) => s.rows.length > 0)
  const rows = sections.flatMap((s) => s.rows)
  const taken = new Set<string>()
  for (const row of rows) {
    const key = row.action.menuKey?.toLowerCase()
    if (key && !taken.has(key)) {
      row.key = key
      taken.add(key)
    }
  }
  const free = [...MENU_KEYS].filter((k) => !taken.has(k))
  for (const row of rows) if (!row.key) row.key = free.shift()
  return sections
}

type MenuState = { open: boolean; x: number; y: number; targets: Target[] }

const useMenu = create<MenuState>(() => ({ open: false, x: 0, y: 0, targets: [] }))

/** Opens the action menu for these targets at a viewport position. */
export function openMenu(targets: Target[], x: number, y: number): void {
  if (targets.length) useMenu.setState({ open: true, x, y, targets })
}

/**
 * The one menu for right-clicks in the app. It replaces the web view's menu
 * everywhere but in text fields, which keep spelling and paste.
 */
export function ContextMenuHost() {
  const { open, x, y, targets } = useMenu()
  const sections = useMemo(() => buildSections(targets), [targets])
  const message = targets.find((t) => t.kind === 'message')
  const quick = useQuickEmoji(message?.accountId).slice(0, REACTION_KEYS.length)

  useEffect(() => {
    function onContextMenu(e: MouseEvent) {
      const el = e.target as HTMLElement
      if (el.closest('input, textarea, [contenteditable="true"]')) return
      e.preventDefault()
      openMenu(targetsAt(el), e.clientX, e.clientY)
    }
    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [])

  // Touch screens have no right click: a long press opens the menu. Only
  // touches start it, so a mouse never does.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let start = { x: 0, y: 0 }
    let fired = false
    const cancel = () => clearTimeout(timer)
    function onStart(e: TouchEvent) {
      cancel()
      fired = false
      if (e.touches.length !== 1) return
      const el = e.target as HTMLElement
      if (el.closest('input, textarea, [contenteditable="true"]') || targetsAt(el).length === 0) return
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY }
      timer = setTimeout(() => {
        fired = true
        navigator.vibrate?.(10)
        openMenu(targetsAt(el), start.x, start.y)
      }, LONG_PRESS_MS)
    }
    function onMove(e: TouchEvent) {
      const t = e.touches[0]
      if (t && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cancel()
    }
    function onEnd(e: TouchEvent) {
      cancel()
      // The press opened the menu; the touch's click must not also act.
      if (fired) e.preventDefault()
      fired = false
    }
    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchmove', onMove, { passive: true })
    document.addEventListener('touchend', onEnd)
    document.addEventListener('touchcancel', cancel)
    return () => {
      cancel()
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', cancel)
    }
  }, [])

  return (
    <DropdownMenu open={open} onOpenChange={(o) => useMenu.setState({ open: o })}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: x, top: y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-60"
        onCloseAutoFocus={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
          const emoji = quick[REACTION_KEYS.indexOf(e.key)]
          if (message && emoji) {
            e.preventDefault()
            useMenu.setState({ open: false })
            void toggleReaction(message.accountId, message.message, emoji)
            return
          }
          const row = sections.flatMap((s) => s.rows).find((r) => r.key === e.key.toLowerCase())
          if (!row) return
          // Also stops the menu's typeahead, which jumps to a row by its first letter.
          e.preventDefault()
          useMenu.setState({ open: false })
          void runAction(row.action, row.target as never)
        }}
      >
        {sections.map((s, i) => (
          <TargetSection key={i} section={s} first={i === 0} quick={s.target === message ? quick : []} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TargetSection({ section: { target, rows }, first, quick }: { section: Section; first: boolean; quick: EmojiEntry[] }) {
  const title = sectionTitle(target)
  return (
    <>
      {!first && <DropdownMenuSeparator />}
      {target.kind === 'message' && <QuickReactions target={target} quick={quick} />}
      {title && <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">{title}</DropdownMenuLabel>}
      {rows.map(({ action: a, key }) => {
        const Icon = a.icon
        const shortcut = shortcutFor(a)
        return (
          <DropdownMenuItem
            key={a.id}
            variant={a.destructive ? 'destructive' : 'default'}
            onSelect={() => void runAction(a, target as never)}
          >
            {Icon && <Icon />}
            {labelFor(a, target)}
            {(shortcut || key) && (
              <DropdownMenuShortcut className="flex items-center gap-1.5 tracking-normal">
                {shortcut}
                {key && <Kbd className="uppercase">{key}</Kbd>}
              </DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}

function sectionTitle(t: Target): string | null {
  if (t.kind === 'selection' || t.kind === 'link') return null
  const session = useApp.getState().sessions[t.accountId]
  switch (t.kind) {
    case 'message':
      return `Message from ${t.message.sender_full_name}`
    case 'messages':
      return t.messages.length === 1 ? '1 message' : `${t.messages.length} messages`
    case 'column':
      return t.entry.narrow.kind === 'dm' ? dmTitle(session, t.entry.narrow.userIds) : t.entry.title || 'general chat'
    case 'channel':
      return `#${session?.subscriptions[t.streamId]?.name ?? ''}`
    case 'user':
      return session?.users[t.userId]?.full_name ?? null
  }
}

/** One-click reactions at the top of a message's menu, with a number key each. */
function QuickReactions({ target, quick }: { target: Extract<Target, { kind: 'message' }>; quick: EmojiEntry[] }) {
  if (quick.length === 0) return null
  return (
    <div className="flex gap-0.5 px-1 pt-0.5 pb-1">
      {quick.map((e, i) => (
        <DropdownMenuItem
          key={i}
          title={`:${e.name}:`}
          onSelect={() => void toggleReaction(target.accountId, target.message, e)}
          className={cn(
            'relative size-8 justify-center p-0 text-[1.0625rem]',
            hasReacted(target.message, target.accountId, e) && 'bg-sky-500/15',
          )}
        >
          {e.imageUrl ? <img src={e.imageUrl} alt="" className="size-5 object-contain" /> : e.glyph}
          <Kbd className="absolute -right-0.5 -bottom-0.5 h-3.5 min-w-3.5 px-0.5 text-[0.625rem] leading-none">
            {REACTION_KEYS[i]}
          </Kbd>
        </DropdownMenuItem>
      ))}
    </div>
  )
}
