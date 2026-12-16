import { AtSign, Clock, Hash, Inbox, Lock, MessagesSquare, Pin, Search, Star, type LucideIcon } from 'lucide-react'
import { viewStreamId, type Session, type ViewKey } from '@/state/store'

export type ViewMeta = { title: string; icon: LucideIcon; color?: string }

/** Title, icon and color of a view, for headers, the sidebar and the palette. */
export function viewMeta(view: ViewKey, session: Session | undefined): ViewMeta {
  const streamId = viewStreamId(view)
  if (streamId !== null) {
    const sub = session?.subscriptions[streamId]
    return { title: sub?.name ?? 'Unknown channel', icon: sub?.invite_only ? Lock : Hash, color: sub?.color }
  }
  switch (view) {
    case 'dm':
      return { title: 'Direct messages', icon: MessagesSquare }
    case 'inbox':
      return { title: 'Inbox', icon: Inbox }
    case 'pinned-topics':
      return { title: 'Pinned Topics', icon: Pin }
    case 'recent':
      return { title: 'Recent conversations', icon: Clock }
    case 'mentions':
      return { title: 'Mentions', icon: AtSign }
    case 'starred':
      return { title: 'Starred messages', icon: Star }
  }
  return { title: `Search: ${view.slice('search:'.length)}`, icon: Search }
}
