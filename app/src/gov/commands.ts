// The same call as goal commands: written from the transactions the page built and tested, so the boxes, fee, deposit
// and arguments are the ones the chain needs now. The forms are GOVERNANCE.md's (quick start, "Sign for a rekeyed
// seat", "Sign with Falcon-1024", "Hold a release").
import type algosdk from 'algosdk'
import { equal, toB64, utf8 } from '../chain'
import { method } from '../tx'

export type Key = 'goal' | 'falcon'

const spare = utf8('install.sh')
const boxArg = (name: Uint8Array) => `--box ${equal(name, spare) ? 'str:install.sh' : `b64:${toB64(name)}`}`

/** One argument as `goal app method --arg` reads it: numbers bare, 32 bytes as a JSON base64 string. */
function arg(type: string, bytes: Uint8Array): string {
  if (type === 'byte[32]') return `--arg '"${toB64(bytes)}"'`
  if (/^uint\d+$/.test(type)) return `--arg ${bytes.reduce((n, b) => n * 256n + BigInt(b), 0n)}`
  throw new Error(`no goal form for ${type}`)
}

/** The call and its goal lines: write the request to request.txn, then sign and send it. */
export function commands(name: string, txns: algosdk.Transaction[], signer: string, key: Key): [string, string] {
  const m = method(name)
  const txn = txns.at(-1)
  const app = txn?.applicationCall
  if (!m || !txn || !app) throw new Error(`no ${name} call to write`)
  const pay = txns.length === 2 ? txns[0]?.payment : undefined
  if (txns.length !== (pay ? 2 : 1)) throw new Error('unexpected group')
  // A lone Falcon transaction pays three minimum fees; in a group the call's fee covers both.
  const fee = key === 'falcon' && !pay ? Math.max(Number(txn.fee), 3000) : Number(txn.fee)
  const call = [
    `goal app method --app-id ${app.appIndex} --from ${txn.sender}`,
    ...app.boxes.map((b) => boxArg(b.name)),
    `--fee ${fee} --method '${m.getSignature()}'`,
    ...m.args.map((a, i) => arg(String(a.type), app.appArgs[i + 1] as Uint8Array)),
    `--out ${pay ? 'call.txn' : 'request.txn'}`,
  ].join(' \\\n  ')
  const pq = (from: string, to: string) => `algokey pq sign --keyfile YOUR_KEY_FILE --txfile ${from} --outfile ${to}`
  const write = pay
    ? [
        `goal clerk send -f ${txn.sender} -t ${pay.receiver} \\\n  -a ${pay.amount} --fee ${txns[0]?.fee} --out pay.txn`,
        call,
        'cat pay.txn call.txn > both.txn',
        'goal clerk group -i both.txn -o request.txn',
      ].join('\n')
    : call
  const sign =
    key === 'goal'
      ? `goal clerk sign -S ${signer} -i request.txn -o request.signed`
      : pay
        ? [
            'goal clerk split -i request.txn -o part.txn',
            pq('part-0.txn', 'part-0.signed'),
            pq('part-1.txn', 'part-1.signed'),
            'cat part-0.signed part-1.signed > request.signed',
          ].join('\n')
        : pq('request.txn', 'request.signed')
  return [write, `${sign}\ngoal clerk rawsend -f request.signed`]
}

const says: Record<string, string> = {
  sequence: 'Vote number',
  target: 'algod hash',
  manifest: 'Manifest hash',
  flags: 'Flags',
}

/** What a wallet or `goal clerk inspect` shows for the call: each argument in the base64 both print. */
export function shown(name: string, txns: algosdk.Transaction[]): { label: string; text?: string; raw: string }[] {
  const m = method(name)
  const app = txns.at(-1)?.applicationCall
  if (!m || !app) return []
  return app.appArgs.map((b, i) => {
    const a = m.args[i - 1]
    if (!a) return { label: 'Method', text: name, raw: toB64(b) }
    const number = String(a.type).startsWith('uint') ? String(b.reduce((n, x) => n * 256n + BigInt(x), 0n)) : undefined
    return { label: says[a.name ?? ''] ?? a.name ?? '', text: number, raw: toB64(b) }
  })
}
