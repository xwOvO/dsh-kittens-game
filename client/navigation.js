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
export function useGameKeys(host, tabs, current, blocked, select) {
  useEffect(() => {
    if (!tabs || blocked) return
    const node = host.current
    const doc = node.ownerDocument
    function navigate(e) {
      const el = e.target
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.metaKey || e.ctrlKey ||
          el.isContentEditable || el.closest?.('textarea,input,select,[role=textbox],dialog,[role=dialog]')) return
      if (!node.contains(el) && el !== doc.body && el !== doc.documentElement) {
        const tab = el.closest?.('[role=tab][aria-selected=true]')
        if (tab?.textContent.trim() !== 'kittens' || !tab.closest('[data-conversation-content]')?.contains(node)) return
      }
      if (!node.getClientRects().length || node.closest('[hidden],[inert]')) return
      let next
      if (e.shiftKey) next = tabs.find(t => t.id === letters[e.key.toUpperCase()])
      else if (/^Digit[0-9]$/.test(e.code) || (/^Numpad[0-9]$/.test(e.code) && /^[0-9]$/.test(e.key))) {
        const n = Number(e.code.at(-1)) || 10
        next = tabs.find(t => t.slot === n - 1)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        next = tabs[tabs.findIndex(t => t.id === current) + (e.key === 'ArrowLeft' ? -1 : 1)]
      }
      if (next && next.id !== current) select(next.id)
    }
    doc.addEventListener('keyup', navigate)
    return () => doc.removeEventListener('keyup', navigate)
  }, [host, tabs, current, blocked, select])
}
