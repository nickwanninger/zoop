import type { ChannelFolder, Subscription } from '@/zulip/types'
import { FIXED_VIEWS, streamView, type Session, type ViewKey } from './store'

export type ChannelGroup = { id: string; title: string; subs: Subscription[] }

const byName = (a: Subscription, b: Subscription) => a.name.localeCompare(b.name)

/**
 * Sidebar sections of channels, in display order: pinned channels, then one
 * section per channel folder, then channels without a folder.
 */
export function channelGroups(
  subscriptions: Record<number, Subscription> | undefined,
  channelFolders: ChannelFolder[] | undefined,
): ChannelGroup[] {
  if (!subscriptions) return []
  const subs = Object.values(subscriptions)
  const groups: ChannelGroup[] = []

  const pinned = subs.filter((s) => s.pin_to_top).sort(byName)
  if (pinned.length) groups.push({ id: 'pinned', title: 'Pinned', subs: pinned })

  const rest = subs.filter((s) => !s.pin_to_top)
  const folders = (channelFolders ?? [])
    .filter((f) => !f.is_archived)
    .sort((a, b) => (a.order ?? a.id) - (b.order ?? b.id))
  const folderIds = new Set(folders.map((f) => f.id))
  for (const folder of folders) {
    const inFolder = rest.filter((s) => s.folder_id === folder.id).sort(byName)
    if (inFolder.length) groups.push({ id: `folder:${folder.id}`, title: folder.name, subs: inFolder })
  }

  const other = rest.filter((s) => s.folder_id == null || !folderIds.has(s.folder_id)).sort(byName)
  if (other.length) groups.push({ id: 'other', title: folders.length ? 'Other' : 'Channels', subs: other })
  return groups
}

/** Every view in sidebar order: fixed views, DMs, then channels. Muted channels come last in their group. */
export function viewOrder(session: Session | undefined): ViewKey[] {
  const order: ViewKey[] = [...FIXED_VIEWS, 'dm']
  for (const g of channelGroups(session?.subscriptions, session?.folders)) {
    const sorted = [...g.subs].sort((a, b) => Number(a.is_muted) - Number(b.is_muted))
    for (const s of sorted) order.push(streamView(s.stream_id))
  }
  return order
}
