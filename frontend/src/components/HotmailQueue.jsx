import { useState } from 'react'
import api from '../lib/api'
import { useLang } from '../context/LangContext'
import { loadQueue, saveQueue, clearQueue, parseQueueText } from '../lib/hotmailQueue'

const STATUS_ICON = { done: '✅', failed: '❌', skipped: '⏭️', active: '⏳', pending: '⬜' }

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export default function HotmailQueue({ connectedEmails, onClose }) {
  const { lang } = useLang()
  const th = lang === 'th'
  const [queue, setQueue] = useState(() => loadQueue())
  const [text, setText] = useState('')
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  function update(next) {
    saveQueue(next)
    setQueue({ ...next })
  }

  function start() {
    const items = parseQueueText(text, connectedEmails)
    if (items.length === 0) {
      setError(th ? 'ไม่พบอีเมลในรายการ' : 'No emails found in the list')
      return
    }
    setError('')
    setText('')
    update({ items })
  }

  function discard() {
    clearQueue()
    setQueue(null)
  }

  const items = queue?.items || []
  // An "active" item means the user came back without finishing sign-in; offer it again.
  const current = items.find(i => i.status === 'active') || items.find(i => i.status === 'pending')
  const finished = items.filter(i => i.status !== 'pending' && i.status !== 'active').length
  const doneCount = items.filter(i => i.status === 'done').length
  const percent = items.length ? Math.round((finished / items.length) * 100) : 0

  async function openLogin() {
    if (!current) return
    setOpening(true)
    setError('')
    try {
      if (current.password) await copyText(current.password)
      const res = await api.get('/hotmail/connect', { params: { loginHint: current.email } })
      current.status = 'active'
      update(queue)
      window.location.href = res.data.url
    } catch (err) {
      setError(err.response?.data?.error || (th ? 'เกิดข้อผิดพลาด' : 'Something went wrong'))
      setOpening(false)
    }
  }

  function setStatus(item, status) {
    item.status = status
    item.note = ''
    update(queue)
  }

  async function copyPassword() {
    if (current?.password && await copyText(current.password)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card-dark w-full max-w-lg p-5 max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-white">{th ? 'เชื่อม Hotmail ต่อเนื่อง' : 'Connect Hotmails in a row'}</h3>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300" aria-label="close">✕</button>
        </div>

        {!queue ? (
          <>
            <p className="text-xs text-slate-500 mb-3">
              {th
                ? 'วางรายชื่อ บรรทัดละ 1 บัญชี (email:password) รายชื่อและรหัสเก็บไว้ในเบราว์เซอร์นี้เท่านั้น ไม่ส่งขึ้นเซิร์ฟเวอร์'
                : 'Paste one account per line (email:password). The list and passwords stay in this browser only and are never sent to the server.'}
            </p>
            <textarea
              value={text}
              onChange={e => setText(e.target.value)}
              rows={8}
              placeholder={'aaa@hotmail.com:Pass111\nbbb@outlook.com:Pass222'}
              spellCheck={false}
              className="input-dark w-full font-mono text-xs"
            />
            {error && <p className="text-xs text-red-400 mt-2">{error}</p>}
            <div className="flex justify-end mt-4">
              <button onClick={start} disabled={!text.trim()} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">
                {th ? 'เริ่มเชื่อม' : 'Start'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="text-xs text-slate-400 mb-1">
              {th ? `ทำแล้ว ${finished} / ${items.length} · เชื่อมสำเร็จ ${doneCount}` : `Done ${finished} / ${items.length} · connected ${doneCount}`}
            </div>
            <div className="h-2 rounded-full bg-slate-700/50 overflow-hidden mb-4">
              <div className="h-full bg-blue-500 transition-all" style={{ width: `${percent}%` }} />
            </div>

            {current ? (
              <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4 mb-4">
                <div className="text-xs text-slate-500">{th ? 'บัญชีนี้' : 'This account'}</div>
                <div className="font-mono text-sm text-slate-100 break-all">{current.email}</div>
                {current.password && (
                  <div className="flex items-center gap-2 mt-2">
                    <span className="text-xs text-slate-500">{th ? 'รหัส' : 'Password'}:</span>
                    <span className="font-mono text-xs text-slate-300 break-all">{current.password}</span>
                    <button onClick={copyPassword} className="text-xs px-2 py-1 rounded-lg border border-app text-slate-400 hover:text-blue-400">
                      {copied ? '✓' : (th ? 'คัดลอก' : 'copy')}
                    </button>
                  </div>
                )}
                {current.status === 'active' && (
                  <p className="text-xs text-amber-400 mt-2">
                    {th ? 'ยังเชื่อมบัญชีนี้ไม่เสร็จ กดเปิดหน้า login อีกครั้ง' : 'This one was not finished. Open the login again.'}
                  </p>
                )}
                <button onClick={openLogin} disabled={opening}
                  className="btn-primary w-full py-2.5 text-sm mt-3 disabled:opacity-50">
                  {opening
                    ? (th ? 'กำลังเปิด...' : 'Opening...')
                    : (th ? '▶ เปิดหน้า login Microsoft (คัดลอกรหัสให้แล้ว)' : '▶ Open Microsoft login (password copied)')}
                </button>
                {error && <p className="text-xs text-red-400 mt-2">{error}</p>}
                <div className="flex justify-between mt-2">
                  <button onClick={() => setStatus(current, 'skipped')} className="text-xs text-slate-500 hover:text-slate-300">
                    {th ? 'ข้ามบัญชีนี้' : 'Skip this one'}
                  </button>
                  <button onClick={onClose} className="text-xs text-slate-500 hover:text-slate-300">
                    {th ? 'หยุดไว้ก่อน (ทำต่อทีหลังได้)' : 'Pause (continue later)'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 mb-4 text-sm text-emerald-300">
                {th ? `เสร็จแล้ว เชื่อมสำเร็จ ${doneCount} จาก ${items.length} บัญชี` : `Finished: ${doneCount} of ${items.length} connected`}
              </div>
            )}

            <div className="overflow-y-auto flex-1 space-y-1 text-xs font-mono">
              {items.map(item => (
                <div key={item.email} className="flex items-center gap-2">
                  <span>{STATUS_ICON[item.status]}</span>
                  <span className="text-slate-300 break-all flex-1">{item.email}</span>
                  {item.note && (
                    <span className="text-slate-500 truncate max-w-[45%]">
                      {item.note === 'already' ? (th ? 'เชื่อมอยู่แล้ว' : 'already connected') : item.note}
                    </span>
                  )}
                  {(item.status === 'failed' || item.status === 'skipped') && (
                    <button onClick={() => setStatus(item, 'pending')} className="text-blue-400 hover:text-blue-300 font-sans">
                      {th ? 'ลองใหม่' : 'retry'}
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex justify-end mt-4">
              <button onClick={discard} className="text-xs px-3 py-1.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10">
                {th ? 'ลบรายการนี้ทิ้ง' : 'Clear this list'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
