import { describe, expect, it } from 'vitest'
import {
  combineRuns,
  describeProfile,
  frameStats,
  judgeMotion,
  type MotionSamples,
  motionProfile,
  summarizeMotion,
} from '../src/lib/motion.ts'

describe('frameStats', () => {
  it('reports p50, p95, p99 and the worst frame, never a bare average', () => {
    const deltas = [...Array(98).fill(16.7), 50, 120]
    expect(frameStats(deltas)).toEqual({
      frames: 100,
      p50: 16.7,
      p95: 16.7,
      p99: 50.7,
      worst: 120,
      dropped: 2,
    })
  })

  it('returns null stats when no frame was recorded', () => {
    expect(frameStats([])).toBeNull()
  })
})

const samples = (over: Partial<MotionSamples> = {}): MotionSamples => ({
  frameDeltas: Array(60).fill(16.7),
  longFrames: [],
  shifts: [],
  scrollStartMs: 1000,
  ...over,
})

describe('summarizeMotion', () => {
  it('adds up layout shifts that happened without recent input', () => {
    const m = summarizeMotion(
      samples({
        shifts: [
          { value: 0.05, hadRecentInput: false },
          { value: 0.3, hadRecentInput: true },
          { value: 0.02, hadRecentInput: false },
        ],
      }),
    )
    expect(m.cls).toBeCloseTo(0.07, 6)
  })

  it('totals blocking time from long animation frames', () => {
    const m = summarizeMotion(
      samples({
        longFrames: [
          { duration: 120, blockingDuration: 70, startTime: 200 },
          { duration: 60, blockingDuration: 10, startTime: 300 },
        ],
      }),
    )
    expect(m.longFrames).toBe(2)
    expect(m.blockingMs).toBe(80)
    expect(m.worstLongFrameMs).toBe(120)
  })
})

describe('judgeMotion', () => {
  it('passes a smooth, stable page', () => {
    expect(judgeMotion(summarizeMotion(samples()))).toEqual([])
  })

  it('flags janky scrolling, long frames and layout shift with the number behind each', () => {
    const issues = judgeMotion(
      summarizeMotion(
        samples({
          frameDeltas: [...Array(80).fill(16.7), ...Array(20).fill(60)],
          longFrames: [{ duration: 240, blockingDuration: 190, startTime: 1500 }],
          shifts: [{ value: 0.2, hadRecentInput: false }],
        }),
      ),
    )
    expect(issues.map((i) => i.kind)).toEqual(['jank', 'long-frame', 'layout-shift'])
    expect(issues[0]?.detail).toMatch(/p95 60ms/)
    expect(issues[1]?.detail).toMatch(/while scrolling/)
    expect(issues[1]?.detail).toMatch(/190ms in scripts/)
  })

  it('says a long frame during load with no script time is rendering work', () => {
    const [issue] = judgeMotion(
      summarizeMotion(
        samples({ longFrames: [{ duration: 520, blockingDuration: 0, startTime: 400 }] }),
      ),
    )
    expect(issue?.detail).toMatch(/while loading/)
    expect(issue?.detail).toMatch(/style, layout or paint/)
  })
})

describe('combineRuns', () => {
  it('takes the median of each value, so one noisy run cannot raise a flag alone', () => {
    const quiet = summarizeMotion(samples())
    const freeze = summarizeMotion(
      samples({ longFrames: [{ duration: 520, blockingDuration: 0, startTime: 400 }] }),
    )
    const m = combineRuns([quiet, freeze, quiet])
    expect(m.runs).toBe(3)
    expect(m.worstLongFrameMs).toBe(0)
    expect(m.worstLongFrame).toBeNull()
    expect(m.maxLongFrameMs).toBe(520)
    expect(judgeMotion(m)).toEqual([])
  })

  it('keeps a freeze that happens in most runs, with the cause from the median run', () => {
    const freeze = (ms: number) =>
      summarizeMotion(
        samples({ longFrames: [{ duration: ms, blockingDuration: 150, startTime: 1500 }] }),
      )
    const m = combineRuns([freeze(300), freeze(250), summarizeMotion(samples())])
    expect(m.worstLongFrameMs).toBe(250)
    expect(m.worstLongFrame).toEqual({ phase: 'scrolling', scriptMs: 150 })
    expect(judgeMotion(m).map((i) => i.kind)).toEqual(['long-frame'])
  })

  it('returns a single run unchanged apart from the run count', () => {
    const one = summarizeMotion(samples({ shifts: [{ value: 0.2, hadRecentInput: false }] }))
    expect(combineRuns([one])).toEqual({ ...one, runs: 1, maxLongFrameMs: 0 })
  })
})

describe('motionProfile', () => {
  it('measures at desktop speed by default', () => {
    expect(motionProfile(false)).toEqual({
      name: 'desktop',
      viewport: { width: 1280, height: 800 },
      isMobile: false,
      hasTouch: false,
      cpuSlowdown: 1,
    })
  })

  it('slows the processor 4x and uses a phone-sized touch window for --phone', () => {
    const phone = motionProfile(true)
    expect(phone.cpuSlowdown).toBe(4)
    expect(phone.viewport).toEqual({ width: 390, height: 844 })
    expect(phone.isMobile && phone.hasTouch).toBe(true)
    expect(describeProfile(phone)).toBe('390px phone, 4x slower CPU')
    expect(describeProfile(motionProfile(false))).toBe('1280px desktop')
  })
})
