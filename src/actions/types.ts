import type { LucideIcon } from 'lucide-react'
import type { CommandId } from '@/lib/keybinds'
import type { NarrowSpec } from '@/state/narrow'
import type { StripEntry } from '@/state/strip'
import type { Message } from '@/zulip/types'

/** Something the user can act on: what a right-click or the palette applies to. */
export type Target =
  | { kind: 'message'; accountId: string; message: Message; spec: NarrowSpec }
  /** The selected messages of one column, ascending. */
  | { kind: 'messages'; accountId: string; messages: Message[]; spec: NarrowSpec }
  | { kind: 'column'; accountId: string; entry: StripEntry }
  | { kind: 'channel'; accountId: string; streamId: number }
  | { kind: 'user'; accountId: string; userId: number }
  | { kind: 'link'; href: string }
  | { kind: 'selection'; text: string }

export type TargetKind = Target['kind']
export type TargetOf<K extends TargetKind> = Extract<Target, { kind: K }>

/** One command. The context menu, the hover toolbar and the palette all show these. */
export type Action<K extends TargetKind = TargetKind> = {
  id: string
  kind: K
  label: string | ((t: TargetOf<K>) => string)
  icon?: LucideIcon
  /** Shortcut hint shown in menus, for a key that the system handles. */
  shortcut?: string
  /** The keyboard command whose current key appears in the menu. */
  keybind?: CommandId
  /** The one-letter key that runs it in the right-click menu. Without it, the menu gives it a free key. */
  menuKey?: string
  destructive?: boolean
  /** Without it, the action applies to every target of its kind. */
  when?: (t: TargetOf<K>) => boolean
  run: (t: TargetOf<K>) => void | Promise<void>
}

export const defineAction = <K extends TargetKind>(a: Action<K>): Action<K> => a

export function actionLabel<K extends TargetKind>(a: Action<K>, t: TargetOf<K>): string {
  return typeof a.label === 'function' ? a.label(t) : a.label
}
