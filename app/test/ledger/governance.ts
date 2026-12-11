// The Governance page's read path for one snapshot of a gate with the two bundles test/bundle-ledger.test.ts creates
// (5.1.1, flags 3 by seat 0 with one binary approved, flags 5 by seat 1): the history model, byVersion and the
// Versions panel's markup, with the checks both the ledger test and its fixture test (test/bundle.test.ts) make.
import { expect } from 'bun:test'

/** The Governance read path for one snapshot: grouped versions and the Versions panel's markup. */
export async function governance(
  boxes: import('../../src/read/boxes').GateBoxes,
  calls: import('../../src/read/source').GateCall[],
  params: import('../../src/chain').AppParams,
  round: number,
) {
  const { derive, releaseAbi } = await import('../../src/read/history')
  const { byVersion } = await import('../../src/read/versions')
  const { ballot, decodeGlobal, num } = await import('../../src/contract')
  const { Versions } = await import('../../src/read/Panels')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const model = derive(calls, releaseAbi())
  const state = decodeGlobal(params)
  const sequence = num(state, 'sequence') ?? 0n
  const ballots = state.ballots.map(ballot)
  const grouped = byVersion(model, boxes, new Map(), {
    ballots,
    sequence,
    round,
    early: { threshold: num(state, 'early') ?? 0n, generation: num(state, 'attesters') ?? 0n },
  })
  const v = grouped.versions.find((g) => g.version === '5.1.1')
  expect(v?.source).toBe('chain')
  expect(v?.proposals.map((p) => [p.flags, p.digests.length, p.automated])).toEqual([
    [3, 3, false],
    [5, 3, false],
  ])
  expect(v?.proposals.map((p) => p.by)).toEqual([state.seats[0], state.seats[1]])
  const states = v?.digests.map((d) => [d.state, d.flags, d.early?.kind]).sort()
  expect(states).toEqual([
    ['approved', 3, undefined],
    ['awaiting', undefined, 'blocked'],
    ['awaiting', undefined, 'blocked'],
  ])
  const html = renderToStaticMarkup(
    createElement(Versions, {
      seats: state.seats,
      ballots,
      sequence,
      round,
      history: { source: 'time travel', model, scanned: [], head: round, progress: null, error: null },
      labels: new Map(),
      grouped,
      onScan: () => {},
    }),
  )
  return { grouped, html }
}
