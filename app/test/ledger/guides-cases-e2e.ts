// The Validator guide cases guides-e2e.ts leaves out: a Réti node, two accounts on one node, a start below 30,000 ALGO
// and a refund after the deadline. Run the same way, with NUP_E2E=test/ledger/guides-cases-e2e.ts. NUP_CASE=reti, two or
// refund runs one of them; each works on its own ledger, so they can run at the same time.
import algosdk from 'algosdk'
import {
  close,
  env,
  errors,
  look,
  ok,
  open,
  openSaved,
  press,
  savedRequest,
  see,
  text,
  type,
  wallet,
  wordsOf,
} from './page'

const need = (k: string) => {
  const v = env[k]
  if (!v) throw new Error(`no ${k} from delegate.sh`)
  return v
}
const algod = new algosdk.Algodv2('', process.env.NUP_ALGOD ?? '')
const [owner, a1, a2] = [need('owner'), need('small1'), need('small2')]
const balance = async (a: string) => (await algod.accountInformation(a).do()).amount
/** An account the user already has, as the booking key. */
const account = () => {
  const { addr, sk } = algosdk.generateAccount()
  return { address: addr.toString(), words: algosdk.secretKeyToMnemonic(sk) }
}
const runs = (c: string) => !process.env.NUP_CASE || process.env.NUP_CASE === c
async function start(key: string) {
  await press('Set up upgrades')
  await press('I understand, start')
  await press('Use an account I already have')
  await type('Its address', key)
  await press('Continue')
  await see('Which node is this permission for?')
}
async function pay(from: string) {
  await see('Save the request file')
  await wallet(wordsOf(from))
  await press('Save the request file')
  await see('Test passed')
  await press('Sign in test wallet')
}
async function activate() {
  await see('Switch the permission on')
  await see('Test passed')
  await press('Activate')
  await see('may now book upgrades for this node')
}
/** Books the first free time; returns the text of the time step. */
async function book(words: string) {
  await wallet(words)
  await press('Book an upgrade')
  await press('Algorand')
  await press('Continue')
  await see('How long may the booking stay valid?')
  const time = await text()
  await press('Review the booking')
  await see('Test passed')
  await press('Sign in test wallet')
  await see('Start window:')
  return time
}

try {
  if (runs('reti')) {
    await open()
    // A Réti pool node.
    const reti = account()
    await start(reti.address)
    await press('Réti pool node')
    await type('The account that owns', a1)
    await type('Réti validator number', '1')
    await type('Node number', '1')
    await press('Continue')
    await see('that account has to pay')
    ok(true, 'Réti: an account that does not own the validator is refused before paying')
    await type('The account that owns', owner)
    await look('reti-node')
    await press('Continue')
    await see('already has an active permission')
    await press('Continue')
    await pay(owner)
    await activate()
    await look('reti-done')
    await book(reti.words)
    await look('reti-booked')
    await press('Show my node')
    await see('Cancel the booking')
    await look('reti-card')
    ok(true, 'Réti: set up and booked')
    await type('Already set up?', reti.address)
    await press('Find my node')
    await see('type the Réti validator number')
    await look('reti-by-key')
    ok(true, 'Réti: a search by booking key asks for the validator number')
    await type('Already set up?', '1')
    await press('Find my node')
    await press(`Node 1 · key ${reti.address.slice(0, 4)}`)
    await press('Cancel the booking')
    await press('Review the cancellation')
    await see('Test passed')
    await press('Sign in test wallet')
    await see('Your node will not install this version now')
    await press('Show my node')
    await see('No upgrade is booked')
    ok(true, 'Réti: cancelled')
  }
  if (runs('two')) {
    await open()
    // Two accounts on one node, together under 30,000 ALGO online.
    const key = account()
    await start(key.address)
    await type('Your validator account', a1)
    await type('Other accounts that are online', a2)
    await look('two-node')
    await press('Continue')
    await pay(a1)
    await activate()
    await see('Bookings do not work yet: 1 more account')
    await look('two-first')
    ok(true, 'two accounts: after the first, the page says bookings do not work yet')
    await press('Continue with')
    await see('Which node is this permission for?')
    await press('Continue')
    await pay(a2)
    await activate()
    ok(!(await text()).includes('Bookings do not work yet'), 'two accounts: both gave the permission')
    await look('two-both')
    const time = await book(key.words)
    ok(
      time.includes('Less than 30,000 ALGO is online on this node'),
      'under 30,000 ALGO: the guide says it starts at once',
    )
    await look('small-booked')
    await press('Show my node')
    await see('Cancel the booking')
    await look('two-card')
    ok(
      (await text()).includes('under 30,000 ALGO online, no stake reserved'),
      'two accounts: booked together, nothing reserved',
    )
  }
  if (runs('refund')) {
    await open()
    // Paid, never activated, and the time ran out.
    await start(account().address)
    await type('Your validator account', a1)
    await press('Continue')
    await pay(a1)
    await see('Switch the permission on')
    await press('Leave this guide')
    const { sk } = algosdk.mnemonicToSecretKey(wordsOf(owner))
    const sp = await algod.getTransactionParams().do()
    // Every transaction makes a round here. A request may settle for 1,200 rounds.
    for (let i = 0; i < 1210; i += 10) {
      if (i % 500 === 0) Object.assign(sp, await algod.getTransactionParams().do())
      const filler = Array.from({ length: 10 }, (_, k) =>
        algosdk
          .makePaymentTxnWithSuggestedParamsFromObject({
            sender: owner,
            receiver: owner,
            amount: 0,
            note: new TextEncoder().encode(String(i + k)),
            suggestedParams: sp,
          })
          .signTxn(sk),
      )
      await Promise.all(filler.map((t) => algod.sendRawTransaction(t).do()))
    }
    await press('Continue a saved request')
    await openSaved('delegation')
    await see('This request is over')
    await see('Test passed')
    await look('refund-ready')
    const before = await balance(a1)
    await press('Return the money')
    await see('Confirmed in round')
    await see('The money is back in your validator account')
    await look('refund-done')
    // The ledger pays a few hundred microALGO of rewards a round, so the refund is checked to 0.01 ALGO.
    const back = (await balance(a1)) - before
    const { amount, escrow } = await savedRequest('delegation')
    ok(back >= amount - 1000 && back < amount + 10_000, `refund: ${back} of ${amount} microALGO came back`)
    ok((await balance(escrow)) === 0n, 'refund: the one-time address is empty')
  }
  ok(errors.length === 0, `no page errors ${errors.join('; ')}`)
} finally {
  close()
}
process.exit(0)
