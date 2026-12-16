import type { Chord, CommandId, KeybindProfile } from '@/lib/keybinds'
import { platform } from '@/platform'
import { emptyPrefs, streamView, useApp, type Account, type ColumnPrefs, type Draft, type MessageDensity, type SoundSetting, type ThemeSetting, type ViewKey } from './store'

/** The part of AppState that survives a restart. API keys are not here. */
type Persisted = {
  version: 3
  accounts: Account[]
  activeAccountId: string | null
  activeView: Record<string, ViewKey | null>
  columnPrefs: Record<string, Partial<Record<ViewKey, ColumnPrefs>>>
  collapsedSections: Record<string, string[]>
  leftSidebarOpen: boolean
  rightSidebarOpen: boolean
  layout?: 'columns' | 'focus'
  drafts?: Record<string, Record<string, Draft>>
  textScale?: number
  messageDensity?: MessageDensity
  keybindProfile?: KeybindProfile
  keybindOverrides?: Partial<Record<CommandId, Chord[]>>
  theme?: ThemeSetting
  quickReactions?: string[]
  messageSounds?: SoundSetting
}

type Saved = Record<string, unknown> & { version?: number }

let loaded = false

export async function loadPersisted(): Promise<Partial<Persisted>> {
  const data = (await platform.storage.load()) as Saved | undefined
  loaded = true
  return migrate(data)
}

function migrate(data: Saved | undefined): Partial<Persisted> {
  if (!data) return {}
  if (data.version === 3) return data as Persisted

  const base: Partial<Persisted> = {
    accounts: data.accounts as Account[] | undefined,
    activeAccountId: data.activeAccountId as string | null | undefined,
    leftSidebarOpen: data.leftSidebarOpen as boolean | undefined,
    rightSidebarOpen: data.rightSidebarOpen as boolean | undefined,
  }
  if (data.version !== 2) return base // Version 1 layouts do not carry over.

  // Version 2 kept a stream id per account and topic prefs per stream id.
  type V2Prefs = { pinned: string[]; hidden: string[]; pulled: string[] }
  const activeStream = (data.activeStream ?? {}) as Record<string, number | null>
  const topicPrefs = (data.topicPrefs ?? {}) as Record<string, Record<string, V2Prefs>>
  base.activeView = Object.fromEntries(
    Object.entries(activeStream).map(([acct, id]) => [acct, id == null ? null : streamView(id)]),
  )
  base.columnPrefs = Object.fromEntries(
    Object.entries(topicPrefs).map(([acct, byStream]) => [
      acct,
      Object.fromEntries(
        Object.entries(byStream).map(([id, p]) => [streamView(Number(id)), { ...emptyPrefs(), ...p }]),
      ),
    ]),
  )
  return base
}

/** Column prefs of search views are temporary; they do not go to disk. */
const searchFreeCache = new WeakMap<object, Persisted['columnPrefs']>()
function withoutSearchViews(prefs: Persisted['columnPrefs']): Persisted['columnPrefs'] {
  // The same input gives the same output object, so the change check below stays cheap.
  let out = searchFreeCache.get(prefs)
  if (!out) {
    out = Object.fromEntries(
      Object.entries(prefs).map(([acct, byView]) => [
        acct,
        Object.fromEntries(Object.entries(byView ?? {}).filter(([view]) => !view.startsWith('search:'))),
      ]),
    )
    searchFreeCache.set(prefs, out)
  }
  return out
}

/** Writes the persisted slice to disk each time it changes. */
export function startPersisting(): () => void {
  let last: Persisted | null = null
  return useApp.subscribe((s) => {
    if (!s.hydrated || !loaded) return
    const data: Persisted = {
      version: 3,
      accounts: s.accounts,
      activeAccountId: s.activeAccountId,
      activeView: s.activeView,
      columnPrefs: withoutSearchViews(s.columnPrefs),
      collapsedSections: s.collapsedSections,
      leftSidebarOpen: s.leftSidebarOpen,
      rightSidebarOpen: s.rightSidebarOpen,
      layout: s.layout,
      drafts: s.drafts,
      textScale: s.textScale,
      messageDensity: s.messageDensity,
      keybindProfile: s.keybindProfile,
      keybindOverrides: s.keybindOverrides,
      theme: s.theme,
      quickReactions: s.quickReactions,
      messageSounds: s.messageSounds,
    }
    // Immer keeps references stable, so a shallow compare finds real changes.
    const changed =
      !last || (Object.keys(data) as (keyof Persisted)[]).some((k) => data[k] !== last![k])
    if (!changed) return
    last = data
    platform.storage.save(data)
  })
}

export const secrets = platform.secrets

// This module holds live state (connections, the store, the store file).
// A hot swap would leave that state split between two module copies, so a
// change to it reloads the page.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload())
