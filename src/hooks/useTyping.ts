import { parseConvKey } from '@/state/narrow'
import { topicPolicy, useApp, type Session } from '@/state/store'

/** True when someone other than the user types in the conversation. */
function typingIn(session: Session | undefined, convKey: string): boolean {
  const byUser = session?.typing[convKey]
  return !!byUser && Object.values(byUser).some((typing) => !typing.paused)
}

/** True when someone types in the conversation (a topic or DM conversation key, see narrow.ts). */
export function useTyping(accountId: string, convKey: string): boolean {
  return useApp((s) => typingIn(s.sessions[accountId], convKey))
}

/** True when someone types in a topic of the channel that the user did not mute. */
export function useChannelTyping(accountId: string, streamId: number): boolean {
  return useApp((s) => {
    const session = s.sessions[accountId]
    for (const key of Object.keys(session?.typing ?? {})) {
      const conv = parseConvKey(key)
      if (conv && 'streamId' in conv && conv.streamId === streamId && topicPolicy(session, streamId, conv.topicKey) !== 1 && typingIn(session, key)) {
        return true
      }
    }
    return false
  })
}
