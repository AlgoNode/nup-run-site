// Live and read-only against mainnet (NUP_LIVE=1): the delegation registry 3817328145 of gate 3814814814 is the pinned
// current program (version-2 requests), a request for a funded owner (the gate's own account, 10 ALGO, used only
// because no mainnet node has granted yet) compiles to an unsalted escrow, and its owner
// payment simulates with an empty signature. Nothing is submitted. The settle group cannot be simulated here: D is
// unfunded without a real payment (the private-ledger test settles for real).
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { fundingIn, ownerPayment, prepare, verify, watch } from '../src/delegation/escrow'
import { nativeScope, registryVersion } from '../src/delegation/request'
import { algod, simulate } from '../src/tx'

const live = process.env.NUP_LIVE === '1'
const owner = 'YP5ZTXQQ53UW3UO6HYJUFZQII7GERYMAXZBBWZ2SBCY2J4K45JIKHOXWY4'
const delegate = 'GQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2DINBUGQ2EJI4YQE'

test.skipIf(!live)(
  'mainnet: registry version, escrow, and A’s payment simulates',
  async () => {
    const app = await algod.getApplicationByID(3817328145).do()
    const version = registryVersion(
      app.params?.approvalProgram as Uint8Array,
      app.params?.clearStateProgram as Uint8Array,
    )
    expect(version).toBe(2)
    const teal = await Bun.file(join(import.meta.dir, '../src/generated/escrow.teal')).text()
    const sp = await algod.getTransactionParams().do()
    const start = Number((await algod.status().do()).lastRound)
    const r = await prepare(algod, teal, {
      owner,
      delegate,
      registry: 3817328145,
      expiry: start + 100_000,
      scope: nativeScope(3814814814, [owner]),
      kind: 0,
      genesis: Buffer.from(sp.genesisHash as Uint8Array).toString('base64'),
      start,
      minFee: Number(sp.minFee),
      version,
    })
    expect((await verify(algod, teal, r)).address).toBe(r.escrow)
    expect((await watch(algod, r, start)).state).toBe('waiting')
    const s = await simulate([ownerPayment(r, sp)])
    expect(s.failure).toBeUndefined()
    expect(s.ok).toBe(true)
  },
  30_000,
)

test.skipIf(!live)(
  'mainnet: the payset scan decodes 30 real blocks without a false match',
  async () => {
    const tip = Number((await algod.status().do()).lastRound)
    const r = {
      ...JSON.parse(await Bun.file(join(import.meta.dir, 'fixtures/delegation-v2-grant.json')).text()),
    }
    for (let round = tip - 30; round <= tip; round++) expect(await fundingIn(algod, r, round)).toBeNull()
  },
  60_000,
)
