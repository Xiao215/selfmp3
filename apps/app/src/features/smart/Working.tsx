import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { StyleSheet, useUnistyles } from 'react-native-unistyles'
import type { AskStep } from '@selfmp3/shared'
import { fonts, iconSize, radius, space, type } from '@selfmp3/client'
import { Check, ChevronDown, ChevronUp } from '../../ui/components/Icons'
import { Press } from '../../ui/components/Press'
import { Spinner } from '../../ui/components/Spinner'
import type { Worked } from './askTurns.model'
import type { AskLive } from './useAskProgress'

/** One step of a wait: what it says while it runs, once it is done, and from when. */
interface WorkingStep {
  readonly doing: string
  readonly done?: string
  /** How long after the ask this step is taken to have begun, in ms. */
  readonly after?: number
}

type State = 'done' | 'running' | 'waiting'

interface Shown {
  readonly key: string
  readonly text: string
  readonly state: State
  readonly parts: AskStep['parts']
}

/**
 * A smart answer on its way (A1): the steps it goes through, the one running
 * now with a seconds count, over a faint outline of the list to come.
 *
 * Where the server says how it is going (`live`), its steps are shown: for an
 * Ask, the calls the model has planned, waiting (a dashed ring) until they
 * run, so the list says what is still to come; under the one running, the
 * model's latest thought and what the step does inside, its stages and the
 * searches and pages it reads (Xiao's A1 B1 C1, 2026-11-23). Until the first
 * of them arrives, `steps` stand in: a step's start is when it usually
 * begins, so they are kept to ones that are always true.
 */
export function Working({
  steps,
  live,
  testID,
}: {
  steps: readonly WorkingStep[]
  live?: AskLive | null
  testID?: string
}): ReactNode {
  const [ms, setMs] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setMs(Date.now() - start), 250)
    return () => clearInterval(timer)
  }, [])
  const timed = steps.reduce((now, step, index) => (ms >= (step.after ?? 0) ? index : now), 0)
  const said = live?.steps ?? []
  const shown: Shown[] =
    said.length > 0
      ? [
          ...said.map((step, index) => ({
            key: `${index}`,
            text: step.text,
            state: stateOf(step),
            parts: step.parts,
          })),
          // Every step done and the answer not here yet: it is on its way to
          // this device, and the wait says so rather than looking finished.
          ...(said.every(step => step.done)
            ? [{ key: 'arriving', text: 'Getting it ready', state: 'running' as const, parts: [] }]
            : []),
        ]
      : steps.slice(0, timed + 1).map((step, index) => ({
          key: step.doing,
          text: index < timed ? (step.done ?? step.doing) : step.doing,
          state: index < timed ? 'done' : 'running',
          parts: [],
        }))
  // The seconds count is the running step's own: it starts again at each step,
  // not when a step only says how far it has got ("· 525 done").
  const running = shown.find(step => step.state === 'running')?.key ?? null
  const [since, setSince] = useState<{ key: string | null; at: number }>({ key: null, at: 0 })
  if (running !== since.key) setSince({ key: running, at: ms })
  const seconds = Math.floor((ms - since.at) / 1000)
  const thought = live?.thought ?? null

  return (
    <View style={styles.body} accessibilityLiveRegion="polite" testID={testID}>
      {shown.map(step => (
        <StepRow
          key={step.key}
          text={step.text}
          state={step.state}
          seconds={step.key === running ? seconds : 0}
        >
          {step.key === running && thought ? (
            <Text style={styles.thought} numberOfLines={2} testID="ask-thought">
              {thought}
            </Text>
          ) : null}
          {step.state === 'running' && step.parts.length > 0 ? (
            <View style={styles.parts}>
              {step.parts.map((part, index) => (
                <StepRow
                  key={index}
                  text={part.text}
                  state={part.done ? 'done' : 'running'}
                  small
                />
              ))}
            </View>
          ) : null}
        </StepRow>
      ))}
      <View style={styles.outline}>
        {OUTLINE.map(({ opacity, name, meta }) => (
          <View key={opacity} style={[styles.row, { opacity }]}>
            <View style={styles.ring} />
            <View style={styles.lines}>
              <View style={[styles.bar, { width: name }]} />
              <View style={[styles.bar, styles.thin, { width: meta }]} />
            </View>
          </View>
        ))}
      </View>
    </View>
  )
}

/**
 * The steps an answer took, folded to one line over it once it has come
 * ("5 steps · 41 s", D1): pressed, the list opens where it stands.
 */
export function WorkedFold({ worked }: { worked: Worked }): ReactNode {
  const [open, setOpen] = useState(false)
  const count = worked.steps.length
  const words = `${count} ${count === 1 ? 'step' : 'steps'} · ${duration(worked.ms)}`
  const Chevron = open ? ChevronUp : ChevronDown
  return (
    <View style={styles.fold}>
      <Press
        feedback="dim"
        onPress={() => setOpen(was => !was)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${words}: ${open ? 'hide' : 'show'} them`}
        style={styles.foldLine}
        testID="ask-worked"
      >
        <Check size={iconSize.small} tone="good" />
        <Text style={styles.foldText}>{words}</Text>
        <Chevron size={iconSize.small} tone="textMuted" />
      </Press>
      {open ? (
        <View style={styles.body} testID="ask-worked-steps">
          {worked.steps.map((step, index) => (
            <StepRow key={index} text={step.text} state="done" />
          ))}
        </View>
      ) : null}
    </View>
  )
}

/** One step, and under it whatever it holds (its thought, its parts). */
function StepRow({
  text,
  state,
  seconds = 0,
  small = false,
  children,
}: {
  text: string
  state: State
  seconds?: number
  small?: boolean
  children?: ReactNode
}): ReactNode {
  const { theme } = useUnistyles()
  return (
    <View style={styles.stepWrap}>
      <View style={styles.step}>
        {state === 'done' ? (
          <View
            style={[
              styles.mark,
              small && styles.markSmall,
              { backgroundColor: theme.colors.goodWash },
            ]}
          >
            <Check size={small ? iconSize.tiny - 2 : iconSize.tiny} tone="good" />
          </View>
        ) : state === 'running' ? (
          <View style={[styles.mark, small && styles.markSmall]}>
            <Spinner />
          </View>
        ) : (
          <View style={[styles.mark, small && styles.markSmall, styles.waiting]} />
        )}
        <Text
          style={[
            styles.label,
            small && styles.labelSmall,
            state === 'running' && styles.now,
            state === 'waiting' && styles.later,
          ]}
          numberOfLines={1}
        >
          {text}
        </Text>
        {state === 'running' && seconds > 0 ? (
          <Text style={styles.seconds}>{seconds} s</Text>
        ) : null}
      </View>
      {children}
    </View>
  )
}

function stateOf(step: AskStep): State {
  return step.done ? 'done' : step.waiting ? 'waiting' : 'running'
}

/** "41 s", "1 min 12 s". */
function duration(ms: number): string {
  const all = Math.max(1, Math.round(ms / 1000))
  const minutes = Math.floor(all / 60)
  return minutes > 0 ? `${minutes} min ${all % 60} s` : `${all} s`
}

/** The faint rows under the steps, fading down: a name and its line under it. */
const OUTLINE = [
  { opacity: 0.9, name: '46%', meta: '22%' },
  { opacity: 0.6, name: '62%', meta: '18%' },
  { opacity: 0.35, name: '38%', meta: '24%' },
] as const

/** A step's mark and the room beside it: what its thought and parts are set in by. */
const MARK = 18

const styles = StyleSheet.create(theme => ({
  body: { gap: space.snug, paddingVertical: space.xs },
  stepWrap: { gap: space.xs },
  step: { flexDirection: 'row', alignItems: 'center', gap: space.snug },
  mark: {
    width: MARK,
    height: MARK,
    borderRadius: MARK / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markSmall: { width: 14, height: 14, borderRadius: 7 },
  // Planned and not begun: an empty ring, drawn in dashes.
  waiting: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: theme.colors.borderStrong,
  },
  label: { flexShrink: 1, color: theme.colors.textSecondary, fontSize: type.sub },
  labelSmall: { fontSize: type.small },
  now: { color: theme.colors.textPrimary },
  later: { color: theme.colors.textMuted },
  seconds: {
    marginLeft: 'auto',
    color: theme.colors.textMuted,
    fontSize: type.small,
    fontVariant: ['tabular-nums'],
  },
  thought: {
    marginLeft: MARK + space.snug,
    color: theme.colors.textMuted,
    fontFamily: fonts.serifItalic,
    fontSize: type.body,
  },
  parts: {
    marginLeft: MARK / 2,
    paddingLeft: MARK / 2 + space.snug - 1.5,
    borderLeftWidth: 1.5,
    borderLeftColor: theme.colors.border,
    gap: space.tight,
  },
  fold: { gap: space.sm },
  foldLine: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.tight,
    paddingHorizontal: space.snug,
    paddingVertical: space.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  foldText: { color: theme.colors.textMuted, fontSize: type.small },
  outline: { gap: space.xs, marginTop: space.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.tight,
    paddingLeft: 28,
  },
  ring: {
    width: MARK,
    height: MARK,
    borderRadius: MARK / 2,
    borderWidth: 1.5,
    borderColor: theme.colors.borderStrong,
  },
  lines: { flex: 1, gap: space.tight },
  bar: { height: 12, borderRadius: 6, backgroundColor: theme.colors.surface3 },
  thin: { height: 9 },
}))
