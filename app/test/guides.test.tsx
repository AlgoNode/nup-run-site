// The Validator guides (B144): the key never shows by itself, every button explains itself, platforms read as words.
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { newDelegate } from '../src/delegation/delegate'
import { KeyQr } from '../src/delegation/KeyQr'
import SetupGuide from '../src/delegation/SetupGuide'
import platforms from '../src/generated/platform-index.json'
import { Act } from '../src/ui/Guide'
import { platformText } from '../src/validator/guides'

test('the key QR starts covered and asks for the words only when it is opened', () => {
  let asked = 0
  const key = newDelegate()
  const html = renderToStaticMarkup(
    <KeyQr
      words={() => {
        asked++
        return key.words()
      }}
    />,
  )
  expect(html).toContain('class="veiled"')
  expect(html).toContain('Point here or tap to show')
  expect(asked).toBe(0)
  key.wipe()
})

test('setup opens with what it is for, the risks, and the warning about the installer', () => {
  const html = renderToStaticMarkup(<SetupGuide onClose={() => {}} onNext={() => {}} />)
  for (const t of [
    'How it works',
    'Who does what',
    'Risks to know first',
    'you pay twice',
    'Nothing is created or paid',
  ])
    expect(html).toContain(t)
})

test('a button carries its explanation; every platform has a name in words', () => {
  expect(renderToStaticMarkup(<Act label="Go" note="Does this." onClick={() => {}} />)).toContain('<span>Does this.')
  const names = Object.keys(platforms).map(platformText)
  expect(new Set(names).size).toBe(names.length)
  expect(platformText('linux-amd64-deb')).toBe('Linux, Debian or Ubuntu package, Intel or AMD')
  expect(names.join()).not.toMatch(/amd64|arm64|darwin|undefined/)
})
