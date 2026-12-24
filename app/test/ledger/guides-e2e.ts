// Every Validator guide in a real browser against the real contracts on a private ledger: set up, book, automatic,
// skip, cancel, end, continue. Run like booking-e2e.ts, through delegate.sh:
//   NUP_E2E=test/ledger/guides-e2e.ts NUP_SITE=<built site> [NUP_SHOTS=<dir>] bash test/ledger/delegate.sh <repo>
import algosdk from 'algosdk'
import {
  close,
  cmd,
  env,
  errors,
  find,
  js,
  look,
  ok,
  open,
  openSaved,
  press,
  see,
  text,
  type,
  until,
  wallet,
  wordsOf,
} from './page'

const ownerWords = wordsOf(env.owner as string)

try {
  await open()
  await look('start')

  // Set up, with a new key.
  await press('Set up upgrades')
  await see('Risks to know first')
  await look('setup-how')
  await press('I understand, start')
  await see('Why you need a separate account')
  await look('setup-key')
  await press('Create the account')
  await see('Save the key, or you lose the account')
  await until('covered QR', () => js('!!document.querySelector(".key-qr .veiled img")'))
  const src = () => js('document.querySelector(".key-qr img")?.src')
  const covered = await src()
  ok(!(await js('!!document.querySelector(".words")')), 'the 25 words are not on the page by default')
  await look('setup-save')
  const [x, y] = JSON.parse(
    await js(`(() => { const e = document.querySelector('.key-qr button'); e.scrollIntoView({ block: 'center', behavior: 'instant' })
      const r = e.getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]) })()`),
  )
  const veiled = () => js('!!document.querySelector(".key-qr .veiled")')
  for (let i = 0; i < 12; i++) {
    await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await until('QR shown on hover', async () => !(await veiled()) && (await src()) !== covered)
    await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
    await until('QR covered again', async () => (await veiled()) && (await src()) === covered)
  }
  ok(true, 'the QR shows the key only under the mouse; covered, it is a stand-in')
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true })
  const tap = async () => {
    await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await tap()
  await until('QR shown on tap', async () => !(await js('!!document.querySelector(".key-qr .veiled")')))
  await tap()
  await until('QR covered by a second tap', () => js('!!document.querySelector(".key-qr .veiled")'))
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false })
  ok(true, 'a tap shows it and a second tap hides it')
  await press('Show 25 words')
  const words = (await js(
    '[...document.querySelectorAll(".words li")].map((l) => l.innerText.trim()).join(" ")',
  )) as string
  const b = algosdk.mnemonicToSecretKey(words).addr.toString()
  await press('Hide 25 words')
  ok(!(await js('!!document.querySelector(".words")')), 'the words hide again')
  await press('Copy 25 words')
  await see('Copied')
  ok(
    (await js('navigator.clipboard.readText()')) === words,
    'Copy puts the words on the clipboard without showing them',
  )
  await press("I've saved it")
  await see('removed from the clipboard')
  ok((await js('navigator.clipboard.readText()')).trim() === '', 'going on clears the clipboard')
  await type('In your wallet', env.owner as string)
  await see('This is a different account')
  ok(await js(`${find('Continue')}.disabled`), 'another address does not pass the check')
  await type('In your wallet', b)
  await see('It matches')
  await look('setup-check')
  await press('Continue')
  await see('Which node is this permission for?')
  await type('Your validator account', env.owner as string)
  await look('setup-node')
  await press('Continue')
  await see('already has an active permission')
  ok(true, 'an account with an active permission is warned before it pays twice')
  await press('Continue')
  await see('Save the request file')
  await wallet(ownerWords)
  ok(!(await text()).includes('Show payment QR'), 'paying waits for the saved request file')
  await look('setup-pay')
  await press('Save the request file')
  await press('Show payment QR')
  await see('Test passed')
  await look('setup-pay-saved')
  await press('Sign in test wallet')
  await see('Switch the permission on')
  await see('Test passed')
  await look('setup-activate')
  await press('Activate')
  await see('Your booking key is active')
  await look('setup-done')
  ok(true, 'set up: paid, activated')

  // Book with the new key.
  await wallet(words)
  await press('Book an upgrade')
  await see('Which version should be installed?')
  await press('Algorand')
  await look('book-version')
  await press('Continue')
  await see('How long may the booking stay valid?')
  await look('book-time')
  await press('Review the booking')
  await see('Test passed')
  await look('book-review')
  await press('Sign in test wallet')
  await see('Start window:')
  await look('book-done')
  await press('Show my node')
  await see('Cancel the booking')
  await look('node')
  ok(true, 'booked')

  // Cancel it with the booking key.
  await press('Cancel the booking')
  await see('Which account will sign?')
  await look('cancel-who')
  await press('Review the cancellation')
  await see('Test passed')
  await look('cancel-review')
  await press('Sign in test wallet')
  await see('Your node will not install this version now')
  await press('Show my node')
  await see('No upgrade is booked')
  ok(true, 'cancelled')

  // Automatic upgrades, then skip one version.
  await press('Automatic upgrades')
  await see('Which versions may be booked for you?')
  await look('auto-accept')
  await press('Continue')
  await type('System, install type', '0')
  await look('auto-machine')
  await press('Review the setting')
  await see('Test passed')
  await look('auto-review')
  await press('Sign in test wallet')
  await see('Saved on-chain')
  await press('Show my node')
  await see('Skip one version')
  await press('Skip one version')
  await press('Algorand')
  await look('skip-version')
  await press('Review')
  await see('Test passed')
  await press('Sign in test wallet')
  await see('Your other automatic settings did not change')
  await press('Show my node')
  ok(true, 'automatic level set and one version skipped')

  // End the permission with the validator account; leave after paying and finish from the saved file.
  await press('End the permission')
  await see('Which permission should end?')
  await look('end-which')
  await wallet(ownerWords)
  await press('Continue')
  await press('Save the request file')
  await see('Test passed')
  await press('Sign in test wallet')
  await see('One more step: the key still works')
  await look('end-finish')
  await press('Leave this guide')
  await press('Continue a saved request')
  await look('resume-file')
  await openSaved('revoke')
  await see('Paid, but not finished')
  await see('Test passed')
  await press('End permission now')
  await see('The permission has ended')
  ok(true, 'ended, after leaving in the middle and opening the saved file')
  ok(errors.length === 0, `no page errors ${errors.join('; ')}`)
} finally {
  close()
}
process.exit(0)
