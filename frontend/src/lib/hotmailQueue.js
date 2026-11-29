// The bulk Hotmail list lives only in this browser (localStorage) so the
// passwords never reach the server. Microsoft sign-in navigates away from the
// site, so the queue is saved before leaving and updated on return.
const KEY = 'hotmailQueue'

export function loadQueue() {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function saveQueue(queue) {
  try { localStorage.setItem(KEY, JSON.stringify(queue)) } catch { /* storage unavailable */ }
}

export function clearQueue() {
  try { localStorage.removeItem(KEY) } catch { /* storage unavailable */ }
}

// One account per line: "email:password", "email|password", "email password" or just "email".
export function parseQueueText(text, connectedEmails) {
  const seen = new Set()
  const items = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^([^\s:|]+@[^\s:|]+)(?:\s*[:|\s]\s*(.*))?$/)
    if (!match) continue
    const email = match[1].toLowerCase()
    if (seen.has(email)) continue
    seen.add(email)
    const already = connectedEmails.has(email)
    items.push({ email, password: (match[2] || '').trim(), status: already ? 'done' : 'pending', note: already ? 'already' : '' })
  }
  return items
}

// Called by the dashboard when Microsoft redirects back.
export function recordQueueResult({ ok, email, reason }) {
  const queue = loadQueue()
  if (!queue) return
  const item = queue.items.find(i => i.status === 'active')
  if (!item) return
  if (ok) {
    item.status = 'done'
    item.note = email && email.toLowerCase() !== item.email ? `connected as ${email}` : ''
  } else {
    item.status = 'failed'
    item.note = reason || 'error'
  }
  saveQueue(queue)
}
