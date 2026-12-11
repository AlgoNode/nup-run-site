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
// Only the approval program's error messages by pc, so a refused simulation can name the contract's reason.
const approval = arc56.sourceInfo?.approval
const sourceInfo = approval && {
  approval: {
    pcOffsetMethod: approval.pcOffsetMethod,
    sourceInfo: approval.sourceInfo.filter((s: { errorMessage?: string }) => s.errorMessage),
  },
}
await Bun.write(
  join(out, 'Updater.arc56.json'),
  `${JSON.stringify({ name, methods, state, events, structs, sourceInfo })}\n`,
)
await Bun.write(join(out, 'contract-pins.json'), Bun.file(join(release, 'lib', 'contract-pins.json')))
// Platform masks of release proposals: bit i is the platform with platform_index i in the release's whitelist
// (GOVERNANCE.md "Flags and platform masks"). Only that map is copied; an older release without it gets {}.
const sources = await Bun.file(join(release, 'release-sources.json')).json()
await Bun.write(join(out, 'platform-index.json'), `${JSON.stringify(sources.platform_index ?? {})}\n`)
// Delegation: the registry pins and the escrow template the CLI compiles (lib/delegation.sh compile_delegation).
await Bun.write(join(out, 'delegation-pins.json'), Bun.file(join(release, 'lib', 'delegation-pins.json')))
await Bun.write(join(out, 'escrow.teal'), Bun.file(join(release, 'contract', 'delegation', 'escrow.teal')))
// The release's shared test vectors, for app tests only (never bundled).
const fixtures = join(import.meta.dir, '..', 'test', 'release')
mkdirSync(fixtures, { recursive: true })
for (const f of new Bun.Glob('*.json').scanSync(join(release, 'tests', 'fixtures')))
  await Bun.write(join(fixtures, f), Bun.file(join(release, 'tests', 'fixtures', f)))
console.log(`contract inputs: ${name}, ${methods.length} methods, from ${release}`)
