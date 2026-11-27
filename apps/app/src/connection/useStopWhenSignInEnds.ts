import { useEffect } from 'react'

import { leaveRoom } from '../features/room/room.store'
import { usePlayerCommands } from '../player/PlayerProvider'
import { useConnection } from './ConnectionProvider'

/**
 * The doorman ending this device's sign-in stops the music and leaves any
 * room, as signing out does (`settings/signOut.ts`, step 1): the app is back
 * on Welcome, and a device that is not signed in and still singing is plainly
 * wrong.
 */
export function useStopWhenSignInEnds(): void {
  const { sessionEnded } = useConnection()
  const player = usePlayerCommands()
  useEffect(() => {
    if (!sessionEnded) return
    player.clearQueue()
    void leaveRoom().catch(() => undefined)
  }, [sessionEnded, player])
}
