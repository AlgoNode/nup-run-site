// The governor guide in a real browser against the real gate on a private ledger (3 seats, 2 votes): every call it
// offers, signed in a wallet and by running the goal and Falcon commands it shows, also for rekeyed seats. Run like
// guides-e2e.ts, with NUP_E2E=test/ledger/governor-e2e.ts; NUP_CASE=votes or stops runs one half.
import algosdk from 'algosdk'
import { close, env, errors, find, js, look, ok, open, press, see, text, wallet, wordsOf, work } from './page'

const g = globalThis as Record<string, unknown>
g.__NUP__ = { network: 'private', label: 'Private', appId: env.gate, creator: env.owner, algod: process.env.NUP_ALGOD }
g.__NUP__ = { ...(g.__NUP__ as object), indexer: process.env.NUP_ALGOD, registry: env.registry, reti: env.reti }
g.__NUP__ = { ...(g.__NUP__ as object), mirror: 'https://nup.run/m', updater: '0.5.14', local: false }
const { build, readLive } = await import('../../src/gov/build')
const { algod } = await import('../../src/tx')

const sh = (cmd: string) => {
  const p = Bun.spawnSync(['bash', '-euo', 'pipefail', '-c', cmd], { cwd: work })
  if (p.exitCode) throw new Error(`${cmd}\n${p.stdout}${p.stderr}`)
  return p.stdout.toString()
}
const seats = (await readLive()).state.seats
const [s0, s1, s2] = seats as [string, string, string]
const send = async (txns: algosdk.Transaction[], words: string) => {
  const { sk } = algosdk.mnemonicToSecretKey(words)
  const { txid } = await algod.sendRawTransaction(txns.map((t) => t.signTxn(sk))).do()
  await algosdk.waitForConfirmation(algod, txid, 4)
}
const owner = env.owner as string
for (const s of seats) if (s !== owner) sh(`goal clerk send -f ${owner} -t ${s} -a 5000000`)

// Two files of one version wait for votes.
const digest = (n: number) => new Uint8Array(32).fill(n)
const masks = new Uint8Array(16)
masks[7] = 1
masks[15] = 2
const files = new Uint8Array([...digest(0xaa), ...digest(0xbb)])
const proposal = await build({ method: 'proposeRelease', args: [6, 0, 1, digest(0xcc), files, 0, masks] }, s0)
await send(proposal.txns, wordsOf(s0))

// Seat 1 is rekeyed to another key of the goal wallet, seat 2 later to a Falcon key.
const key1 = sh('goal account new').match(/[A-Z2-7]{58}/)?.[0] as string
sh(`goal clerk send -f ${s1} -t ${s1} -a 0 --rekey-to ${key1}`)

const runs = (c: string) => !process.env.NUP_CASE || process.env.NUP_CASE === c
async function start(seat: number, task: string) {
  await js('location.reload()')
  await press('Start the governor guide')
  await press(`Seat ${seat} ·`)
  await press('Continue')
  await press(task)
  await press('Continue')
}
/** Runs the commands on the page as a governor would, then waits for the page to find the call. */
async function run(edit = (c: string) => c) {
  await see('3. Sign it and send it')
  const c = (await js('[...document.querySelectorAll(".cmd pre")].map((p) => p.textContent).join("\\n")')) as string
  sh('rm -f *.txn *.signed')
  const out = sh(edit(c))
  await press('I sent it')
  return out
}
const pick = async (byte: string) => {
  const label = `[...document.querySelectorAll('#app .choice label')].find((l) => l.innerText.includes('algod ${byte.repeat(6)}'))`
  await js(`${label}.click()`)
}

try {
  await open()
  await js("location.hash = '#/gov'")
  await see('Are you a governor?')
  await look('governance')

  if (runs('votes')) {
    // Check in, seat 2, in the wallet.
    await press('Start the governor guide')
    await see('has never signed anything yet')
    await look('seat')
    await press('Seat 2 ·')
    await press('Continue')
    await see('Seat 2 has never signed anything')
    await see('Waiting: Algorand 6.0.1')
    await look('task')
    await press('Show that my seat is staffed')
    await press('Continue')
    await look('checkin')
    await press('Continue')
    await see('Where is your key?')
    await look('key')
    await press('Continue')
    await see('To sign here, connect')
    await wallet(wordsOf(s0))
    await see('connected with another account')
    ok(await js(`${find('Sign in test wallet')}.disabled`), 'another account cannot sign for the seat')
    await wallet(wordsOf(s2))
    await see('Test passed')
    await look('wallet')
    await press('Sign in test wallet')
    await see('Your seat is active')
    await look('done')
    ok(((await readLive()).state.seen?.[2] ?? 0n) > 0n, 'wallet: check-in')

    // Approve, seat 1, rekeyed, with goal.
    await start(1, 'Vote on a new Algorand version')
    await pick('aa')
    await see('What did your own check say?')
    await look('vote')
    await press('Both hashes are the same as mine')
    await press('Continue')
    await see('Another key signs for seat 1')
    await press('In the goal wallet of my own node')
    await press('Continue')
    await see('3. Sign it and send it')
    await look('goal')
    const raw = (await js(
      '[...document.querySelectorAll(".guide-step > .facts dd code")].map((c) => c.textContent).join(" ")',
    )) as string
    const printed = await run()
    await see('Your vote counts')
    await see('1 of the 2 votes needed are in')
    const missing = raw.split(' ').filter((v) => !printed.includes(v))
    ok(
      raw.split(' ').length === 7 && !missing.length,
      `goal: a rekeyed seat approves; inspect prints all 7 values ${missing}`,
    )

    // The deciding approval, seat 2, in the wallet.
    await start(2, 'Vote on a new Algorand version')
    await wallet(wordsOf(s2))
    await pick('aa')
    await press('Both hashes are the same as mine')
    await press('Continue')
    await press('Continue')
    await press('Sign in test wallet')
    await see('This file is approved')
    ok(true, 'wallet: the deciding approval')

    // Vote against the other file, rekeyed seat 1, in a wallet that holds the new key.
    await start(1, 'Vote on a new Algorand version')
    await js(`nupTestWallet(${JSON.stringify(wordsOf(key1))}, ${JSON.stringify(s1)})`)
    ok(!(await text()).includes('algod aaaaaa'), 'an approved file is no longer offered')
    await press('Something is different or looks wrong')
    await press('Continue')
    await press('Continue')
    await see('Test passed')
    await press('Sign in test wallet')
    await see('Your vote against counts')
    ok(true, 'wallet: a vote against, by a rekeyed seat')
  }
  if (runs('stops')) {
    // More time, seat 2, with a Falcon key.
    sh('algokey pq generate --scheme f1 --keyfile falcon.key')
    const falcon = sh('algokey pq info --keyfile falcon.key').match(/[A-Z2-7]{58}/)?.[0] as string
    sh(`goal clerk send -f ${s2} -t ${s2} -a 0 --rekey-to ${falcon}`)
    const withKey = (c: string) => c.replaceAll('YOUR_KEY_FILE', 'falcon.key')
    await start(2, 'Ask for more time')
    await look('hold')
    await press('Continue')
    await press('In a Falcon key file')
    await press('Continue')
    await see('3. Sign it and send it')
    await look('falcon')
    await run(withKey)
    await see('You have about')
    ok((await readLive()).state.holds.has(s2), 'Falcon: hold with its deposit')
    await start(2, 'Show that my seat is staffed')
    await press('Continue')
    await press('In a Falcon key file')
    await press('Continue')
    await run(withKey)
    await see('Your seat is active')
    ok(true, 'Falcon: check-in')

    // The hold stops an approval before anything is signed.
    await start(0, 'Vote on a new Algorand version')
    await wallet(wordsOf(s0))
    await press('Both hashes are the same as mine')
    await press('Continue')
    await press('Continue')
    await see('release on hold')
    ok(await js(`${find('Sign in test wallet')}.disabled`), 'an approval during a hold cannot be signed')

    // Stop everything, seat 0.
    await start(0, 'Something is wrong')
    await see('Are you sure')
    ok(await js(`${find('Continue')}.disabled`), 'a stop needs the check mark')
    await js('document.querySelector(".check input").click()')
    await look('pause')
    await wallet(wordsOf(s0))
    await press('Continue')
    await press('Continue')
    await press('Sign in test wallet')
    await see('New installations are stopped')
    await start(0, 'Show that my seat is staffed')
    ok((await readLive()).cycle % 2n === 1n, 'wallet: pause')
  }
  ok(errors.length === 0, `no page errors ${errors.join('; ')}`)
} finally {
  close()
}
process.exit(0)
