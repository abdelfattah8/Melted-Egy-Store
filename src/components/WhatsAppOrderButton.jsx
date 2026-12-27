import { useEffect, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faWhatsapp } from '@fortawesome/free-brands-svg-icons'
import { getSettings } from '../utils/firestoreCache.js'
import { egyptWhatsAppNumber } from '../utils/orderFormat.js'
import toast from 'react-hot-toast'

/**
 * "DM to order": opens WhatsApp (number from Settings) with a prefilled message.
 * A real link, so phones open the app directly and nothing is blocked as a popup.
 */
export default function WhatsAppOrderButton({ message, disabled = false, disabledText, onOpen, className = 'add-to-cart-btn', style }) {
  const [number, setNumber] = useState('')
  useEffect(() => {
    let cancelled = false
    getSettings()
      .then(s => { if (!cancelled) setNumber(egyptWhatsAppNumber(s?.whatsappNumber || s?.transferNumber)) })
      .catch(err => console.error('Settings load failed:', err))
    return () => { cancelled = true }
  }, [])

  const css = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7, ...style }
  if (disabled) return <button className={className} disabled style={{ ...css, opacity: 0.55, cursor: 'not-allowed' }}>{disabledText || 'DM to order'}</button>

  function handleClick(e) {
    if (!number) { e.preventDefault(); toast.error('WhatsApp isn’t available right now — please try again in a moment'); return }
    onOpen?.()
  }
  return (
    <a
      className={className}
      href={number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : '#'}
      target="_blank" rel="noopener noreferrer"
      onClick={handleClick}
      style={css}
    >
      <FontAwesomeIcon icon={faWhatsapp} style={{ fontSize: 16 }} /> DM to order
    </a>
  )
}
