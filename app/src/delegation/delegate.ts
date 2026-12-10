// A new Ed25519 delegate B for Pera: its address, its 25 words once, and the QR Pera scans on
// "Recover an account → Algo25 → Scan QR Code" (the plain space-separated words, as the CLI's recovery QR).
// The secret lives only in this object; wipe() zeroes it. Nothing is stored, logged or sent.
import algosdk from 'algosdk'
import QRCode from 'qrcode'

export interface NewDelegate {
  address: string
  /** The 25 words; throws after wipe(). */
  words(): string
  wipe(): void
}

export function newDelegate(): NewDelegate {
  const account = algosdk.generateAccount()
  let sk: Uint8Array | null = account.sk
  return {
    address: account.addr.toString(),
    words() {
      if (!sk) throw new Error('the recovery words were already cleared')
      return algosdk.secretKeyToMnemonic(sk)
    },
    wipe() {
      sk?.fill(0)
      sk = null
    },
  }
}

/** QR as an SVG data URL: byte mode, error correction L, 4-module quiet zone (the CLI's payment-qr.awk). */
export async function qrSvg(text: string): Promise<string> {
  const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'L', margin: 4 })
  return `data:image/svg+xml;base64,${btoa(svg)}`
}

/** The QR's modules, row by row ("1" dark), with the quiet zone; tests decode this. */
export function qrModules(text: string): string[] {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'L' })
  const n = modules.size
  const rows: string[] = []
  for (let y = -4; y < n + 4; y++) {
    let row = ''
    for (let x = -4; x < n + 4; x++) row += x >= 0 && y >= 0 && x < n && y < n && modules.get(y, x) ? '1' : '0'
    rows.push(row)
  }
  return rows
}
