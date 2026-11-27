import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- the song's values are edited in place, drawn as the text they are
import { Text, TextInput, View } from 'react-native'
import { StyleSheet, useUnistyles } from 'react-native-unistyles'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  formatDuration,
  type ApplyMetadata,
  type MetadataCandidate,
  type MetadataSuggestion,
  type Song,
} from '@selfmp3/shared'
import {
  failureText,
  oklchToHexAlpha,
  radius,
  type,
  type ServerConnection,
  textStyle,
  iconSize,
  space,
} from '@selfmp3/client'
import { useMetadataSource } from './metadataSource'
import { useMetadataSuggestion } from './useMetadataSuggestion'
import {
  applyInput,
  applyLabel,
  appliedCount,
  candidateLine,
  defaultTicked,
  diffFields,
  diffLabel,
  editable,
  FIELD_LABELS,
  handEdits,
  scorePercent,
  SOURCE_LABELS,
  type Edits,
  type Field,
  type TextField,
} from './metadata.model'
import { useArt } from '../../offline/useArt'
import { useLayoutFlags } from '../../shell/useLayout'
import { useAccent } from '../../ui/accent'
import { hint, textColumn, dialogPanel } from '../../ui/surfaces'
import { Button } from '../../ui/components/Button'
import { Checkbox, CheckRow } from '../../ui/components/Checkbox'
import { Cover } from '../../ui/components/Cover'
import { Press } from '../../ui/components/Press'
import { Spinner } from '../../ui/components/Spinner'
import { Dialog, DialogHead } from '../../ui/components/Dialog'
import { EmptyState } from '../../ui/components/EmptyState'
import { Check, Search, Sparkle } from '../../ui/components/Icons'
import { ScrollView } from '../../ui/components/Scroll'
import { StatusLine } from '../../ui/components/StatusLine'
import { NO_AUTOFILL } from '../../ui/noAutofill'

/** A source's badge at one hue, as an OKLCH pair: ground, ink. */
const badgeTone = (hue: number): [string, string] => [
  oklchToHexAlpha(0.36, 0.09, hue, 0.5),
  oklchToHexAlpha(0.85, 0.1, hue, 1),
]

/** The sources' badges: each a hue, drawn the same way. */
const SOURCE_TONE: Record<MetadataCandidate['source'], [string, string]> = {
  itunes: badgeTone(340),
  musicbrainz: badgeTone(40),
  ai: badgeTone(280),
}

/**
 * The song's own fields, in the order the panel lists them, a line each but
 * the year and the track number, which are short and share one.
 */
const FIELD_LINES: readonly (readonly TextField[])[] = [
  ['title'],
  ['artist'],
  ['album'],
  ['albumArtist'],
  ['year', 'trackNo'],
]

/** The keyboard a field wants. */
const NUMBER_FIELDS: ReadonlySet<TextField> = new Set(['year', 'trackNo'])

/**
 * "Fix song info…". The song as the library has it on one side, every field
 * a box to type into; suggestions from iTunes and MusicBrainz on the other,
 * and the changes a suggestion would make, each ticked or not, so exactly
 * the corrections agreed with are applied. What is typed by hand is applied
 * too, and wins over a ticked suggestion for the same field.
 *
 * Centred at desktop width; the whole screen on a phone.
 *
 * `via` is a server reached directly from a cloud library (FixMetadata), and
 * `askFor` the song's id in that server's numbering. Without them the library
 * this device already talks to answers, and `askFor` is the song's own id.
 */
export function MetadataDialog({
  song,
  askFor,
  via,
  onClose,
}: {
  song: Song
  askFor: number
  via?: ServerConnection
  onClose: () => void
}): ReactNode {
  const { theme } = useUnistyles()
  const accent = useAccent()
  const artFor = useArt()
  const { wide } = useLayoutFlags()
  // Full screen on a phone, so the head clears the status bar and the foot the home bar.
  const insets = useSafeAreaInsets()
  const { lookup, apply } = useMetadataSource(via, askFor, song.id)

  const candidates = lookup.data?.candidates ?? []
  // The model's suggestion, when it has been asked for (`useMetadataSuggestion`).
  const suggest = useMetadataSuggestion(askFor)
  const suggested = suggest.ask.data?.suggestion ?? null
  // A listing by its place, or the Suggested card.
  const [selectedKey, setSelectedKey] = useState<number | 'ai'>(0)
  const activeKey: number | 'ai' =
    selectedKey === 'ai'
      ? suggested
        ? 'ai'
        : 0
      : selectedKey < candidates.length
        ? selectedKey
        : 0
  const selected = activeKey === 'ai' ? (suggested ?? undefined) : candidates[activeKey]
  const diffs = useMemo(() => (selected ? diffFields(song, selected) : []), [song, selected])
  const { mutate: askMutate } = suggest.ask
  const askSuggestion = useCallback(
    (again: boolean): void =>
      askMutate(again, {
        onSuccess: answer => {
          if (answer.suggestion) setSelectedKey('ai')
        },
      }),
    [askMutate],
  )
  // Nothing matched: the catalogues' other listings and the song's own file
  // are all there is to go on, which is the model's reading to do — asked
  // once, without a press.
  const nothingMatched = lookup.isSuccess && candidates.length === 0
  const idle = suggest.ask.isIdle
  useEffect(() => {
    if (suggest.on && nothingMatched && idle) askSuggestion(false)
  }, [suggest.on, nothingMatched, idle, askSuggestion])

  // What a suggestion corrects starts ticked, afresh for each suggestion picked.
  const [picked, setPicked] = useState<{
    key: number | 'ai'
    fields: ReadonlySet<Field>
  } | null>(null)
  const ticked = picked?.key === activeKey ? picked.fields : defaultTicked(song, diffs)
  const tickedCount = diffs.filter(diff => ticked.has(diff.field)).length
  const setTicked = (fields: ReadonlySet<Field>): void => setPicked({ key: activeKey, fields })
  const toggle = (field: Field): void => {
    const next = new Set(ticked)
    if (next.has(field)) next.delete(field)
    else next.add(field)
    setTicked(next)
  }

  const [edits, setEdits] = useState<Edits>({})
  const hand = useMemo(() => handEdits(song, edits), [song, edits])
  const count = appliedCount(diffs, ticked, hand)
  // From a cloud library the names change here at once; a cover is the server's to fetch.
  const coverLater = via !== undefined && applyInput(diffs, ticked, hand)?.artworkUrl !== undefined
  const submit = (): void => {
    const input = applyInput(diffs, ticked, hand)
    if (input) apply.mutate(input, { onSuccess: onClose })
  }

  /*
   * Nothing matched: a corrected title or artist is what the next look-up
   * searches with, so Look again saves those two first (the dialog stays,
   * and the look-up asks again once they are in); with nothing typed it
   * simply asks again.
   */
  const lookAgain = (): void => {
    const names: ApplyMetadata = {}
    if (hand.title !== undefined) names.title = hand.title
    if (hand.artist !== undefined) names.artist = hand.artist
    if (Object.keys(names).length > 0) apply.mutate(names)
    else lookup.refetch()
  }

  const field = (name: TextField): ReactNode => (
    <TextInput
      key={name}
      {...NO_AUTOFILL}
      value={edits[name] ?? editable(song[name])}
      onChangeText={text => setEdits(previous => ({ ...previous, [name]: text }))}
      placeholder="—"
      placeholderTextColor={theme.colors.textMuted}
      keyboardType={NUMBER_FIELDS.has(name) ? 'number-pad' : 'default'}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      accessibilityLabel={FIELD_LABELS[name]}
      testID={`metadata-field-${name}`}
      style={[
        styles.fieldValue,
        !wide && styles.fieldValueNarrow,
        styles.fieldInput,
        hand[name] !== undefined && styles.fieldEdited,
      ]}
    />
  )

  const current = (
    <View style={styles.current}>
      <View style={styles.currentHead}>
        <Cover uri={artFor(song)} title={song.album || song.title} size={72} />
        <Text style={styles.part} accessibilityRole="header">
          In your library
        </Text>
      </View>
      <View style={styles.fields}>
        {FIELD_LINES.map(line => (
          <View key={line.join()} style={styles.fieldRow}>
            <Text style={styles.fieldLabel} numberOfLines={1}>
              {line.map(name => FIELD_LABELS[name]).join(' · ')}
            </Text>
            {line.length === 1 ? (
              field(line[0]!)
            ) : (
              <View style={styles.pair}>{line.map(field)}</View>
            )}
          </View>
        ))}
        <View style={styles.fieldRow}>
          <Text style={styles.fieldLabel}>Length</Text>
          <Text style={[styles.fieldValue, !wide && styles.fieldValueNarrow, styles.fieldStill]}>
            {song.duration ? formatDuration(song.duration) : '—'}
          </Text>
        </View>
      </View>
    </View>
  )

  const suggestions = (
    <View style={styles.candidates}>
      <View style={styles.sectionHead}>
        <Text style={styles.part} accessibilityRole="header">
          Suggestions
        </Text>
        {candidates.length > 0 ? <Pill text={String(candidates.length)} /> : null}
        {lookup.isPending ? <Spinner tone="accent" /> : null}
      </View>

      {lookup.isError ? <StatusLine>Couldn’t reach the lookup services.</StatusLine> : null}
      {nothingMatched ? (
        <EmptyState
          compact
          title="No match yet"
          line="Fix the title or artist, then look again."
          style={styles.noMatch}
          testID="metadata-no-match"
        >
          <Button
            size="small"
            label="Look again"
            // A veil of the ink: the card is the control surface already.
            ground="translucent"
            icon={<Search />}
            busy={lookup.isFetching || apply.isPending}
            onPress={lookAgain}
          />
        </EmptyState>
      ) : null}

      {suggest.on ? (
        <SuggestedCard
          state={suggest.ask}
          active={activeKey === 'ai'}
          onAsk={() => askSuggestion(false)}
          onAgain={() => askSuggestion(true)}
          onPick={() => setSelectedKey('ai')}
        />
      ) : null}

      <View role="radiogroup" accessibilityLabel="Candidates" style={styles.list}>
        {candidates.map((candidate, index) => {
          const active = index === activeKey
          const [ground, ink] = SOURCE_TONE[candidate.source]
          return (
            <Press
              feedback="wash"
              key={`${candidate.source}-${index}`}
              onPress={() => setSelectedKey(index)}
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
              accessibilityLabel={`${candidate.title}, ${candidateLine(candidate)}, ${SOURCE_LABELS[candidate.source]}, ${scorePercent(candidate.score)}`}
              style={[styles.candidate, active && styles.candidateActive]}
            >
              <Cover
                uri={candidate.artworkUrl ?? null}
                title={candidate.album || candidate.title}
                size={48}
              />
              <View style={styles.candidateMain}>
                <Text style={[styles.candidateTitle, active && styles.strong]} numberOfLines={1}>
                  {candidate.title}
                </Text>
                <Text style={styles.candidateSub} numberOfLines={1}>
                  {candidateLine(candidate)}
                </Text>
              </View>
              <View style={styles.candidateMeta}>
                <View style={[styles.badge, { backgroundColor: ground }]}>
                  <Text style={[styles.badgeText, { color: ink }]}>
                    {SOURCE_LABELS[candidate.source]}
                  </Text>
                </View>
                <Text style={styles.score}>{scorePercent(candidate.score)}</Text>
              </View>
            </Press>
          )
        })}
      </View>

      {selected ? (
        <View style={styles.diff}>
          {diffs.length === 0 ? (
            <Text style={styles.hint}>This suggestion matches what you already have.</Text>
          ) : (
            <>
              <View style={styles.diffHead}>
                <View style={styles.sectionHead}>
                  <Text style={styles.part} accessibilityRole="header">
                    Changes to apply
                  </Text>
                  <Pill text={`${tickedCount} of ${diffs.length}`} />
                </View>
                <View style={styles.diffActions}>
                  <Text
                    style={[styles.link, { color: accent.accent }]}
                    onPress={() => setTicked(new Set(diffs.map(diff => diff.field)))}
                    accessibilityRole="button"
                  >
                    select all
                  </Text>
                  <Text
                    style={[styles.link, { color: accent.accent }]}
                    onPress={() => setTicked(new Set())}
                    accessibilityRole="button"
                  >
                    select none
                  </Text>
                </View>
              </View>
              {diffs.map(diff => (
                <CheckRow
                  key={diff.field}
                  checked={ticked.has(diff.field)}
                  label={diffLabel(diff, song.hasArt)}
                  onPress={() => toggle(diff.field)}
                  feedback="wash"
                  style={[styles.diffRow, !wide && styles.diffRowNarrow]}
                >
                  <Checkbox checked={ticked.has(diff.field)} />
                  <View style={wide ? styles.diffBodyWide : styles.diffBodyNarrow}>
                    <Text
                      style={[
                        styles.diffLabel,
                        wide ? styles.diffLabelWide : styles.diffLabelNarrow,
                      ]}
                    >
                      {FIELD_LABELS[diff.field]}
                    </Text>
                    {diff.field === 'artwork' ? (
                      <View style={styles.coverChange}>
                        {song.hasArt ? (
                          <Cover uri={artFor(song)} title={song.album || song.title} size={44} />
                        ) : (
                          <Text style={styles.hint}>No cover</Text>
                        )}
                        <Text style={styles.arrow}>→</Text>
                        <Cover
                          uri={String(diff.value)}
                          title={song.album || song.title}
                          size={44}
                        />
                        <Text style={styles.hint}>{diff.proposed}</Text>
                      </View>
                    ) : (
                      <Text style={[styles.values, !wide && styles.valuesNarrow]}>
                        {diff.current !== '—' ? (
                          <>
                            <Text style={styles.old}>{diff.current}</Text>
                            <Text style={styles.arrow}> → </Text>
                          </>
                        ) : null}
                        <Text style={styles.new}>{diff.proposed}</Text>
                      </Text>
                    )}
                  </View>
                </CheckRow>
              ))}
            </>
          )}
        </View>
      ) : null}

      <Text style={styles.sources}>Searches iTunes, MusicBrainz and the song’s file.</Text>
    </View>
  )

  return (
    <Dialog
      onDismiss={onClose}
      label="Fix song info"
      testID="metadata-dialog"
      // Full screen on a phone: no room round it, and the panel takes the width.
      frameStyle={!wide && styles.frameNarrow}
      style={[styles.dialog, wide ? styles.dialogWide : styles.dialogNarrow]}
    >
      <DialogHead
        title="Fix song info"
        onClose={onClose}
        style={[styles.head, !wide && { paddingTop: space.roomy + insets.top }]}
      />

      {wide ? (
        <View style={styles.bodyWide}>
          <ScrollView style={styles.currentScroll}>{current}</ScrollView>
          <ScrollView style={styles.candidatesScroll}>{suggestions}</ScrollView>
        </View>
      ) : (
        <ScrollView style={styles.bodyNarrow}>
          {current}
          {suggestions}
        </ScrollView>
      )}

      <View
        style={[
          styles.foot,
          !wide && [styles.footNarrow, { paddingBottom: space.md + insets.bottom }],
        ]}
      >
        {apply.isError ? (
          <Text style={[styles.hint, styles.footLead, { color: theme.colors.warning }]}>
            {failureText('Couldn’t save the changes', apply.error)}
          </Text>
        ) : coverLater ? (
          // Downloaded by the server into the bucket, which this device sees
          // with the next sync rather than the moment the dialog closes.
          <Text style={[styles.hint, styles.footLead]}>
            The new cover shows on your devices in a minute or two.
          </Text>
        ) : null}
        <Button label="Cancel" onPress={onClose} />
        <Button
          label={applyLabel(count, apply.isPending)}
          variant="primary"
          icon={<Check color={accent.onAccent} />}
          disabled={count === 0 || apply.isPending}
          onPress={submit}
        />
      </View>
    </Dialog>
  )
}

/**
 * The model's suggestion, at the head of the listings (docs/features/ai.md):
 * a press to ask for it, then a row like a listing's that can be picked, drawn
 * dashed and with the sparkle as everything a model offers is until it is
 * taken. Under it, the model's one sentence of why, and which listing it
 * follows; a name it answered that was found nowhere was put back, and says so.
 */
function SuggestedCard({
  state,
  active,
  onAsk,
  onAgain,
  onPick,
}: {
  state: { data?: MetadataSuggestion; isPending: boolean; error: Error | null }
  active: boolean
  onAsk: () => void
  onAgain: () => void
  onPick: () => void
}): ReactNode {
  const accent = useAccent()
  const answer = state.data
  const sparkle = <Sparkle size={iconSize.field} color={accent.accent} />

  if (state.isPending) {
    return (
      <View style={[styles.suggested, styles.suggestedAsk]} testID="metadata-suggest-pending">
        <Spinner tone="accent" />
        <Text style={styles.candidateSub}>Reading the listings and the song’s file…</Text>
      </View>
    )
  }
  if (!answer) {
    return (
      <View style={styles.suggestedWrap}>
        <Press
          feedback="wash"
          onPress={onAsk}
          accessibilityRole="button"
          accessibilityLabel="Suggest names"
          testID="metadata-suggest"
          style={[styles.suggested, styles.suggestedAsk]}
        >
          {sparkle}
          <View style={styles.candidateMain}>
            <Text style={[styles.candidateTitle, { color: accent.accent }]}>Suggest</Text>
            <Text style={styles.candidateSub}>
              Reads this song’s names, file and link with the listings, 网易云’s too
            </Text>
          </View>
        </Press>
        {state.error ? (
          <StatusLine>{failureText('Couldn’t suggest', state.error)}</StatusLine>
        ) : null}
      </View>
    )
  }

  const pick = answer.suggestion
  const follows = answer.agrees === null ? undefined : answer.candidates[answer.agrees]
  const notes = [
    follows ? `Follows ${SOURCE_LABELS[follows.source]}’s “${follows.title}”.` : null,
    answer.dropped.length > 0
      ? `Left ${answer.dropped.join(', ')} as it was: the name it gave wasn’t in any listing.`
      : null,
  ].filter(Boolean)
  return (
    <View style={styles.suggestedWrap}>
      <Press
        feedback="wash"
        onPress={pick ? onPick : undefined}
        disabled={!pick}
        accessibilityRole={pick ? 'radio' : undefined}
        accessibilityState={pick ? { checked: active } : undefined}
        accessibilityLabel={pick ? `Suggested: ${pick.title}, ${candidateLine(pick)}` : answer.why}
        testID="metadata-suggested"
        style={[styles.suggested, active && styles.candidateActive]}
      >
        {sparkle}
        <View style={styles.candidateMain}>
          <Text style={[styles.candidateTitle, active && styles.strong]} numberOfLines={1}>
            {pick ? pick.title : 'Looks right as it is'}
          </Text>
          {pick ? (
            <Text style={styles.candidateSub} numberOfLines={1}>
              {candidateLine(pick)}
            </Text>
          ) : null}
          <Text style={styles.suggestedWhy}>{answer.why}</Text>
          {notes.length > 0 ? <Text style={styles.candidateSub}>{notes.join(' ')}</Text> : null}
        </View>
        <View style={[styles.badge, { backgroundColor: SOURCE_TONE.ai[0] }]}>
          <Text style={[styles.badgeText, { color: SOURCE_TONE.ai[1] }]}>Suggested</Text>
        </View>
      </Press>
      <Text
        style={[styles.link, styles.suggestedAgain, { color: accent.accent }]}
        onPress={onAgain}
        accessibilityRole="button"
      >
        Ask again
      </Text>
    </View>
  )
}

function Pill({ text }: { text: string }): ReactNode {
  return (
    <View style={styles.pill}>
      <Text style={styles.pillText}>{text}</Text>
    </View>
  )
}

const styles = StyleSheet.create(theme => ({
  frameNarrow: { padding: 0, alignItems: 'stretch' },
  dialog: { backgroundColor: theme.colors.surface1, overflow: 'hidden' },
  dialogWide: { ...dialogPanel(theme.colors, 'wide'), maxHeight: 760, height: '86%' },
  dialogNarrow: { flex: 1 },
  head: {
    paddingTop: space.roomy,
    paddingRight: space.roomy,
    paddingBottom: space.md,
    paddingLeft: 22,
  },
  bodyWide: { flex: 1, minHeight: 0, flexDirection: 'row' },
  bodyNarrow: { flex: 1 },
  // The song as it is, a form beside the suggestions, half the dialog each.
  currentScroll: { flex: 1, maxWidth: 380 },
  candidatesScroll: { flex: 1 },
  current: { paddingVertical: 18, paddingHorizontal: 20, gap: space.lg },
  currentHead: { flexDirection: 'row', alignItems: 'center', gap: space.roomy },
  // The dialog's two parts are named in plain words, not the small uppercase label.
  part: { color: theme.colors.textSecondary, fontSize: type.sub, fontWeight: '600' },
  fields: { gap: space.tight },
  fieldRow: { flexDirection: 'row', alignItems: 'center', gap: space.snug },
  // Wide enough for "Album artist" and "Year · Track №" on one line.
  fieldLabel: { width: 104, color: theme.colors.textMuted, fontSize: type.sub },
  fieldValue: { flex: 1, minWidth: 0, color: theme.colors.textPrimary, fontSize: type.sub },
  fieldValueNarrow: { fontSize: type.body },
  // A box to type into, a step up from the dialog; the edge is there only to
  // turn the accent once a field is changed by hand.
  fieldInput: {
    paddingVertical: 7,
    paddingHorizontal: space.snug,
    borderRadius: radius.field,
    borderWidth: 1.5,
    borderColor: 'transparent',
    backgroundColor: theme.colors.surface2,
    _web: { outlineStyle: 'none' },
  },
  fieldEdited: { borderColor: theme.colors.accent },
  // Read-only, so no box: the words line up with the boxes' words.
  fieldStill: { paddingHorizontal: space.snug + 1.5 },
  pair: { flex: 1, flexDirection: 'row', gap: space.tight },
  noMatch: { backgroundColor: theme.colors.surface2, borderRadius: radius.card },
  sources: { color: theme.colors.textMuted, fontSize: type.small },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  candidates: { paddingVertical: 18, paddingHorizontal: 20, gap: space.md },
  hint: hint(theme.colors),
  strong: { color: theme.colors.textPrimary },
  link: { fontSize: type.small, textDecorationLine: 'underline' },
  list: { gap: space.xs },
  candidate: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.snug,
    borderRadius: radius.row,
  },
  // What a model offers is dashed until it is taken (docs/features/ai.md, rule 2).
  suggestedWrap: { gap: space.xs },
  suggested: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.snug,
    paddingHorizontal: space.md,
    borderRadius: radius.row,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: theme.colors.surface3,
  },
  suggestedAsk: { paddingVertical: space.md },
  suggestedWhy: {
    color: theme.colors.textSecondary,
    ...textStyle('small'),
    marginTop: 2,
  },
  suggestedAgain: { alignSelf: 'flex-end', marginRight: space.xs },
  // The picked suggestion wears the palette's selected-row colour, not an accent edge.
  candidateActive: { backgroundColor: theme.colors.accentSelected },
  candidateMain: textColumn,
  candidateTitle: { color: theme.colors.textSecondary, fontSize: type.sub, fontWeight: '500' },
  candidateSub: { color: theme.colors.textMuted, fontSize: type.small },
  candidateMeta: { alignItems: 'flex-end', gap: space.xs },
  badge: { paddingVertical: 2, paddingHorizontal: 7, borderRadius: radius.pill },
  badgeText: { fontSize: type.tiny, fontWeight: '700', letterSpacing: 0.5 },
  score: { color: theme.colors.textMuted, fontSize: type.small, fontVariant: ['tabular-nums'] },
  // Space, not a rule, sets the changes apart from the suggestions.
  diff: { marginTop: space.lg, gap: 2 },
  diffHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    marginBottom: space.sm,
  },
  diffActions: { flexDirection: 'row', gap: space.md },
  diffRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.snug,
    paddingVertical: 7,
    paddingHorizontal: space.sm,
    borderRadius: radius.row,
  },
  diffRowNarrow: { alignItems: 'flex-start', paddingVertical: 9 },
  diffBodyWide: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.snug,
  },
  diffBodyNarrow: textColumn,
  diffLabel: { color: theme.colors.textMuted },
  diffLabelWide: { width: 92, fontSize: type.sub },
  diffLabelNarrow: { fontSize: type.tiny, fontWeight: '600', letterSpacing: 0.55 },
  values: { flex: 1, minWidth: 0, fontSize: type.sub, color: theme.colors.textSecondary },
  valuesNarrow: { fontSize: type.body },
  old: { color: theme.colors.textMuted, textDecorationLine: 'line-through' },
  arrow: { color: theme.colors.textMuted, fontSize: type.small },
  new: { color: theme.colors.textPrimary },
  coverChange: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.snug },
  pill: {
    paddingVertical: 1,
    paddingHorizontal: 7,
    borderRadius: radius.pill,
    backgroundColor: theme.colors.surface3,
  },
  pillText: {
    color: theme.colors.textSecondary,
    fontSize: type.tiny,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: space.sm,
    paddingVertical: space.md,
    paddingHorizontal: 20,
  },
  footNarrow: { flexWrap: 'wrap' },
  // The foot's one line of text, pushed to the left of the buttons.
  footLead: { marginRight: 'auto' },
}))
