import { useState } from 'react'
import { useRouter } from 'expo-router'
import { useCreatePlaylist } from '@selfmp3/client'
import type { DescribeResult } from '@selfmp3/shared'
import { showFailure, showToast } from '../../ui/toast'
import { newPlaylist } from '../playlists/playlists.model'

/**
 * A list asked to keep: Save makes the playlist of exactly the songs shown, by
 * the list's name, and says so with a way to open it.
 */
export function useSaveAnswer(
  result: DescribeResult | undefined,
  ids: readonly number[],
): { save: () => Promise<void>; saving: boolean; saved: string | null } {
  const router = useRouter()
  const { mutateAsync: createPlaylist } = useCreatePlaylist()
  const [saving, setSaving] = useState(false)
  const [savedFor, setSavedFor] = useState<{ result: DescribeResult; name: string } | null>(null)
  const saved = savedFor !== null && savedFor.result === result ? savedFor.name : null
  const save = async (): Promise<void> => {
    const input = result ? newPlaylist('manual', result.understanding.name) : null
    if (!result || !input || ids.length === 0 || saving || saved !== null) return
    const savedResult = result
    setSaving(true)
    try {
      const created = await createPlaylist({ input, songIds: [...ids] })
      setSavedFor({ result: savedResult, name: created.name })
      showToast(`Saved “${created.name}”`, 'good', {
        actions: [
          {
            label: 'Open',
            onPress: () =>
              router.navigate({ pathname: '/playlists/[id]', params: { id: String(created.id) } }),
          },
        ],
      })
    } catch (caught) {
      showFailure(`Couldn’t save “${input.name}”`, caught)
    } finally {
      setSaving(false)
    }
  }
  return { save, saving, saved }
}

/** What a screen reader calls a list's Save button as it saves and once it has saved. */
export function saveAnswerLabel(name: string, saving: boolean, saved: string | null): string {
  if (saved !== null) return `Saved “${saved}”`
  if (saving) return `Saving “${name}”…`
  return `Save as “${name}”`
}
