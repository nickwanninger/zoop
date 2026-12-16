import { Bell, Keyboard, LogOut, Palette, Plus, RotateCcw, Users, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { RealmIcon } from '@/components/shell/Identity'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { ui } from '@/components/dialogs/ui'
import { useEmojiTable } from '@/hooks/useEmoji'
import { Switch } from '@/components/ui/switch'
import {
  chordOf,
  chordsFor,
  COMMANDS,
  formatChord,
  PROFILES,
  resetChords,
  setChords,
  setKeybindProfile,
  setRecordingKeybind,
  type CommandId,
  type KeybindProfile,
} from '@/lib/keybinds'
import { TEXT_SCALES } from '@/lib/text-scale'
import { cn } from '@/lib/utils'
import { clientFor, setLayout, signOut } from '@/state/actions'
import { optimistic } from '@/state/optimistic'
import { DEFAULT_QUICK_REACTIONS, setApp, useActiveAccount, useApp, type SoundSetting, type ThemeSetting } from '@/state/store'
import { platform } from '@/platform'
import type { NotificationState } from '@/platform/types'
import type { NotificationSettings } from '@/zulip/types'
import { PanelRow, PanelSection } from './PanelHost'
import { closePanels, openPanel, type SettingsSection } from './panel-store'

const SECTIONS: { id: SettingsSection; label: string; icon: typeof Bell }[] = [
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: Keyboard },
  { id: 'organizations', label: 'Organizations', icon: Users },
]

export function SettingsPanel({ section }: { section: SettingsSection }) {
  return (
    <>
      {/* On a phone the section list is a row of tabs above the content. */}
      <nav className="w-48 shrink-0 space-y-px border-r bg-shell/40 p-2 max-md:flex max-md:w-full max-md:gap-1 max-md:space-y-0 max-md:overflow-x-auto max-md:border-r-0 max-md:border-b">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            onClick={() => openPanel({ kind: 'settings', section: s.id }, true)}
            className={cn(
              'flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] text-muted-foreground hover:bg-foreground/5 hover:text-foreground max-md:w-auto max-md:shrink-0',
              section === s.id && 'bg-foreground/10 font-medium text-foreground',
            )}
          >
            <s.icon className="size-4" />
            {s.label}
          </button>
        ))}
      </nav>
      <div className="min-w-0 flex-1 space-y-6 overflow-y-auto p-5">
        {section === 'notifications' && <NotificationSettingsView />}
        {section === 'appearance' && <AppearanceSettings />}
        {section === 'shortcuts' && <ShortcutList />}
        {section === 'organizations' && <Organizations />}
      </div>
    </>
  )
}

/** In a browser, the settings name browser things: a tab, not a dock icon. */
const web = platform.kind === 'web'

// --- Notifications -----------------------------------------------------------------

type BoolSetting = {
  [K in keyof NotificationSettings]: NotificationSettings[K] extends boolean ? K : never
}[keyof NotificationSettings]

const BADGE_OPTIONS = [
  { value: 1, label: 'All unread messages' },
  { value: 2, label: 'DMs, mentions and followed topics' },
  { value: 3, label: 'DMs and mentions' },
  { value: 4, label: 'None' },
]

/** Saves a setting to the server; the change shows at once. */
function saveSetting(accountId: string, property: keyof NotificationSettings, value: boolean | number, before: boolean | number) {
  const event = (v: boolean | number) => ({ type: 'user_settings', op: 'update', property, value: v })
  void optimistic(accountId, event(value), event(before), () => clientFor(accountId)!.updateSettings({ [property]: value })).catch(
    (err) => toast.error('Setting not saved', { description: err instanceof Error ? err.message : String(err) }),
  )
}

function NotificationSettingsView() {
  const account = useActiveAccount()
  const settings = useApp((s) => (account ? s.sessions[account.id]?.settings : undefined))
  if (!account || !settings) return <p className="text-muted-foreground">Not connected.</p>

  const toggle = (property: BoolSetting, label: string, description?: string) => (
    <PanelRow label={label} description={description}>
      <Switch
        checked={settings[property]}
        onCheckedChange={(v) => saveSetting(account.id, property, v, settings[property])}
      />
    </PanelRow>
  )

  return (
    <>
      <p className="text-[0.75rem] text-muted-foreground">
        These are your Zulip settings for {account.realmName}; the web app and mobile apps use them too.
      </p>
      <PanelSection title="Permission">
        <PermissionRow />
      </PanelSection>
      <PanelSection title={web ? 'Notifications' : 'Desktop notifications'}>
        {toggle('enable_desktop_notifications', 'Direct messages and mentions')}
        {toggle('enable_followed_topic_desktop_notifications', 'Followed topics')}
        {toggle('enable_stream_desktop_notifications', 'Channel messages', 'Channels can override this in their settings.')}
        {toggle('wildcard_mentions_notify', 'Notify for @all and @everyone mentions')}
        {toggle('pm_content_in_desktop_notifications', 'Show message text in DM notifications')}
      </PanelSection>
      <PanelSection title="Sounds">
        {toggle('enable_sounds', 'Direct messages and mentions')}
        {toggle('enable_followed_topic_audible_notifications', 'Followed topics')}
        {toggle('enable_stream_audible_notifications', 'Channel messages')}
      </PanelSection>
      <PanelSection
        title={web ? 'Unread count in the tab title' : 'Dock badge'}
        description={web ? 'What the number before the page title counts.' : 'What the unread count on the app icon counts.'}
      >
        {BADGE_OPTIONS.map((o) => (
          <PanelRow key={o.value} label={o.label}>
            <input
              type="radio"
              name="badge"
              checked={settings.desktop_icon_count_display === o.value}
              onChange={() => saveSetting(account.id, 'desktop_icon_count_display', o.value, settings.desktop_icon_count_display)}
              className="size-4 accent-foreground"
            />
          </PanelRow>
        ))}
      </PanelSection>
    </>
  )
}

/** Whether the system or the browser lets Zoop show notifications, with a button to ask. */
function PermissionRow() {
  const [state, setState] = useState<NotificationState | null>(null)
  useEffect(() => {
    void platform.notificationPermission.get().then(setState)
  }, [])
  const where = platform.kind === 'web' ? 'this browser' : 'this computer'
  const description =
    state === 'granted'
      ? `Zoop can show notifications on ${where}.`
      : state === 'denied'
        ? platform.kind === 'web'
          ? "Blocked. Allow notifications for this site in the browser's site settings."
          : 'Blocked. Allow notifications for Zoop in the system settings.'
        : state === 'unsupported'
          ? 'This browser does not support notifications.'
          : `Zoop cannot show notifications on ${where} yet.`
  return (
    <PanelRow label={platform.kind === 'web' ? 'Browser notifications' : 'System notifications'} description={description}>
      {state === 'default' && (
        <Button size="sm" onClick={() => void platform.notificationPermission.request().then(setState)}>
          Turn on
        </Button>
      )}
    </PanelRow>
  )
}

// --- Appearance --------------------------------------------------------------------

const THEMES: [ThemeSetting, string][] = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
]

/** The quick reactions at the top of a message's menu. Each slot opens the emoji picker. */
function QuickReactionSettings() {
  const names = useApp((s) => s.quickReactions)
  const accountId = useApp((s) => s.activeAccountId) ?? undefined
  const table = useEmojiTable(accountId)
  const isDefault = names.join() === DEFAULT_QUICK_REACTIONS.join()

  async function pick(slot: number) {
    if (!accountId) return
    const emoji = await ui.pickEmoji(accountId)
    if (emoji) setApp((s) => void (s.quickReactions[slot] = emoji.name))
  }

  return (
    <PanelSection
      title="Quick reactions"
      description="The emoji at the top of a message's menu, with keys 1 to 5, on this device. Click one to change it."
    >
      <div className="flex items-center gap-1 p-2">
        {names.map((name, i) => {
          const e = table?.get(name)
          return (
            <button
              key={i}
              onClick={() => void pick(i)}
              disabled={!accountId}
              title={`:${name}:`}
              className="relative flex size-9 items-center justify-center rounded-md text-[1.25rem] hover:bg-foreground/5 disabled:opacity-50"
            >
              {e?.imageUrl ? <img src={e.imageUrl} alt="" className="size-6 object-contain" /> : (e?.glyph ?? '?')}
              <Kbd className="absolute -right-0.5 -bottom-0.5 h-3.5 min-w-3.5 px-0.5 text-[0.625rem] leading-none">{i + 1}</Kbd>
            </button>
          )
        })}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={isDefault}
          onClick={() => setApp((s) => void (s.quickReactions = DEFAULT_QUICK_REACTIONS))}
        >
          Reset
        </Button>
      </div>
    </PanelSection>
  )
}

const SOUND_OPTIONS: { value: SoundSetting; label: string; description: string }[] = [
  { value: 'all', label: 'Everywhere', description: 'Messages in all channels and direct messages.' },
  { value: 'view', label: 'Open channel', description: 'Messages in the channel, or the direct messages, that the view shows.' },
  { value: 'off', label: 'Off', description: 'No message sounds.' },
]

function AppearanceSettings() {
  const layout = useApp((s) => s.layout)
  const textScale = useApp((s) => s.textScale)
  const theme = useApp((s) => s.theme)
  const density = useApp((s) => s.messageDensity)
  const left = useApp((s) => s.leftSidebarOpen)
  const right = useApp((s) => s.rightSidebarOpen)
  const sounds = useApp((s) => s.messageSounds)
  return (
    <>
      <PanelSection title="Theme" description="Light or dark colors, on this device. System follows the operating system.">
        <div className="flex items-center gap-1 p-2">
          {THEMES.map(([value, label]) => (
            <button
              key={value}
              onClick={() => setApp((s) => void (s.theme = value))}
              aria-pressed={theme === value}
              className={cn(
                'flex h-8 flex-1 items-center justify-center rounded-md text-[0.75rem] text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground',
                theme === value && 'bg-foreground/10 font-medium text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </PanelSection>
      <PanelSection title="Text size" description="The size of text and spacing everywhere in Zoop, on this device.">
        <div className="flex items-center gap-1 p-2">
          {TEXT_SCALES.map((scale) => (
            <button
              key={scale}
              onClick={() => setApp((s) => void (s.textScale = scale))}
              aria-pressed={textScale === scale}
              className={cn(
                'flex h-8 flex-1 items-center justify-center rounded-md text-[0.75rem] text-muted-foreground tabular-nums transition-colors hover:bg-foreground/5 hover:text-foreground',
                textScale === scale && 'bg-foreground/10 font-medium text-foreground',
              )}
            >
              {scale === 1 ? 'Default' : `${scale * 100}%`}
            </button>
          ))}
        </div>
      </PanelSection>
      <QuickReactionSettings />
      <PanelSection title="Messages" description="How messages show, on this device.">
        <PanelRow label="Default" description="Profile pictures, and space between senders.">
          <input
            type="radio"
            name="density"
            checked={density === 'default'}
            onChange={() => setApp((s) => void (s.messageDensity = 'default'))}
            className="size-4 accent-foreground"
          />
        </PanelRow>
        <PanelRow label="Compact" description="No profile pictures, and less space: more messages fit on the screen.">
          <input
            type="radio"
            name="density"
            checked={density === 'compact'}
            onChange={() => setApp((s) => void (s.messageDensity = 'compact'))}
            className="size-4 accent-foreground"
          />
        </PanelRow>
        <PanelRow label="Bubbles" description="Chat bubbles, as in messaging apps: your messages on the right.">
          <input
            type="radio"
            name="density"
            checked={density === 'bubbles'}
            onChange={() => setApp((s) => void (s.messageDensity = 'bubbles'))}
            className="size-4 accent-foreground"
          />
        </PanelRow>
      </PanelSection>
      <PanelSection title="Layout" description="How a view shows its conversations.">
        <PanelRow label="Columns" description="All conversations side by side.">
          <input type="radio" name="layout" checked={layout === 'columns'} onChange={() => setLayout('columns')} className="size-4 accent-foreground" />
        </PanelRow>
        <PanelRow label="Focus" description="One conversation, full width.">
          <input type="radio" name="layout" checked={layout === 'focus'} onChange={() => setLayout('focus')} className="size-4 accent-foreground" />
        </PanelRow>
      </PanelSection>
      <PanelSection title="Sidebars">
        <PanelRow label="Channels and conversations">
          <Switch checked={left} onCheckedChange={(v) => setApp((s) => void (s.leftSidebarOpen = v))} />
        </PanelRow>
        <PanelRow label="People">
          <Switch checked={right} onCheckedChange={(v) => setApp((s) => void (s.rightSidebarOpen = v))} />
        </PanelRow>
      </PanelSection>
      <PanelSection
        title="Message sounds"
        description="A click when a message arrives, your own messages included, on this device. Muted channels and topics make no sound."
      >
        {SOUND_OPTIONS.map((o) => (
          <PanelRow key={o.value} label={o.label} description={o.description}>
            <input
              type="radio"
              name="message-sounds"
              checked={sounds === o.value}
              onChange={() => setApp((s) => void (s.messageSounds = o.value))}
              className="size-4 accent-foreground"
            />
          </PanelRow>
        ))}
      </PanelSection>
    </>
  )
}

// --- Shortcuts ---------------------------------------------------------------------

/** Keys that the composer handles itself. They cannot be changed. */
const COMPOSER_KEYS: { keys: string; action: string }[] = [
  { keys: 'Enter', action: 'Send the message' },
  { keys: '⇧ Enter', action: 'New line in the message' },
  { keys: 'Esc', action: 'Leave the composer, close a menu or dialog' },
]

const GROUPS = [...new Set(COMMANDS.map((c) => c.group))]

function ShortcutList() {
  const profile = useApp((s) => s.keybindProfile)
  const changed = useApp((s) => Object.keys(s.keybindOverrides).length > 0)
  const [recording, setRecording] = useState<CommandId | null>(null)

  // The next key press becomes a key of the command. Escape cancels.
  useEffect(() => {
    if (!recording) return
    setRecordingKeybind(true)
    function onKeyDown(e: KeyboardEvent) {
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'Escape' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) return setRecording(null)
      const chord = chordOf(e)
      if (!chord) return
      const current = chordsFor(useApp.getState(), recording!)
      const lost = setChords(recording!, [...current.filter((k) => k !== chord), chord])
      if (lost.length) toast(`${formatChord(chord, true)} no longer runs “${lost.join('”, “')}”`)
      setRecording(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      setRecordingKeybind(false)
    }
  }, [recording])

  return (
    <>
      <PanelSection title="Shortcut set" description="Start from one set, then change any key below. Your changes apply to either set.">
        {(Object.keys(PROFILES) as KeybindProfile[]).map((p) => (
          <PanelRow key={p} label={PROFILES[p].label} description={PROFILES[p].description}>
            <input
              type="radio"
              name="keybind-profile"
              checked={profile === p}
              onChange={() => setKeybindProfile(p)}
              className="size-4 accent-foreground"
            />
          </PanelRow>
        ))}
      </PanelSection>
      {GROUPS.map((group) => (
        <PanelSection key={group} title={group}>
          {COMMANDS.filter((c) => c.group === group).map((c) => (
            <ShortcutRow
              key={c.id}
              id={c.id}
              label={c.label}
              recording={recording === c.id}
              onRecord={() => setRecording(recording === c.id ? null : c.id)}
            />
          ))}
        </PanelSection>
      ))}
      <PanelSection title="In the composer">
        {COMPOSER_KEYS.map((s) => (
          <PanelRow key={s.keys} label={s.action}>
            <Kbd>{s.keys}</Kbd>
          </PanelRow>
        ))}
      </PanelSection>
      {changed && (
        <Button variant="outline" size="sm" onClick={() => resetChords()}>
          <RotateCcw />
          Reset all shortcuts to the {PROFILES[profile].label} set
        </Button>
      )}
    </>
  )
}

function ShortcutRow(props: { id: CommandId; label: string; recording: boolean; onRecord: () => void }) {
  const chords = useApp((s) => chordsFor(s, props.id))
  const changed = useApp((s) => props.id in s.keybindOverrides)
  return (
    <PanelRow label={props.label}>
      <div className="flex flex-wrap items-center justify-end gap-1">
        {chords.map((chord) => (
          <span key={chord} className="group/chord relative">
            <Kbd>{formatChord(chord, true)}</Kbd>
            <button
              aria-label={`Remove ${formatChord(chord, true)}`}
              onClick={() => setChords(props.id, chords.filter((k) => k !== chord))}
              className="absolute -top-1.5 -right-1.5 hidden size-3.5 items-center justify-center rounded-full bg-foreground text-background group-hover/chord:flex"
            >
              <X className="size-2.5" />
            </button>
          </span>
        ))}
        <Button variant={props.recording ? 'secondary' : 'ghost'} size="xs" onClick={props.onRecord}>
          {props.recording ? 'Press a key…' : chords.length ? <Plus /> : 'Add key'}
        </Button>
        {changed && (
          <Button variant="ghost" size="icon-xs" aria-label="Reset to the set's keys" onClick={() => resetChords(props.id)}>
            <RotateCcw />
          </Button>
        )}
      </div>
    </PanelRow>
  )
}

// --- Organizations -----------------------------------------------------------------

function Organizations() {
  const accounts = useApp((s) => s.accounts)
  return (
    <>
      <PanelSection title="Organizations" description="Zoop stays connected to each of them.">
        {accounts.map((a) => (
          <PanelRow key={a.id} label={a.realmName} description={`${a.email} · ${new URL(a.realmUrl).host}`}>
            <RealmIcon src={a.realmIcon} name={a.realmName} className="order-first size-6" />
            <Button variant="ghost" size="sm" onClick={() => void signOut(a.id)}>
              <LogOut />
              Sign out
            </Button>
          </PanelRow>
        ))}
      </PanelSection>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          closePanels()
          setApp((s) => void (s.addingAccount = true))
        }}
      >
        <Plus />
        Add organization
      </Button>
    </>
  )
}
