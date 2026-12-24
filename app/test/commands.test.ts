// The goal and Falcon lines the governor guide shows, against the forms of GOVERNANCE.md. A ledger runs them in
// ledger/governor-e2e.ts.
import { expect, test } from 'bun:test'
import { utf8 } from '../src/chain'
import { commands, shown } from '../src/gov/commands'
import { appAddress, call, payment } from '../src/tx'

const seat = 'HEHACPBR64ZWDSQ2WJKJEVNHOLRGDPNUZPZ5KXJRGGL7C4OVDIYJ7MLSJ4'
const key = 'YP5ZTXQQ53UW3UO6HYJUFZQII7GERYMAXZBBWZ2SBCY2J4K45JIKHOXWY4'
const sp = { fee: 0n, minFee: 1000n, firstValid: 1n, lastValid: 1000n, genesisHash: new Uint8Array(32), flatFee: true }
const spare = utf8('install.sh')
const target = new Uint8Array(32).fill(0xaa)
const b64 = (n: number) => Buffer.from(new Uint8Array(32).fill(n)).toString('base64')

test('a check-in: the spare box, and three minimum fees with Falcon', () => {
  const txns = [call({ method: 'checkIn', args: [], sender: seat, boxes: [spare] }, sp)]
  const [write, sign] = commands('checkIn', txns, key, 'goal')
  expect(write.replaceAll(' \\\n  ', ' ')).toBe(
    `goal app method --app-id 3814814814 --from ${seat} --box str:install.sh --fee 1000 --method 'checkIn()void' --out request.txn`,
  )
  expect(sign).toContain(`goal clerk sign -S ${key} -i request.txn`)
  expect(commands('checkIn', txns, key, 'falcon')[0]).toContain('--fee 3000 ')
})

test('an approval: arguments in order, and the same values to compare', () => {
  const args = [15n, target, new Uint8Array(32).fill(0xcc), 2]
  const txns = [call({ method: 'approveRelease', args, sender: seat, boxes: [spare], fee: 20_000 }, sp)]
  const [write] = commands('approveRelease', txns, seat, 'goal')
  expect(write.match(/--arg \S+/g)).toEqual(['--arg 15', `--arg '"${b64(0xaa)}"'`, `--arg '"${b64(0xcc)}"'`, '--arg 2'])
  const rows = shown('approveRelease', txns)
  expect(rows.map((x) => x.label)).toEqual(['Method', 'Vote number', 'algod hash', 'Manifest hash', 'Flags'])
  expect(rows[1]?.text).toBe('15')
  expect(rows[2]?.raw).toBe(b64(0xaa))
})

test('a hold: the deposit first, and both parts signed with Falcon', () => {
  const pay = payment(seat, appAddress(), 64_600, sp, 0)
  const txns = [pay, call({ method: 'hold', args: [target], sender: seat, boxes: [spare], fee: 20_000 }, sp)]
  const [write, sign] = commands('hold', txns, key, 'falcon')
  expect(write).toContain(`-t ${appAddress()}`)
  expect(write).toContain('-a 64600 --fee 0 --out pay.txn')
  expect(write).toContain('cat pay.txn call.txn > both.txn')
  expect(sign.match(/algokey pq sign/g)).toHaveLength(2)
})
