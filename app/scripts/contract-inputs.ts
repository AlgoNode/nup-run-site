// Copies the gate's interface from an extracted, signature-checked NodeUp release into src/generated/, keeping only
// what the app reads (methods, state, events, structs) so the full ARC-56 (bytecode, source maps) stays out of the
// bundle. Usage: bun scripts/contract-inputs.ts <release dir>
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const release = process.argv[2]
if (!release) throw new Error('usage: bun scripts/contract-inputs.ts <release dir>')
const out = join(import.meta.dir, '..', 'src', 'generated')
mkdirSync(out, { recursive: true })
const arc56 = await Bun.file(join(release, 'contract', 'Updater.arc56.json')).json()
const { name, methods, state, events, structs } = arc56
await Bun.write(join(out, 'Updater.arc56.json'), `${JSON.stringify({ name, methods, state, events, structs })}\n`)
await Bun.write(join(out, 'contract-pins.json'), Bun.file(join(release, 'lib', 'contract-pins.json')))
console.log(`contract inputs: ${name}, ${methods.length} methods, from ${release}`)
