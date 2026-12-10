// Governors panel, offline: the status rules and the raw block reader on blocks captured from a 5.1.1 private
// ledger (dev mode): a payment signed by a native Falcon-1024 account (round 4) and one by an Ed25519 account rekeyed
// to a Falcon key (round 6). Payments carry no application id, so they are read with appId 0. Plus the testnet block
// in which gate 781261064 was created.
import { describe, expect, test } from 'bun:test'
import { blockSignatures, pqStatus, pqTone, type Signature } from '../src/validator/governors'

const NATIVE = 'GD6V4RVWSWWSQAFKVMY5X3JMBNWC7EHBVUVFNJXYUQKB5LOWJVC7WYRILM'
const REKEYED = 'FHK5FBMVJAL4AILDDI74CKM2PYWX7NRBCZMS7YQEFW6P2AOXSDNGIPHTGI'
const SIGNER = 'X3GNFEBIORTGVZZA2BNBL5QQJ5XSY5ZWJZUJLI2KY4GRYWKADUIESEUVQ4'
const block = async (name: string) =>
  new Uint8Array(await Bun.file(`${import.meta.dir}/fixtures/pq/${name}`).arrayBuffer())

describe('blockSignatures', () => {
  test('a native Falcon signature: pqsig f1, no signer', async () => {
    const s = blockSignatures(await block('native-falcon-payment.msgp'), 0, new Set([NATIVE]))
    expect(s.get(NATIVE)).toEqual({ round: 4, kind: 'pqsig:f1', signer: null })
  })
  test('a rekeyed account signed by its Falcon key: pqsig f1 and sgnr', async () => {
    const s = blockSignatures(await block('rekeyed-falcon-payment.msgp'), 0, new Set([REKEYED]))
    expect(s.get(REKEYED)).toEqual({ round: 6, kind: 'pqsig:f1', signer: SIGNER })
  })
  test('other senders and other applications are skipped', async () => {
    const raw = await block('native-falcon-payment.msgp')
    expect(blockSignatures(raw, 0, new Set([REKEYED])).size).toBe(0)
    expect(blockSignatures(raw, 781261064, new Set([NATIVE])).size).toBe(0)
  })
})

test('the call that created the gate counts: testnet gate 781261064, created by its seat 0 with Ed25519', async () => {
  const seat0 = 'COOP4HTKFJZCEZBDXCTCQBVIGOQXLBPNMBASVT3MYUCSDRZVYRVHFR6P2E'
  const s = blockSignatures(await block('testnet-gate-create-70045577.msgp'), 781261064, new Set([seat0]))
  expect(s.get(seat0)).toEqual({ round: 70045577, kind: 'sig', signer: null })
})

describe('pqStatus', () => {
  const sig = (kind: string, signer: string | null): Signature => ({ round: 1, kind, signer })
  const cases: [string | null, Signature | null, string][] = [
    [null, sig('pqsig:f1', null), 'native-falcon'],
    [SIGNER, sig('pqsig:f1', SIGNER), 'rekeyed-falcon'],
    [SIGNER, sig('sig', SIGNER), 'rekeyed-classic'],
    [SIGNER, sig('pqsig:f1', NATIVE), 'rekeyed-since'],
    [null, sig('sig', SIGNER), 'rekeyed-since'],
    [SIGNER, null, 'rekeyed-unseen'],
    [null, sig('sig', null), 'classic'],
    [null, sig('msig', null), 'classic'],
    [null, null, 'unseen'],
  ]
  for (const [auth, s, want] of cases) {
    test(`${want}: auth ${auth ? 'set' : 'none'}, ${s ? `${s.kind}${s.signer ? ' by a signer' : ''}` : 'no signature'}`, () => {
      expect(pqStatus(auth, s)).toBe(want as never)
    })
  }
  test('only Falcon statuses count as post-quantum', () => {
    expect(pqTone('native-falcon')).toBe('good')
    expect(pqTone('rekeyed-falcon')).toBe('good')
    expect(pqTone('classic')).toBe('warn')
    expect(pqTone('unseen')).toBe('none')
  })
})
