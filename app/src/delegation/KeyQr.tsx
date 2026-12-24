// The new account's key as a QR, blurred until someone points at it (or taps it, or presses Enter on it). While it is
// covered, the blurred picture is of a stand-in text, so a screenshot or a shared screen gives nothing away.
import { useEffect, useRef, useState } from 'react'
import { qrSvg } from './delegate'

const STAND_IN = 'hidden '.repeat(24)

export function KeyQr({ words }: { words: () => string }) {
  const [open, setOpen] = useState(false)
  const [src, setSrc] = useState<string | null>(null)
  const pointer = useRef('')
  const box = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let live = true
    setSrc(null)
    void qrSvg(open ? words() : STAND_IN).then((q) => live && setSrc(q))
    return () => {
      live = false
    }
  }, [open, words])
  // A second guard besides the leave event: any mouse movement outside the picture covers it.
  useEffect(() => {
    if (!open) return
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && !box.current?.contains(e.target as globalThis.Node)) setOpen(false)
    }
    addEventListener('pointermove', move)
    return () => removeEventListener('pointermove', move)
  }, [open])
  return (
    <div className="key-qr">
      <button
        ref={box}
        type="button"
        aria-pressed={open}
        aria-label={open ? 'The key as a QR code. Press to hide it' : 'The key as a QR code, hidden. Press to show it'}
        className={open ? undefined : 'veiled'}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') setOpen(true)
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setOpen(false)
        }}
        onPointerDown={(e) => {
          pointer.current = e.pointerType
        }}
        onKeyDown={() => {
          pointer.current = ''
        }}
        onClick={() => {
          if (pointer.current !== 'mouse') setOpen((o) => !o)
        }}
        onBlur={() => setOpen(false)}
      >
        {src && <img className="qr" src={src} alt="" />}
        <span hidden={open}>Point here or tap to show</span>
      </button>
      <p className="hint">It hides again when you move the mouse away, or tap it once more.</p>
    </div>
  )
}
