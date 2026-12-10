// The operator's ask: the Validator panel creates a delegation with B's QR for a Pera import. A generated B's
// recovery QR decodes (ZBar, an independent decoder, as the release's tests/payment-qr.py) to exactly its 25 words,
// and those words restore B; the payment QR decodes to the CLI's Pera link. The words never leave this process
// and are asserted by shape only. Skipped where libzbar is missing.
import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import algosdk from 'algosdk'
import { newDelegate, qrModules } from '../src/delegation/delegate'

const zbar = ['/usr/lib/x86_64-linux-gnu/libzbar.so.0', '/usr/lib/libzbar.so.0'].some(existsSync)
const decoder = `
import ctypes as c, sys
from ctypes.util import find_library
z = c.CDLL(find_library("zbar")); p = c.c_void_p
def f(n, r, *a):
    fn = getattr(z, "zbar_" + n); fn.restype, fn.argtypes = r, a; return fn
s = f("image_scanner_create", p)(); im = f("image_create", p)()
f("image_set_format", None, p, c.c_ulong)(im, int.from_bytes(b"Y800", "little"))
rows = sys.stdin.buffer.read().split()
n = len(rows); w = n * 6
px = b"".join(b"".join((b"\\x00" if ch == 49 else b"\\xff") * 6 for ch in r) * 6 for r in rows)
f("image_set_size", None, p, c.c_uint, c.c_uint)(im, w, w)
f("image_set_data", None, p, c.c_char_p, c.c_ulong, p)(im, px, len(px), None)
assert f("scan_image", c.c_int, p, p)(s, im) == 1
sys.stdout.buffer.write(f("symbol_get_data", c.c_char_p, p)(f("image_first_symbol", p, p)(im)))
`
const decode = (text: string): string => {
  const p = Bun.spawnSync(['python3', '-I', '-c', decoder], { stdin: Buffer.from(qrModules(text).join('\n')) })
  if (p.exitCode !== 0) throw new Error('ZBar could not decode the QR')
  return p.stdout.toString()
}

test.skipIf(!zbar)('a generated B: Pera recovery QR holds exactly its 25 words, which restore B', () => {
  const b = newDelegate()
  const words = b.words()
  expect(/^[a-z]{3,8}( [a-z]{3,8}){24}$/.test(words)).toBe(true)
  expect(decode(words) === words).toBe(true)
  expect(algosdk.mnemonicToSecretKey(words).addr.toString()).toBe(b.address)
  b.wipe()
  expect(() => b.words()).toThrow('cleared')
})

test.skipIf(!zbar)('payment QR decodes to the Pera link the CLI shows', () => {
  const link = 'perawallet://32LBGWPSGFNS6IEBM6YFV2TX3JTCVSP3NNCQQK3PAWZKDK6QNUEW7XZZZU?amount=3281300'
  expect(decode(link)).toBe(link)
})
