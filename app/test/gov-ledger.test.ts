// Acceptance of the governor-votes program on a private dev-mode ledger, driven through the app's own builders and
// submit. Needs the unreleased contract, so it runs only by itself with:
//   NUP_DEV_RELEASE=<staged release dir with contract/*.teal> NUP_LEDGER=http://127.0.0.1:4620 \
//   NUP_LEDGER_DATA=<node data dir> NUP_LEDGER_BANK=<genesis address with funds> bun test test/gov-ledger.test.ts
// The ledger's API runs without a token. Start one (algod 5.x, ~/go/bin) with a funded genesis wallet "Bank":
//   goal network create --devMode -r $NET -n p3gov -t template.json   # {"Genesis":{"Wallets":[{"Name":"Bank",...}]},...}
//   algocfg set -d $NET/Node -p EndpointAddress -v 127.0.0.1:4620
//   algocfg set -d $NET/Node -p DisableAPIAuth -v true; algocfg set -d $NET/Node -p EnableDeveloperAPI -v true
//   goal network start -r $NET        # NUP_LEDGER_DATA=$NET/Node, NUP_LEDGER_BANK=the Bank address from genesis.json
// Seat, attester and bank keys are generated here and live in memory only.
import { beforeAll, describe, expect, test } from 'bun:test'
import algosdk from 'algosdk'
import { type LedgerEnv, ledgerEnv, stageGate } from './ledger/gate'

const env = ledgerEnv()
const ledger = env?.ledger
const run = !!env

type Builders = typeof import('../src/gov/build')
type Tx = typeof import('../src/tx')
let b: Builders
let tx: Tx
let bytes: typeof import('../src/chain')
let contract: typeof import('../src/contract')
let appId = 0
const algod = new algosdk.Algodv2('', ledger ?? 'http://127.0.0.1:1')
const acct = () => algosdk.generateAccount()
const seats = Array.from({ length: 5 }, acct)
const attester = acct()
const bank = acct()
const addr = (a: algosdk.Account) => a.addr.toString()
const keyOf = new Map([...seats, attester, bank].map((a) => [addr(a), a.sk]))
const digest = (n: number) => new Uint8Array(32).fill(n)
const [t1, m1, t2, m2, t3] = [digest(1), digest(2), digest(3), digest(4), digest(6)]

async function send(txns: algosdk.Transaction[]): Promise<number> {
  const signed = txns.map((t) => {
    const sk = keyOf.get(t.sender.toString())
    if (!sk) throw new Error('no test key')
    return algosdk.signTransaction(t, sk).blob
  })
  const { txid } = await algod.sendRawTransaction(signed).do()
  return Number((await algosdk.waitForConfirmation(algod, txid, 8)).confirmedRound)
}
async function global(key: Uint8Array): Promise<Uint8Array | null> {
  const app = await algod.getApplicationByID(appId).do()
  const kv = app.params?.globalState?.find((s) => Buffer.from(s.key).equals(Buffer.from(key)))
  return kv ? kv.value.bytes : null
}
const vKey = (i: number) => bytes.concat([bytes.utf8('v'), bytes.itob(i)])
/** Builds through the app, checks the review, simulates and submits; returns the build and the confirmed events. */
async function act(who: algosdk.Account, a: Parameters<Builders['build']>[0]) {
  const review = await b.build(a, addr(who))
  const sim = await tx.simulate(review.txns)
  if (!sim.ok) return { review, sim, round: 0 }
  return { review, sim, round: await send(review.txns) }
}
const row = (r: { summary: [string, string][] }, k: string) => r.summary.find(([x]) => x === k)?.[1] ?? ''

describe.skipIf(!run)('governor-votes on a private ledger', () => {
  beforeAll(async () => {
    appId = (await stageGate(env as LedgerEnv, seats.map(addr), [...seats, attester].map(addr), bank)).appId
    b = await import('../src/gov/build')
    tx = await import('../src/tx')
    bytes = await import('../src/chain')
    contract = await import('../src/contract')
  }, 60_000)

  test('the gate runs the staged program and the app drives it', async () => {
    const { detectProgram } = await import('../src/contract')
    const { application } = await import('../src/chain')
    expect((await detectProgram((await application(appId)).params)).kind).toBe('current')
    expect(tx.method('hold')).not.toBeNull()
  })

  test('a majority names the automated attester', async () => {
    for (const [i, s] of seats.slice(0, 3).entries()) {
      const r = await act(s, { method: 'setAutoAttesters', args: [[addr(attester)], 1n] })
      expect(r.sim.failure).toBeUndefined()
      expect(row(r.review, 'Tally after this vote')).toContain(`${i + 1} approve · needs 3 of 5`)
    }
    expect(algosdk.encodeAddress((await global(bytes.concat([bytes.utf8('u'), bytes.itob(0)]))) as Uint8Array)).toBe(
      addr(attester),
    )
  })

  // approveRelease needs a bundle (manifest ‖ flags) listing the digest. m1 with flags 0 lists t1 and t3 (a seat
  // proposes), m2 with flags 2 lists t2 (the attester).
  test('a seat and the automated attester propose; repeats, unlisted digests and wrong deposits are refused', async () => {
    const { readProposals } = await import('../src/read/boxes')
    const masks = (n: number) => bytes.concat(Array.from({ length: n }, (_, i) => bytes.itob(1 << i)))
    const propose = (
      who: algosdk.Account,
      manifest: Uint8Array,
      version: bigint[],
      flags: number,
      ...digests: Uint8Array[]
    ) =>
      act(who, {
        method: 'proposeRelease',
        args: [...version, manifest, bytes.concat(digests), flags, masks(digests.length)],
      })
    const bySeat = await propose(seats[0] as algosdk.Account, m1, [5n, 3n, 0n], 0, t1, t3)
    expect(bySeat.sim.failure).toBeUndefined()
    // The deposit payment to the gate account, then the call with box p‖manifest‖flags (GOVERNANCE.md step 4).
    expect(bySeat.review.txns[0]?.payment?.amount).toBe(57_700n)
    expect(bySeat.review.txns[0]?.payment?.receiver.toString()).toBe(algosdk.getApplicationAddress(appId).toString())
    expect(bySeat.review.txns[1]?.applicationCall?.boxes.map((x) => Buffer.from(x.name).toString('hex'))).toEqual([
      Buffer.from(contract.proposalKey(m1, 0)).toString('hex'),
      Buffer.from('install.sh').toString('hex'), // the read-budget reference of a format 5 gate
    ])
    expect(bySeat.review.txns[1]?.fee).toBe(2_000n)
    const e = bySeat.sim.events.find((x) => x.name === 'ReleaseProposed')
    expect([e?.args.field2, e?.args.field3, e?.args.field4, e?.args.field5, e?.args.field8]).toEqual([
      0n,
      5n,
      3n,
      0n,
      0n,
    ])
    const byBot = await propose(attester, m2, [5n, 3n, 1n], 2, t2)
    expect(byBot.sim.failure).toBeUndefined()
    expect(byBot.review.txns[0]?.payment?.amount).toBe(41_700n)
    expect(byBot.sim.events.find((x) => x.name === 'ReleaseProposed')?.args.field2).toBe(1n)
    // The version on chain is the proposal's, read back from the p boxes.
    expect((await readProposals(appId)).map((p) => [p.version, p.digests.length])).toEqual([
      ['5.3.1', 1],
      ['5.3.0', 2],
    ])
    const again = await propose(seats[1] as algosdk.Account, m1, [5n, 3n, 0n], 0, t1)
    expect(again.review.refusal).toContain('manifest already proposed')
    expect(again.review.blocking).toBe(true)
    expect(again.sim.failure).toContain('manifest already proposed')
    // The attester cannot propose a binary-only bundle (the gate's words).
    const binaryOnly = await propose(attester, m2, [5n, 3n, 1n], 5, t2)
    expect(binaryOnly.review.refusal).toBe('binary-only needs a critical flag and an admin seat')
    expect(binaryOnly.sim.failure).toContain('binary-only needs a critical flag and an admin seat')
    const unlisted = await act(seats[0] as algosdk.Account, { method: 'approveRelease', args: [t2, m1, 0] })
    expect(unlisted.review.refusal).toContain('release not proposed')
    expect(unlisted.sim.failure).toContain('release not proposed')
    // A wrong deposit: the app's group with the payment one microAlgo short.
    const m5 = digest(5)
    const wrong = await b.build(
      { method: 'proposeRelease', args: [5n, 3n, 2n, m5, t1, 0, masks(1)] },
      addr(seats[0] as algosdk.Account),
    )
    const sp = await tx.suggested()
    const call = tx.call(
      {
        method: 'proposeRelease',
        args: [5n, 3n, 2n, m5, t1, 0, masks(1)],
        sender: addr(seats[0] as algosdk.Account),
        boxes: [contract.proposalKey(m5, 0)],
        fee: 2_000,
      },
      sp,
    )
    const short = tx.group([
      tx.payment(
        addr(seats[0] as algosdk.Account),
        tx.appAddress(),
        (wrong.txns[0]?.payment?.amount as bigint) - 1n,
        sp,
      ),
      call,
    ])
    expect((await tx.simulate(short)).failure).toContain('missing permit storage deposit')
  })

  test('one reject raises the threshold from 3 to 4 approvals', async () => {
    const [s0, s1, s2, s3, s4] = seats as [
      algosdk.Account,
      algosdk.Account,
      algosdk.Account,
      algosdk.Account,
      algosdk.Account,
    ]
    const seq = (await b.readLive()).sequence
    const first = await act(s0, { method: 'approveRelease', args: [t1, m1, 0] })
    // GOVERNANCE.md "Approve a release" step 3: t<target>, H<target> and p<manifest‖flags>, with 20 minimum fees.
    expect(first.review.txns[0]?.applicationCall?.boxes.map((x) => Buffer.from(x.name).toString('hex'))).toEqual([
      Buffer.from(contract.releaseKey(t1)).toString('hex'),
      Buffer.from(contract.holdKey(t1)).toString('hex'),
      Buffer.from(contract.proposalKey(m1, 0)).toString('hex'),
      Buffer.from('install.sh').toString('hex'), // the read-budget reference of a format 5 gate
    ])
    expect(row(first.review, 'Release bundle')).toBe(
      'version 5.3.0 · flags 0 (no flags) · one vote approves one binary · 0 of 2 digests approved, 2 open',
    )
    expect(first.review.txns[0]?.fee).toBe(20_000n)
    await act(s1, { method: 'approveRelease', args: [t1, m1, 0] })
    const rej = await act(s4, { method: 'reject', args: [t1, m1, 0] })
    // CLI parity (tests/governance.sh method_refs): reject references H<target>; its slot is "-" ‖ release ballot.
    expect(rej.review.txns[0]?.applicationCall?.boxes.map((x) => Buffer.from(x.name).toString('hex'))).toEqual([
      Buffer.from(contract.holdKey(t1)).toString('hex'),
      Buffer.from('install.sh').toString('hex'), // the read-budget reference of a format 5 gate
    ])
    const ballot = b.releaseBallot(seq, t1, m1, 0)
    expect(await global(vKey(4))).toEqual(bytes.concat([bytes.utf8('-'), ballot]))
    expect(await global(vKey(0))).toEqual(ballot)
    const third = await act(s2, { method: 'approveRelease', args: [t1, m1, 0] })
    expect(row(third.review, 'Tally after this vote')).toBe('3 approve · 1 reject · needs 4 of 5')
    expect((await b.readLive()).sequence).toBe(seq)
    const fourth = await act(s3, { method: 'approveRelease', args: [t1, m1, 0] })
    expect(row(fourth.review, 'Tally after this vote')).toContain('this vote decides')
    expect(fourth.sim.events.map((e) => e.name)).toContain('ReleaseApproved')
    expect((await b.readLive()).sequence).toBe(seq + 1n)
    // The Validator panel shows the approved release with the proposal's on-chain version and books it.
    const { readChain } = await import('../src/validator/find')
    const { liveSource } = await import('../src/validator/source')
    const chain = await readChain(liveSource(ledger), appId)
    expect(chain.gate.proposals).toBe(true)
    expect(
      chain.releases.map((r) => [Buffer.from(r.target).toString('hex'), r.proposal?.version, r.flags, r.mask]),
    ).toEqual([[Buffer.from(t1).toString('hex'), '5.3.0', 0, 1n]])
  })

  test('a hold refuses others, the holder’s approve ends it, abstain keeps an approve', async () => {
    const [s0, s1, s2, s3] = seats as algosdk.Account[] as [
      algosdk.Account,
      algosdk.Account,
      algosdk.Account,
      algosdk.Account,
    ]
    // A first hold pays the hold table and the binary's early record, which it blocks for good.
    const hold = await act(s1, { method: 'hold', args: [t2], release: { target: t2, manifest: m2, flags: 2 } })
    expect(hold.sim.failure).toBeUndefined()
    expect(hold.review.txns[0]?.payment?.amount).toBe(31_700n + 32_900n)
    expect(hold.review.txns[1]?.applicationCall?.boxes.map((x) => Buffer.from(x.name).toString('hex'))).toEqual([
      Buffer.from(contract.holdKey(t2)).toString('hex'),
      Buffer.from(contract.earlyKey(t2)).toString('hex'),
      Buffer.from('install.sh').toString('hex'), // the read-budget reference of a format 5 gate
    ])
    expect(hold.sim.events.map((e) => e.name)).toEqual(['EarlyBlocked', 'Held'])
    const blocked = await act(s0, { method: 'approveRelease', args: [t2, m2, 2] })
    expect(blocked.review.refusal).toContain('release on hold')
    expect(blocked.sim.failure).toContain('release on hold')
    const own = await act(s1, { method: 'approveRelease', args: [t2, m2, 2] })
    expect(row(own.review, 'Ends your hold')).toContain('counts at once')
    expect(own.sim.events.map((e) => e.name)).toEqual(['HoldEnded', 'Vote'])
    const ok = await act(s0, { method: 'approveRelease', args: [t2, m2, 2] })
    expect(ok.review.refusal).toBeUndefined()
    expect(ok.sim.failure).toBeUndefined()
    const before = await global(vKey(0))
    const abstain = await act(s0, { method: 'abstain', args: [], release: { target: t2, manifest: m2, flags: 2 } })
    expect(abstain.sim.events.map((e) => e.name)).toEqual(['Abstained'])
    expect(await global(vKey(0))).toEqual(before as Uint8Array)
    expect(row(abstain.review, 'Tally after this vote')).toBe('2 approve · needs 3 of 5')
    // A later hold on the same digest pays one entry; the holder's withdraw references and ends it.
    const second = await act(s2, { method: 'hold', args: [t2] })
    expect(second.review.txns[0]?.payment?.amount).toBe(16_000n)
    expect(second.sim.failure).toBeUndefined()
    expect((await act(s3, { method: 'approveRelease', args: [t2, m2, 2] })).sim.failure).toContain('release on hold')
    const again = await act(s1, { method: 'hold', args: [t2] })
    expect(again.review.refusal).toContain('hold already used')
    expect(again.sim.failure).toContain('hold already used')
    // A vote about another release ends the running hold: the call references both hold tables.
    const reject = await act(s2, { method: 'reject', args: [t1, m1, 0] })
    expect(reject.review.txns[0]?.applicationCall?.boxes.map((x) => Buffer.from(x.name).toString('hex'))).toEqual([
      Buffer.from(contract.holdKey(t1)).toString('hex'),
      Buffer.from(contract.holdKey(t2)).toString('hex'),
      Buffer.from('install.sh').toString('hex'), // the read-budget reference of a format 5 gate
    ])
    expect(row(reject.review, 'Ends your hold')).toContain('ends the hold you placed')
    expect(reject.sim.events.map((e) => e.name)).toEqual(['HoldEnded', 'Rejected'])
    // Withdraw with a running hold references its table only.
    const s3hold = await act(s3, { method: 'hold', args: [t1] })
    expect(s3hold.review.txns[0]?.payment?.amount).toBe(31_700n + 32_900n)
    const withdraw = await act(s3, { method: 'withdrawVote', args: [] })
    expect(withdraw.review.txns[0]?.applicationCall?.boxes.map((x) => Buffer.from(x.name).toString('hex'))).toEqual([
      Buffer.from(contract.holdKey(t1)).toString('hex'),
      Buffer.from('install.sh').toString('hex'), // the read-budget reference of a format 5 gate
    ])
    expect(withdraw.review.txns[0]?.fee).toBe(20_000n)
    expect(withdraw.sim.events.map((e) => e.name)).toEqual(['HoldEnded', 'VoteWithdrawn'])
    expect((await b.approvedReleases()).map((r) => [r.target, r.manifest])).toEqual([[t1, m1]])
  })

  test('check in moves seen', async () => {
    const s4 = seats[4] as algosdk.Account
    const r = await act(s4, { method: 'checkIn', args: [] })
    expect(r.sim.events.map((e) => e.name)).toEqual(['CheckedIn'])
    const seen = (await b.readLive()).state.seen
    expect(seen?.[4]).toBe(BigInt(r.round))
  })

  test('the guardian pauses; three seats resume with the itob(cycle) ballot', async () => {
    const paused = await act(seats[0] as algosdk.Account, { method: 'pause', args: [] })
    expect(paused.sim.events.map((e) => e.name)).toEqual(['Paused'])
    const tallies: string[] = []
    for (const s of seats.slice(0, 3)) {
      const r = await act(s, { method: 'resume', args: [] })
      expect(r.sim.failure).toBeUndefined()
      tallies.push(row(r.review, 'Tally after this vote'))
      if (tallies.length === 3) expect(r.sim.events.map((e) => e.name)).toEqual(['Vote', 'Resumed'])
    }
    expect(tallies).toEqual([
      '1 approve · needs 3 of 5',
      '2 approve · needs 3 of 5',
      '3 approve · needs 3 of 5 · this vote decides',
    ])
    expect((await b.readLive()).cycle).toBe(2n)
  })

  test('an automated attester can attest and every other call is refused', async () => {
    const report = digest(9)
    // An automated vouch reads the bundle and the early record; t1's record is blocked (seat 3's hold), so the vouch is
    // recorded and ignored.
    const r = await act(attester, { method: 'attestRelease', args: [t1, m1, 0, 1, report] })
    expect(r.review.txns.at(-1)?.applicationCall?.boxes.map((x) => Buffer.from(x.name).toString('hex'))).toEqual([
      Buffer.from(contract.proposalKey(m1, 0)).toString('hex'),
      Buffer.from(contract.earlyKey(t1)).toString('hex'),
      Buffer.from('install.sh').toString('hex'), // the read-budget reference of a format 5 gate
    ])
    expect(row(r.review, 'Early path')).toContain('already closed for good')
    expect(r.sim.failure).toBeUndefined()
    const e = r.sim.events[0]
    expect(e?.name).toBe('Attested')
    expect(e?.args.field2).toBe(1n) // automated (ARC-56 names event fields field1..6)
    for (const a of [
      { method: 'checkIn', args: [] },
      { method: 'abstain', args: [] },
      { method: 'pause', args: [] },
      { method: 'withdrawVote', args: [] },
      { method: 'hold', args: [t1] },
      { method: 'approveRelease', args: [t1, m1, 0] },
      { method: 'reject', args: [t1, m1, 0] },
      { method: 'setPolicy', args: [15n, 20n, 10_000n, 500n, 1300n] },
    ])
      expect((await act(attester, a)).sim.failure).toContain('not a current admin')
    const { rolesOf } = await import('../src/gov/roles')
    expect(rolesOf((await b.readLive()).state, addr(attester))).toEqual({ seat: null, guardian: false, auto: true })
  })

  // GOVERNANCE.md "Upgrade the gate": the ballot is sha256(selector ‖ itob(seq) ‖ itob(target) ‖ decision); the app's
  // tally row counts the gate's own Vote events only when the preimages match. The deciding vote writes upg0, which
  // the Governance page reads as the pending upgrade; a later majority cancels it.
  test('three seats approve a gate upgrade (upg0 pending), three cancel it; history names both decisions', async () => {
    const [s0, s1, s2] = seats as [algosdk.Account, algosdk.Account, algosdk.Account]
    const program = [digest(0x61), digest(0x62), digest(0x63), 3, 17, 44, 3]
    const tallies: string[] = []
    let decided: Awaited<ReturnType<typeof act>> | null = null
    for (const s of [s0, s1, s2]) {
      const r = await act(s, { method: 'approveUpgrade', args: [0n, ...program] })
      expect(r.sim.failure).toBeUndefined()
      tallies.push(row(r.review, 'Tally after this vote'))
      decided = r
    }
    expect(tallies).toEqual([
      '1 approve · needs 3 of 5',
      '2 approve · needs 3 of 5',
      '3 approve · needs 3 of 5 · this vote decides',
    ])
    expect(decided?.sim.events.map((e) => e.name)).toEqual(['Vote', 'UpgradeApproved'])
    const [pending, registryUpgrade, renounce] = (await b.readLive()).state.upgrades
    expect([registryUpgrade, renounce]).toEqual([null, null])
    expect(pending).toMatchObject({ target: 0, pages: 3, uints: 17, slices: 44, format: 3, epoch: 0n })
    expect(Buffer.from(pending?.approval as Uint8Array).toString('hex')).toBe(Buffer.from(digest(0x61)).toString('hex'))
    for (const s of [s0, s1, s2]) {
      const r = await act(s, { method: 'cancelUpgrade', args: [0n] })
      expect(r.sim.failure).toBeUndefined()
    }
    expect((await b.readLive()).state.upgrades).toEqual([null, null, null])
  })

  test('a majority replaces the roster with 11 seats, then 11 with 11, within the flat fee', async () => {
    const extra = Array.from({ length: 6 }, acct)
    const sp = await tx.suggested()
    for (const a of extra) {
      keyOf.set(addr(a), a.sk)
      await send([tx.payment(addr(bank), addr(a), 1_000_000, sp)])
    }
    const roster = [...seats, ...extra].map(addr)
    const vote = async (voters: algosdk.Account[], list: string[]) => {
      for (const s of voters) {
        const r = await act(s, { method: 'replaceAdmins', args: [list] })
        expect(r.sim.failure).toBeUndefined()
        expect(r.review.txns[0]?.fee).toBe(30_000n)
      }
      expect((await b.readLive()).state.seats).toEqual(list)
    }
    await vote(seats.slice(0, 3), roster)
    // The heaviest roster change: 11 kept seats, every one moved.
    await vote([...seats, ...extra].slice(0, 6), [...roster].reverse())
  })
})
