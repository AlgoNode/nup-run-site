// NFD names on the Governance page: every address part shows its name in front and keeps the address.
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Addr, loadNames } from '../src/read/names'
import { Parts } from '../src/read/Panels'
import { BallotCell } from '../src/views/Governance'

const named = 'URTHOQHNY5B4ZZSOBFVAZXOYCHC7EHGYOGCIEJVHKVEPTWXVT7SAZDRIVE'
const plain = 'HEHACPBR64ZWDSQ2WJKJEVNHOLRGDPNUZPZ5KXJRGGL7C4OVDIYJ7MLSJ4'
const failed = 'WEE5J5EVEY57XSXSNM4757VCHDLDIT2Y2KG3YUMCXJ5K6OORDWXR735IJY'

test('a read name stands before the address, in seats and in history lines; others keep the address alone', async () => {
  const asked: string[][] = []
  const by = async (a: string[]) => {
    asked.push(a)
    return new Map([[named, 'urtho.at.algo']])
  }
  await loadNames([named, plain, named], by)
  await loadNames([named, plain], by)
  expect(asked).toEqual([[named, plain]])
  const seat = renderToStaticMarkup(<Addr a={named} n={10} />)
  expect(seat).toContain('urtho.at.algo')
  expect(seat).toContain(`title="${named}"`)
  expect(seat).toContain('URTHOQHNY5…T7SAZDRIVE')
  expect(renderToStaticMarkup(<Parts parts={['make ', { addr: named }]} labels={new Map()} />)).toContain(
    'urtho.at.algo',
  )
  expect(renderToStaticMarkup(<Addr a={plain} full />)).toBe(`<code title="${plain}">${plain}</code>`)
})

test('a failed lookup leaves the address and may be asked again', async () => {
  await loadNames([failed], async () => {
    throw new Error('offline')
  })
  expect(renderToStaticMarkup(<Addr a={failed} />)).not.toContain('strong')
  await loadNames([failed], async () => new Map([[failed, 'later.algo']]))
  expect(renderToStaticMarkup(<Addr a={failed} />)).toContain('later.algo')
})

test('the lookup chunk brings the Buffer that browsers lack', async () => {
  const node = globalThis.Buffer
  try {
    Reflect.deleteProperty(globalThis, 'Buffer')
    expect(globalThis.Buffer).toBeUndefined()
    await import(`../src/read/nfd?${Date.now()}`)
    const b = globalThis.Buffer.from('dXJ0aG8=', 'base64')
    expect(b).not.toBeInstanceOf(node)
    expect(b.toString('utf-8')).toBe('urtho')
  } finally {
    globalThis.Buffer = node
  }
})

test('a ballot has a button for phones beside its text; a seat without one has neither', () => {
  const state = { holds: new Map(), named: {} } as unknown as Parameters<typeof BallotCell>[0]['state']
  const cell = (b: Parameters<typeof BallotCell>[0]['b']) =>
    renderToStaticMarkup(
      <BallotCell seat={2} b={b} addr={plain} state={state} round={1} history={null} labels={new Map()} />,
    )
  const voted = cell({ kind: 'approve', hash: 'ab'.repeat(32) } as Parameters<typeof BallotCell>[0]['b'])
  expect(voted).toContain('<div class="wide-only">')
  expect(voted).toContain('aria-label="View the ballot of seat 2"')
  expect(cell(null)).toBe('<td class="hint">No vote</td>')
})
