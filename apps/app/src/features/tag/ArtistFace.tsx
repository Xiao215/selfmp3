import type { ReactNode } from 'react'
import type { Song } from '@selfmp3/shared'
import { ROW_COVER_SIZE } from '../../offline/coverStore'
import { useArt } from '../../offline/useArt'
import { Cover } from '../../ui/components/Cover'
import { useArtistPicture } from './useArtistPicture'

/**
 * An artist's round face in a list: their picture where the library has one
 * (`useArtistPicture`), a quiet tile while it is on its way, and for an artist
 * with none the cover of one of their own songs, cut round, so a row is never
 * a grey figure.
 */
export function ArtistFace({
  name,
  known = true,
  lead,
  size,
}: {
  name: string
  /** False for songs with no artist, so no picture is looked up. */
  known?: boolean
  /** One of their songs with a cover, for the face when there is no picture. */
  lead: Song | null | undefined
  size: number
}): ReactNode {
  const picture = useArtistPicture(known ? name : null)
  const artFor = useArt(ROW_COVER_SIZE)
  const uri =
    picture === undefined ? undefined : (picture?.portrait ?? (lead ? artFor(lead) : null))
  return <Cover uri={uri} title={name} size={size} radius={size / 2} />
}
