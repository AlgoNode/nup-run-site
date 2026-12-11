// Release bundles on the Governance page without a ledger: the boxes, state and gate calls test/bundle-ledger.test.ts
// recorded from its private-ledger gate (NodeUp 0.5.8 program; NUP_WRITE_FIXTURES=1) go through the same read path
// (readBoxes against a stub, the history model, byVersion, the Versions panel). Two bundles of one 5.1.1 manifest:
// flags 3 (critical, consensus upgrade) with one binary approved, and flags 5 (binary-only, source code delayed).
import { afterAll, expect, test } from 'bun:test'
import { b64 } from '../src/chain'
import { readBoxes } from '../src/read/boxes'
import type { GateCall } from '../src/read/source'
import fixture from './fixtures/bundle-ledger.json'
import { governance } from './ledger/governance'

const dec = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(dec)
    : v && typeof v === 'object'
      ? 'b64' in v
        ? b64((v as { b64: string }).b64)
        : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]))
      : v

const realFetch = globalThis.fetch
afterAll(() => {
  globalThis.fetch = realFetch
})

test('Governance groups both bundles under 5.1.1 with their flags, the approval and the closed early paths', async () => {
  const values = fixture.boxes as Record<string, string>
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status })
    if (url.pathname.endsWith('/boxes')) return json({ boxes: Object.keys(values).map((name) => ({ name })) })
    if (url.pathname.endsWith('/box')) {
      const name = (url.searchParams.get('name') ?? '').replace(/^b64:/, '')
      return values[name] ? json({ name, value: values[name] }) : json({ message: 'box not found' }, 404)
    }
    return json({ message: 'unstubbed' }, 500)
  }) as typeof fetch
  const boxes = await readBoxes(fixture.appId)
  expect(boxes.proposals.map((p) => p.flags)).toEqual([3, 5])
  expect(boxes.early.size).toBe(3)
  const { html } = await governance(
    boxes,
    dec(fixture.calls) as GateCall[],
    fixture.params as Parameters<typeof governance>[2],
    fixture.round,
  )
  for (const text of ['critical', 'consensus upgrade', 'binary-only release, source code delayed', 'Bundle'])
    expect(html).toContain(text)
  expect(html).toContain('early path closed for good (binary-only)')
})
