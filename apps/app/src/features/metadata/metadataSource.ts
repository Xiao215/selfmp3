import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApplyMetadata, MetadataLookupResponse } from '@selfmp3/shared'
import {
  STALE,
  queryKeys,
  useApplyMetadata,
  useMetadataLookup,
  usePatchSong,
  type ServerConnection,
} from '@selfmp3/client'
import { apiFor } from '../../api/client'
import { library as cloudLibrary } from '../../replica'
import { noServer, viaKey } from '../../connection/via'

/**
 * Whom "Fix metadata…" talks to: whatever answers this device, or — from a
 * cloud library, with the server within reach — that server directly.
 *
 * The lookup is the server's because the server is what asks iTunes and
 * MusicBrainz, keeps the day-long cache of their answers, and downloads the
 * cover it is told to. None of that can happen in the bucket.
 *
 * `songId` is the song in the answering library's own numbering — the caller
 * translates (`useServerSongIds`) before asking — and `ownId` the same song in
 * this device's.
 */
interface MetadataSource {
  readonly lookup: {
    readonly data: MetadataLookupResponse | undefined
    readonly isPending: boolean
    readonly isError: boolean
    readonly isSuccess: boolean
    readonly isFetching: boolean
    readonly refetch: () => unknown
  }
  readonly apply: {
    readonly mutate: (input: ApplyMetadata, options?: { onSuccess: () => void }) => void
    readonly isPending: boolean
    readonly isError: boolean
    readonly error: Error | null
  }
}

export function useMetadataSource(
  via: ServerConnection | undefined,
  songId: number,
  ownId: number,
): MetadataSource {
  const client = useQueryClient()
  const ownLookup = useMetadataLookup(songId, via === undefined)
  const ownApply = useApplyMetadata()
  const patchHere = usePatchSong()

  const serverLookup = useQuery({
    queryKey: viaKey(via?.baseUrl, 'metadata', 'lookup', songId),
    queryFn: () => (via ? apiFor(via).lookupMetadata(songId) : noServer()),
    enabled: via !== undefined,
    staleTime: STALE.tenMinutes,
    retry: false,
  })

  /*
   * The names are written to this device's copy so they show the moment the
   * dialog closes, and to the server too so an immediate "Look again" searches
   * with them and the file's tags stay in step. A cover is fetched by the
   * server and put in the bucket, so the cloud copy is marked stale for it.
   */
  const serverApply = useMutation({
    mutationFn: async ({ artworkUrl, ...fields }: ApplyMetadata) => {
      if (!via) return noServer()
      const hasFields = Object.keys(fields).length > 0
      if (hasFields) {
        await patchHere.mutateAsync({ id: ownId, patch: fields })
      }
      if (hasFields || artworkUrl) {
        await apiFor(via).applyMetadata(songId, {
          ...fields,
          ...(artworkUrl ? { artworkUrl } : {}),
        })
        if (artworkUrl) cloudLibrary.markCloudLibraryStale()
      }
    },
    onSuccess: () => {
      // A corrected title or artist is a new search: the next look-up asks again.
      void client.invalidateQueries({ queryKey: viaKey(via?.baseUrl, 'metadata') })
    },
  })

  if (via) {
    return {
      lookup: serverLookup,
      apply: {
        mutate: serverApply.mutate,
        isPending: serverApply.isPending,
        isError: serverApply.isError,
        error: serverApply.error,
      },
    }
  }
  return {
    lookup: ownLookup,
    apply: {
      mutate: (input, options) =>
        ownApply.mutate(
          { id: songId, input },
          {
            onSuccess: () => {
              void client.invalidateQueries({ queryKey: queryKeys.metadataLookup(songId) })
              options?.onSuccess()
            },
          },
        ),
      isPending: ownApply.isPending,
      isError: ownApply.isError,
      error: ownApply.error,
    },
  }
}
