// The tally of a proposal from the seats' current ballots, by the rule in the gate's majority():
// a decision needs approvals > seats/2 + rejects, where rejects (only ever against an approveRelease ballot) count
// only with 5 or more seats. Another seat's running hold on the release refuses its approval.
// Ballots carry the sequence in their hash, so a ballot from an earlier sequence never matches and is stale.
import type { Ballot, HoldEntry } from '../contract'
import type { Proposal } from './history'

export interface Tally {
  approvals: number[]
  rejects: number[]
  /** Rejects that raise the threshold (0 below 5 seats). */
  counted: number
  /** Approvals needed to decide. */
  needed: number
  /** Running holds on the target, by any seat. */
  holds: HoldEntry[]
}

/** Approvals the gate's majority() needs: more than half the seats plus the rejects, counted with 5 or more seats. */
export const needed = (seats: number, rejects: number): number => Math.floor(seats / 2) + (seats < 5 ? 0 : rejects) + 1

export function tally(ballots: (Ballot | null)[], ballot: string, holds: HoldEntry[] = []): Tally {
  const approvals: number[] = []
  const rejects: number[] = []
  ballots.forEach((b, seat) => {
    if (b?.hash !== ballot) return
    if (b.kind === 'approve') approvals.push(seat)
    else rejects.push(seat)
  })
  const seats = ballots.length
  const counted = seats < 5 ? 0 : rejects.length
  return { approvals, rejects, counted, needed: needed(seats, rejects.length), holds }
}

export type BallotStatus =
  | { kind: 'none' }
  | { kind: 'current'; proposal: Proposal; reject: boolean }
  | { kind: 'stale'; proposal: Proposal; reject: boolean }
  | { kind: 'unknown'; ballot: Ballot }

/** What a seat's ballot stands for at the current sequence. */
export function ballotStatus(b: Ballot | null, proposals: Map<string, Proposal>, sequence: bigint): BallotStatus {
  if (!b) return { kind: 'none' }
  const p = proposals.get(b.hash)
  if (!p) return { kind: 'unknown', ballot: b }
  return { kind: p.sequence === sequence ? 'current' : 'stale', proposal: p, reject: b.kind === 'reject' }
}

/** Proposals open at the current sequence: voted for (or rejected) and not decided. */
export function openProposals(proposals: Map<string, Proposal>, sequence: bigint): Proposal[] {
  return [...proposals.values()].filter((p) => p.sequence === sequence && !p.decided)
}

const verdicts = ['reproduced', 'tested', 'concern']
export const verdictName = (v: number): string => verdicts[v] ?? `verdict ${v}`
