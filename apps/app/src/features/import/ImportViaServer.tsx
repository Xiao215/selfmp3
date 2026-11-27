import { ChromeSpacer } from '../../shell/ChromeSpacer'
import type { ReactNode } from 'react'
import { StyleSheet } from 'react-native-unistyles'
import { BREAKPOINT } from '@selfmp3/client'
import { useLayoutFlags } from '../../shell/useLayout'
import { ServerAway } from '../../connection/ServerAway'
import { useServerDirect } from '../../connection/useServerDirect'
import { SafeAreaView } from '../../ui/components/SafeAreaView'
import { pageFrame } from '../../ui/surfaces'
import { PageHeader } from '../../ui/components/PageHeader'
import { ImportReview } from './ImportReview'
import { ImportScreen } from './ImportScreen'
import { ImportSearch } from './ImportSearch'
import { QueueViaBucket } from './QueueViaBucket'
import { ScrollView } from '../../ui/components/Scroll'

/**
 * Importing into a cloud library.
 *
 * The bucket has no yt-dlp, so only the server can read a link, play it before
 * it is added, or download it. When this device can reach it — the addresses
 * come with every snapshot, so nothing is typed (`reach.ts`) — that is the
 * whole import screen, pointed straight at it.
 *
 * When it cannot, there is still an import. The link goes into the bucket and
 * the server takes it when it is next awake, which is the rule the whole design
 * runs on (SYNC.md, rule 6). This screen used to stop here and say to come back
 * when the server was in reach, which quietly made "you are near your server" a
 * requirement for adding music — and a device is hardly ever near its server.
 * So the away card now says what is lost, which is the *looking* rather than
 * the importing, and the form beneath it adds the song anyway.
 *
 * `page` is which of Import's pages this is: the link and the queue, the
 * review of a link (`/import/review`), or a search (`/import/search`). Away
 * from the server each is the away screen, since a review cannot be looked at
 * without it, nor a search made.
 */
export function ImportViaServer({
  page = 'import',
}: { page?: 'import' | 'review' | 'search' } = {}): ReactNode {
  const { wide } = useLayoutFlags()
  const reach = useServerDirect()
  if (reach.state === 'reachable') {
    if (page === 'review')
      return <ImportReview via={reach.connection} onUnreachable={reach.lookAgain} />
    if (page === 'search')
      return <ImportSearch via={reach.connection} onUnreachable={reach.lookAgain} />
    return <ImportScreen via={reach.connection} onUnreachable={reach.lookAgain} />
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <ScrollView
        contentContainerStyle={[styles.content, wide ? styles.contentWide : styles.contentNarrow]}
      >
        {/* The same head as the page it stands in for, the way back too: away
            from the server, Import still has somewhere to go back to. */}
        <PageHeader title="Import" back={{ to: '/profile', testID: 'import-back' }} />
        <ServerAway reach={reach} need="import" testID="import-server" />
        {reach.state === 'away' ? <QueueViaBucket /> : null}
        <ChromeSpacer />
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create(theme => ({
  screen: { flex: 1, backgroundColor: theme.colors.surface0 },
  content: { paddingBottom: 40 },
  contentWide: { ...pageFrame(true), maxWidth: BREAKPOINT },
  contentNarrow: pageFrame(false),
}))
