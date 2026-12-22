import { useCallback, useEffect, useState } from 'react'

// Preferences stay on this device. They must never alter an imported game.
export function usePreference(key, initial) {
  const storageKey = 'dsh-kittens-game.' + key
  const [value, set] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey))
      if (stored !== null && typeof stored === typeof initial && !Array.isArray(stored)) return stored
    } catch { /* Storage can be disabled by the host. */ }
    return initial
  })
  return [value, useCallback(next => {
    set(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* Session-only. */ }
  }, [storageKey])]
}

const letters = {
  B:'Bonfire', V:'Village', S:'Science', W:'Workshop', T:'Trade', R:'Religion',
  P:'Space', I:'Time', C:'Challenges', M:'Achievements', A:'Stats'
}

// Numeric shortcuts use absolute engine positions. Arrows skip locked tabs.
export function useGameKeys(host, tabs, current, modal, select) {
  useEffect(() => {
    const options = modal === 'options'
    if (!tabs || modal && !options) return
    const node = host.current
    const doc = node.ownerDocument
    function navigate(e) {
      const el = e.target
      const inside = node.contains(el)
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || el.isContentEditable ||
          el.closest?.(options && inside ? 'textarea,[role=textbox]' : 'textarea,[role=textbox],dialog,[role=dialog]') ||
          el.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=button])')) return
      // Don't take modified browser/chat shortcuts from outside the game.
      // On an actual game control the Web UI allows numeric/arrow keyups
      // even with modifiers, including when a census dropdown has focus.
      if (!inside && (e.altKey || e.ctrlKey || e.metaKey || el.closest?.('input,select'))) return
      if (!inside && el !== doc.body && el !== doc.documentElement) {
        const tab = el.closest?.('[role=tab][aria-selected=true]')
        if (tab?.textContent.trim() !== 'kittens' || !tab.closest('[data-conversation-content]')?.contains(node)) return
      }
      if (!node.getClientRects().length || node.closest('[hidden],[inert]')) return
      let next
      if (/^Digit[0-9]$/.test(e.code) || (/^Numpad[0-9]$/.test(e.code) && /^[0-9]$/.test(e.key))) {
        const n = Number(e.code.at(-1)) || 10
        next = tabs.find(t => t.slot === n - 1)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        next = tabs[tabs.findIndex(t => t.id === current) + (e.key === 'ArrowLeft' ? -1 : 1)]
      } else if (e.shiftKey && !e.altKey && !e.ctrlKey && letters[e.key] !== current) {
        // Only the original letter bindings guard against reopening the active tab.
        // A numeric key deliberately renders it again (including the census sort).
        next = tabs.find(t => t.id === letters[e.key])
      }
      if (next) select(next.id)
    }
    doc.addEventListener('keyup', navigate)
    return () => doc.removeEventListener('keyup', navigate)
  }, [host, tabs, current, modal, select])
}

// The compact UI uses buttons for focusability. Where the original control
// was a link (or a pointer-only resource cell), suppress the extra native
// keyboard click: Space must not sell, disable a mine, spend or reset. Actual
// Web buttons (e.g. observe and queue-add) and DSH-only controls are untouched.
export function webControlKeys(event) {
  if (event.isComposing || event.nativeEvent.isComposing) return
  const mode = event.target.closest?.('button')?.closest('[data-web-keys]')?.dataset.webKeys
  if ((mode === 'link' || mode === 'pointer') && (event.key === ' ' || mode === 'pointer' && event.key === 'Enter')) event.preventDefault()
}

// Upstream handles Enter on a div/span itself, before any DOM click event.
export function webEnter(perform) {
  return event => {
    if (event.key !== 'Enter' || event.isComposing || event.nativeEvent.isComposing) return
    event.preventDefault()
    perform(event)
  }
}
