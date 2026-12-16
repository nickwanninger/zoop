import { useEffect } from 'react'
import { toast } from 'sonner'
import { actionsFor, runAction } from '@/actions/registry'
import type { TargetOf } from '@/actions/types'
import { openPanel } from '@/components/panels/panel-store'
import { focusColumnComposer, getDisplayedOrder, scrollColumnIntoView, typingTarget } from '@/lib/column-focus'
import { chordOf, commandFor, isBareChord, isRecordingKeybind, keysTakenElsewhere, type CommandId } from '@/lib/keybinds'
import {
  focusColumn,
  moveViewSelection,
  pinColumn,
  revealColumn,
  selectView,
  setCollapsed,
  setDraftOpen,
  setPinnedOrder,
  switchAccount,
} from '@/state/actions'
import { nextUnreadDm, nextUnreadTopic } from '@/state/next-unread'
import { computeStrip, viewEntries } from '@/state/strip'
import {
  effectiveLayout,
  setApp,
  streamView,
  useApp,
  viewStreamId,
  type AppState,
  type ViewKey,
} from '@/state/store'
import { viewOrder } from '@/state/subscriptions'

/**
 * Runs the command bound to each key press (see src/lib/keybinds.ts for the
 * commands and their keys). A command returns false when it does not apply
 * right now; the key then keeps its usual meaning.
 */
export function useKeybinds(): void {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.isComposing || isRecordingKeybind()) return
      const chord = chordOf(e)
      if (!chord) return
      const state = useApp.getState()
      const id = commandFor(state, chord)
      if (!id) return
      // A key without a modifier types in a text field, and works a focused button or menu.
      if (isBareChord(chord) && (keysTakenElsewhere() || (e.code === 'Enter' && pressable()))) return
      if (COMMANDS[id](state)) e.preventDefault()
    }

    // Capture phase, so that text fields do not consume the shortcuts first.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}

const pressable = () => !!document.activeElement?.closest('button, a[href], [role="button"], [role="option"], summary')

/** Runs `fn` with the active account, or returns false without one. */
const withAccount =
  (fn: (accountId: string, state: AppState) => boolean | void) =>
  (state: AppState): boolean => {
    const accountId = state.activeAccountId
    return accountId ? fn(accountId, state) !== false : false
  }

const goTo = (view: ViewKey) => withAccount((accountId) => selectView(accountId, view))

const COMMANDS: Record<CommandId, (state: AppState) => boolean> = {
  palette: () => {
    setApp((s) => void (s.paletteOpen = !s.paletteOpen))
    return true
  },
  search: () => {
    setApp((s) => void (s.paletteOpen = !s.paletteOpen))
    return true
  },
  help: () => {
    openPanel({ kind: 'settings', section: 'shortcuts' })
    return true
  },
  settings: () => {
    openPanel({ kind: 'settings', section: 'notifications' })
    return true
  },
  'sidebar.left': () => {
    setApp((s) => void (s.leftSidebarOpen = !s.leftSidebarOpen))
    return true
  },
  'sidebar.right': () => {
    setApp((s) => void (s.rightSidebarOpen = !s.rightSidebarOpen))
    return true
  },

  'view.prev': withAccount((accountId, state) => moveViewSelection(accountId, viewOrder(state.sessions[accountId]), -1)),
  'view.next': withAccount((accountId, state) => moveViewSelection(accountId, viewOrder(state.sessions[accountId]), 1)),
  'go.inbox': goTo('inbox'),
  'go.recent': goTo('recent'),
  'go.mentions': goTo('mentions'),
  'go.starred': goTo('starred'),
  'go.dms': goTo('dm'),
  'unread.next-topic': withAccount((accountId, state) => goToNextUnreadTopic(accountId, state, false)),
  'unread.next-followed': withAccount((accountId, state) => goToNextUnreadTopic(accountId, state, true)),
  'unread.next-dm': withAccount((accountId, state) => {
    const session = state.sessions[accountId]
    if (!session) return false
    const current = state.activeView[accountId] === 'dm' ? (state.focusedColumn[accountId] ?? null) : null
    const key = nextUnreadDm(session, current)
    if (!key) return void toast('No unread direct messages')
    goToColumn(accountId, 'dm', key)
  }),

  'column.prev': withAccount((accountId) => moveColumnFocus(accountId, -1)),
  'column.next': withAccount((accountId) => moveColumnFocus(accountId, 1)),
  'column.move-left': withAccount((accountId) => moveFocusedColumn(accountId, -1)),
  'column.move-right': withAccount((accountId) => moveFocusedColumn(accountId, 1)),
  'column.collapse': withAccount((accountId, state) => {
    if (effectiveLayout(state, accountId) !== 'columns') return false
    const key = state.focusedColumn[accountId]
    if (!key || !getDisplayedOrder().includes(key)) return false
    moveColumnFocus(accountId, 1)
    setCollapsed(accountId, key, true)
  }),
  'column.mute': withAccount((accountId, state) => {
    const target = focusedColumnTarget(accountId, state)
    const action = target && actionsFor(target).find((a) => a.id === 'column.mute')
    if (!target || !action) return false
    void runAction(action, target)
  }),

  'compose.reply': withAccount((accountId, state) => {
    const main = document.querySelector('main')
    const key = main && typingTarget(state.focusedColumn[accountId] ?? null, main.getBoundingClientRect())
    if (!key) return false
    focusColumnComposer(key)
  }),
  'compose.new-topic': withAccount((accountId, state) => {
    // In a view across channels, the focused conversation's channel.
    const view = state.activeView[accountId]
    const narrow = focusedColumnTarget(accountId, state)?.entry.narrow
    const streamId = viewStreamId(view) ?? (narrow?.kind === 'stream' ? narrow.streamId : null)
    if (streamId === null) return false
    selectView(accountId, streamView(streamId))
    setDraftOpen(accountId, true)
  }),
  'compose.new-dm': withAccount((accountId) => {
    selectView(accountId, 'dm')
    setDraftOpen(accountId, true)
  }),

  'org.1': (state) => switchToOrg(state, 1),
  'org.2': (state) => switchToOrg(state, 2),
  'org.3': (state) => switchToOrg(state, 3),
  'org.4': (state) => switchToOrg(state, 4),
  'org.5': (state) => switchToOrg(state, 5),
  'org.6': (state) => switchToOrg(state, 6),
  'org.7': (state) => switchToOrg(state, 7),
  'org.8': (state) => switchToOrg(state, 8),
  'org.9': (state) => switchToOrg(state, 9),
}

function switchToOrg(state: AppState, n: number): boolean {
  const account = state.accounts[n - 1]
  if (!account) return false
  switchAccount(account.id)
  return true
}

/** The focused column, as the target of column actions. */
function focusedColumnTarget(accountId: string, state: AppState): TargetOf<'column'> | null {
  const view = state.activeView[accountId]
  const key = state.focusedColumn[accountId]
  if (!view || !key) return null
  const prefs = state.columnPrefs[accountId]
  const entry = viewEntries(state.sessions[accountId], view, prefs).find((e) => e.key === key)
  return entry ? { kind: 'column', accountId, entry } : null
}

/** Opens a conversation's column in a view and scrolls to it. The caret stays out, so that keys keep working. */
function goToColumn(accountId: string, view: ViewKey, key: string): void {
  selectView(accountId, view)
  revealColumn(accountId, key)
  // The column exists after the next render.
  requestAnimationFrame(() => scrollColumnIntoView(key))
}

function goToNextUnreadTopic(accountId: string, state: AppState, followedOnly: boolean): void {
  const session = state.sessions[accountId]
  if (!session) return
  const streamId = viewStreamId(state.activeView[accountId])
  const next = nextUnreadTopic(session, { streamId, key: state.focusedColumn[accountId] ?? null }, followedOnly)
  if (!next) return void toast(followedOnly ? 'No unread followed topics' : 'No unread topics')
  goToColumn(accountId, streamView(next.streamId), next.key)
}

function moveColumnFocus(accountId: string, delta: number): void {
  const order = getDisplayedOrder()
  if (order.length === 0) return
  const current = order.indexOf(useApp.getState().focusedColumn[accountId] ?? '')
  const next = current < 0 ? 0 : Math.max(0, Math.min(order.length - 1, current + delta))
  focusColumn(accountId, order[next])
  // In focus layout the column appears only after this render.
  requestAnimationFrame(() => focusColumnComposer(order[next]))
}

/** Moves the focused column among the pinned columns. An unpinned column gets pinned last. */
function moveFocusedColumn(accountId: string, delta: number): void {
  const state = useApp.getState()
  const key = state.focusedColumn[accountId]
  const view = state.activeView[accountId]
  if (!key || !view) return
  const prefs = state.columnPrefs[accountId]
  const pinned =
    view === 'pinned-topics'
      ? computeStrip(state.sessions[accountId], view, prefs).map((entry) => entry.key)
      : prefs?.[view]?.pinned ?? []
  const from = pinned.indexOf(key)

  if (from < 0) {
    if (delta < 0 && view !== 'pinned-topics') pinColumn(accountId, key)
  } else {
    const to = from + delta
    if (to < 0 || to >= pinned.length) return
    const next = [...pinned]
    next.splice(from, 1)
    next.splice(to, 0, key)
    setPinnedOrder(accountId, next)
  }
  requestAnimationFrame(() => focusColumnComposer(key))
}
