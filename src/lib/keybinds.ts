import { setApp, useApp, type AppState } from '@/state/store'
import { hasMod, isMac, modKey } from './platform'

/**
 * A key combination, as stored: modifiers, then the key's
 * `KeyboardEvent.code`, joined by "+". `Mod` is ⌘ on macOS and Ctrl
 * elsewhere; `Ctrl` is the macOS Control key. Codes name physical keys, so
 * a binding stays on the same key across keyboard layouts.
 * Examples: "Mod+KeyK", "Shift+KeyN", "Mod+Alt+ArrowUp".
 */
export type Chord = string

const ORG_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

export type CommandId =
  | 'palette'
  | 'search'
  | 'help'
  | 'settings'
  | 'sidebar.left'
  | 'sidebar.right'
  | 'view.prev'
  | 'view.next'
  | 'go.inbox'
  | 'go.recent'
  | 'go.mentions'
  | 'go.starred'
  | 'go.dms'
  | 'unread.next-topic'
  | 'unread.next-followed'
  | 'unread.next-dm'
  | 'column.prev'
  | 'column.next'
  | 'column.move-left'
  | 'column.move-right'
  | 'column.collapse'
  | 'column.mute'
  | 'compose.reply'
  | 'compose.new-topic'
  | 'compose.new-dm'
  | `org.${(typeof ORG_NUMBERS)[number]}`

export type CommandGroup = 'General' | 'Views' | 'Columns' | 'Composing' | 'Organizations'

/** Every command that a key can run, in the settings panel's order. src/hooks/useKeybinds.ts runs them. */
export const COMMANDS: { id: CommandId; label: string; group: CommandGroup }[] = [
  { id: 'palette', label: 'Command palette: search, actions, go to a view', group: 'General' },
  { id: 'search', label: 'Search messages', group: 'General' },
  { id: 'help', label: 'Keyboard shortcuts', group: 'General' },
  { id: 'settings', label: 'Settings', group: 'General' },
  { id: 'sidebar.left', label: 'Show or hide the left sidebar', group: 'General' },
  { id: 'sidebar.right', label: 'Show or hide the people list', group: 'General' },
  { id: 'view.prev', label: 'Previous view or channel', group: 'Views' },
  { id: 'view.next', label: 'Next view or channel', group: 'Views' },
  { id: 'go.inbox', label: 'Go to Inbox', group: 'Views' },
  { id: 'go.recent', label: 'Go to Recent conversations', group: 'Views' },
  { id: 'go.mentions', label: 'Go to Mentions', group: 'Views' },
  { id: 'go.starred', label: 'Go to Starred messages', group: 'Views' },
  { id: 'go.dms', label: 'Go to Direct messages', group: 'Views' },
  { id: 'unread.next-topic', label: 'Next unread topic', group: 'Views' },
  { id: 'unread.next-followed', label: 'Next unread followed topic', group: 'Views' },
  { id: 'unread.next-dm', label: 'Next unread direct message', group: 'Views' },
  { id: 'column.prev', label: 'Previous column', group: 'Columns' },
  { id: 'column.next', label: 'Next column', group: 'Columns' },
  { id: 'column.move-left', label: 'Move the focused column left (pins it)', group: 'Columns' },
  { id: 'column.move-right', label: 'Move the focused column right (pins it)', group: 'Columns' },
  { id: 'column.collapse', label: 'Collapse the focused column', group: 'Columns' },
  { id: 'column.mute', label: 'Mute or unmute the focused topic', group: 'Columns' },
  { id: 'compose.reply', label: 'Reply in the focused column', group: 'Composing' },
  { id: 'compose.new-topic', label: 'New topic in the current channel', group: 'Composing' },
  { id: 'compose.new-dm', label: 'New direct message', group: 'Composing' },
  ...ORG_NUMBERS.map((n) => ({ id: `org.${n}` as const, label: `Switch to organization ${n}`, group: 'Organizations' as const })),
]

export type KeybindProfile = 'zoop' | 'zulip'

type Profile = {
  label: string
  description: string
  /** Typing a character outside a text field types it into a composer (see useTypeToFocus). */
  typeToFocus: boolean
  bindings: Partial<Record<CommandId, Chord[]>>
}

const ZOOP_BINDINGS: Profile['bindings'] = {
  palette: ['Mod+KeyK'],
  search: ['Mod+KeyF'],
  settings: ['Mod+Comma'],
  'sidebar.left': ['Mod+Backslash'],
  'sidebar.right': ['Mod+Shift+Backslash'],
  'view.prev': ['Mod+Alt+ArrowUp'],
  'view.next': ['Mod+Alt+ArrowDown'],
  'column.prev': ['Mod+ArrowLeft'],
  'column.next': ['Mod+ArrowRight'],
  'column.move-left': ['Mod+Shift+ArrowLeft'],
  'column.move-right': ['Mod+Shift+ArrowRight'],
  'column.collapse': ['Mod+Period'],
  ...Object.fromEntries(ORG_NUMBERS.map((n) => [`org.${n}`, [`Mod+Digit${n}`]])),
}

export const PROFILES: Record<KeybindProfile, Profile> = {
  zoop: {
    label: 'Zoop',
    description: 'Shortcuts use a modifier key, and typing anywhere goes to a composer.',
    typeToFocus: true,
    bindings: ZOOP_BINDINGS,
  },
  zulip: {
    label: 'Zulip',
    description: "Zoop's shortcuts, plus the single keys of Zulip's web app. Typing goes to a composer only after you open one.",
    typeToFocus: false,
    bindings: {
      ...ZOOP_BINDINGS,
      search: ['Mod+KeyF', 'Slash'],
      help: ['Shift+Slash'],
      'view.prev': ['Mod+Alt+ArrowUp', 'Shift+KeyA'],
      'view.next': ['Mod+Alt+ArrowDown', 'Shift+KeyD'],
      'go.inbox': ['Shift+KeyI'],
      'go.recent': ['KeyT'],
      'go.mentions': ['Mod+Shift+Digit2'],
      'go.starred': ['Shift+Digit8'],
      'go.dms': ['Shift+KeyP'],
      'unread.next-topic': ['KeyN'],
      'unread.next-followed': ['Shift+KeyN'],
      'unread.next-dm': ['KeyP'],
      'column.mute': ['Shift+KeyM'],
      'compose.reply': ['KeyR', 'Enter'],
      'compose.new-topic': ['KeyC'],
      'compose.new-dm': ['KeyX'],
    },
  },
}

// --- Resolving -----------------------------------------------------------------------

type KeybindState = Pick<AppState, 'keybindProfile' | 'keybindOverrides'>

// One empty list, so that store selectors that return it compare equal.
const NO_CHORDS: Chord[] = []

/** The keys of a command: the user's own when they changed them, else the profile's. */
export function chordsFor(state: KeybindState, id: CommandId): Chord[] {
  return state.keybindOverrides[id] ?? PROFILES[state.keybindProfile].bindings[id] ?? NO_CHORDS
}

let lookup: { from: KeybindState; byChord: Map<Chord, CommandId> } | null = null

/** The command that a chord runs, if any. */
export function commandFor(state: KeybindState, chord: Chord): CommandId | undefined {
  // Immer replaces the overrides object on each change, so comparing references finds changes.
  if (
    !lookup ||
    lookup.from.keybindProfile !== state.keybindProfile ||
    lookup.from.keybindOverrides !== state.keybindOverrides
  ) {
    const byChord = new Map<Chord, CommandId>()
    for (const c of COMMANDS) for (const k of chordsFor(state, c.id)) if (!byChord.has(k)) byChord.set(k, c.id)
    lookup = { from: { keybindProfile: state.keybindProfile, keybindOverrides: state.keybindOverrides }, byChord }
  }
  return lookup.byChord.get(chord)
}

export const typeToFocusOn = (state: KeybindState) => PROFILES[state.keybindProfile].typeToFocus

// --- Chords ----------------------------------------------------------------------------

const MODIFIER_CODES = /^(Shift|Control|Alt|Meta|OS)(Left|Right)?$|^(CapsLock|Fn|FnLock)$/

/** The chord of a key press, or null for a modifier on its own or a combination Zoop does not bind. */
export function chordOf(e: KeyboardEvent): Chord | null {
  if (!e.code || MODIFIER_CODES.test(e.code)) return null
  // The Windows or Super key belongs to the system outside macOS.
  if (!isMac && e.metaKey) return null
  const parts: string[] = []
  if (hasMod(e)) parts.push('Mod')
  if (isMac && e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(e.code)
  return parts.join('+')
}

/** True for a chord without Mod, Ctrl or Alt. These only run outside text fields. */
export const isBareChord = (chord: Chord) => !/(^|\+)(Mod|Ctrl|Alt)\+/.test(chord)

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Period: '.',
  Comma: ',',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
}

/** The keys of a chord as they show, modifiers first, as in ["⌘", "⇧", "←"]. */
function chordKeys(chord: Chord): string[] {
  const parts = chord.split('+')
  const code = parts.pop()!
  const mods = new Set(parts)
  const key = KEY_LABELS[code] ?? code.replace(/^(Key|Digit|Numpad)/, '')
  return [
    ...(mods.has('Mod') ? [modKey] : []),
    ...(mods.has('Ctrl') ? ['⌃'] : []),
    ...(mods.has('Alt') ? ['⌥'] : []),
    ...(mods.has('Shift') ? ['⇧'] : []),
    key,
  ]
}

/**
 * How a chord shows: run together in menus, as in "⌘⇧←", or with spaces
 * between the keys in the settings panel, as in "Ctrl ⇧ ←".
 */
export function formatChord(chord: Chord, spaced = false): string {
  return chordKeys(chord).join(spaced ? ' ' : '')
}

/** The first key of a command as menus show it, or undefined when it has none. */
export function keybindHint(id: CommandId): string | undefined {
  const chord = chordsFor(useApp.getState(), id)[0]
  return chord && formatChord(chord)
}

export function useKeybindHint(id: CommandId): string | undefined {
  const chord = useApp((s) => chordsFor(s, id)[0])
  return chord && formatChord(chord)
}

// --- Focus -------------------------------------------------------------------------------

/** Elements that take typing themselves. */
const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]'
/** Layers above the app: dialogs, the image viewer, menus. Typing there must not leave them. */
const LAYER = '[role="dialog"], [aria-modal="true"], [role="menu"]'

/** True while a text field has focus or a layer is open: then keys without a modifier keep their usual meaning. */
export function keysTakenElsewhere(): boolean {
  return !!document.activeElement?.closest(EDITABLE) || !!document.querySelector(LAYER)
}

// --- Changing bindings ----------------------------------------------------------------

let recording = false

/** While the settings panel records a key, keys run no commands. */
export function setRecordingKeybind(on: boolean): void {
  recording = on
}

export const isRecordingKeybind = () => recording

export function setKeybindProfile(profile: KeybindProfile): void {
  setApp((s) => void (s.keybindProfile = profile))
}

/**
 * Gives a command these keys. A key that another command had moves to this
 * one. Returns the labels of the commands that lost a key.
 */
export function setChords(id: CommandId, chords: Chord[]): string[] {
  const state = useApp.getState()
  const taken = COMMANDS.filter((c) => c.id !== id && chordsFor(state, c.id).some((k) => chords.includes(k)))
  setApp((s) => {
    const overrides = { ...s.keybindOverrides, [id]: chords }
    for (const c of taken) overrides[c.id] = chordsFor(state, c.id).filter((k) => !chords.includes(k))
    s.keybindOverrides = overrides
  })
  return taken.map((c) => c.label)
}

/** Back to the profile's keys, for one command or, without an id, for all. */
export function resetChords(id?: CommandId): void {
  setApp((s) => {
    if (!id) s.keybindOverrides = {}
    else {
      const { [id]: _, ...rest } = s.keybindOverrides
      s.keybindOverrides = rest
    }
  })
}
