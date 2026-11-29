import { useState, useEffect } from 'react'
import api from '../lib/api'
import { useLang } from '../context/LangContext'
import ConfirmDialog from './ConfirmDialog'
import { ListRowSkeleton } from './Skeleton'
import HotmailQueue from './HotmailQueue'
import { loadQueue } from '../lib/hotmailQueue'

export default function GmailAccounts({ resumeQueue = false }) {
  const [queueOpen, setQueueOpen] = useState(resumeQueue)
  const [accounts, setAccounts] = useState([])
  const [loading, setLoading] = useState(true)
  const [connecting, setConnecting] = useState(false)
  const [connectingHotmail, setConnectingHotmail] = useState(false)
  const [pop3Open, setPop3Open] = useState(false)
  const [pop3Text, setPop3Text] = useState('')
  const [pop3Saving, setPop3Saving] = useState(false)
  const [pop3Result, setPop3Result] = useState(null)
  const [actionId, setActionId] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [search, setSearch] = useState('')
  const { t, lang } = useLang()
  const locale = lang === 'en' ? 'en-US' : 'th-TH'
  // Re-read on every render so the banner updates after the queue modal closes.
  const pendingQueueCount = (loadQueue()?.items || []).filter(i => i.status === 'pending' || i.status === 'active').length

  const query = search.trim().toLowerCase()
  const filteredAccounts = query
    ? accounts.filter(acc => acc.email.toLowerCase().includes(query))
    : accounts

  async function load() {
    try {
      const res = await api.get('/gmail/accounts')
      // Addresses given to sub-users are not mailboxes; they're managed on the Sub-users page.
      setAccounts(res.data.filter(acc => acc.provider !== 'alias'))
    } finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  async function connectGmail() {
    setConnecting(true)
    try {
      const res = await api.get('/gmail/connect')
      window.location.href = res.data.url
    } catch (err) {
      alert(err.response?.data?.error || t('error_occurred'))
      setConnecting(false)
    }
  }

  async function connectHotmail() {
    setConnectingHotmail(true)
    try {
      const res = await api.get('/hotmail/connect')
      window.location.href = res.data.url
    } catch (err) {
      alert(err.response?.data?.error || t('error_occurred'))
      setConnectingHotmail(false)
    }
  }

  async function addPop3() {
    setPop3Saving(true)
    setPop3Result(null)
    try {
      const res = await api.post('/pop3/accounts', { text: pop3Text })
      setPop3Result(res.data)
      // Keep only the lines that failed so they can be fixed and retried.
      const failedEmails = new Set(res.data.failed.map(f => f.email.toLowerCase()))
      setPop3Text(pop3Text.split('\n').filter(line => failedEmails.has(line.trim().split(/[:|\s]/)[0].toLowerCase())).join('\n'))
      if (res.data.added.length > 0) await load()
    } catch (err) {
      setPop3Result({ error: err.response?.data?.error || t('error_occurred') })
    } finally {
      setPop3Saving(false)
    }
  }

  function closePop3() {
    setPop3Open(false)
    setPop3Result(null)
  }

  function deleteAccount(id, email) {
    setDialog({
      icon: '🗑️',
      title: lang === 'th' ? 'ลบ Gmail Account' : 'Remove Gmail Account',
      message: lang === 'th'
        ? `ต้องการลบ ${email} ออกจากระบบ?\nOTP ทั้งหมดของบัญชีนี้จะถูกลบด้วย`
        : `Remove ${email} from system?\nAll OTPs from this account will be deleted.`,
      confirmLabel: lang === 'th' ? 'ลบ' : 'Remove',
      cancelLabel:  lang === 'th' ? 'ยกเลิก' : 'Cancel',
      onConfirm: async () => {
        setActionId(id)
        try { await api.delete(`/gmail/accounts/${id}`); await load() }
        finally { setActionId(null) }
      },
    })
  }

  return (
    <div>
      <ConfirmDialog dialog={dialog} onClose={() => setDialog(null)} />
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-5">
        <div className="flex-1">
          <h2 className="font-bold text-white text-lg">{t('gmail_title')}</h2>
          <p className="text-xs text-slate-500 mt-0.5">{t('gmail_subtitle')}</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
          <button onClick={connectGmail} disabled={connecting}
            className="btn-primary px-4 py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-50 w-full sm:w-auto">
            {connecting
              ? <><span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />{t('gmail_connecting')}</>
              : t('gmail_connect')}
          </button>
          <button onClick={connectHotmail} disabled={connectingHotmail}
            className="px-4 py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-50 w-full sm:w-auto rounded-xl border border-blue-500/40 text-blue-400 hover:bg-blue-500/10 transition-all font-medium">
            {connectingHotmail
              ? <><span className="w-3.5 h-3.5 border-2 border-blue-400/30 border-t-blue-400 rounded-full animate-spin" />{t('gmail_connecting')}</>
              : t('gmail_connect_hotmail')}
          </button>
          <button onClick={() => setPop3Open(true)}
            className="px-4 py-2.5 text-sm flex items-center justify-center gap-2 w-full sm:w-auto rounded-xl border border-amber-500/40 text-amber-400 hover:bg-amber-500/10 transition-all font-medium">
            {lang === 'th' ? '+ เพิ่ม InstAddr' : '+ Add InstAddr'}
          </button>
          <button onClick={() => setQueueOpen(true)}
            className="px-4 py-2.5 text-sm flex items-center justify-center gap-2 w-full sm:w-auto rounded-xl border border-blue-500/40 text-blue-400 hover:bg-blue-500/10 transition-all font-medium">
            {lang === 'th' ? '+ เชื่อม Hotmail ต่อเนื่อง' : '+ Connect many Hotmails'}
          </button>
        </div>
      </div>

      {!queueOpen && pendingQueueCount > 0 && (
        <button onClick={() => setQueueOpen(true)}
          className="w-full mb-4 text-left text-sm px-4 py-3 rounded-xl border border-blue-500/30 bg-blue-500/5 text-blue-300 hover:bg-blue-500/10">
          {lang === 'th'
            ? `▶ ทำต่อ: ยังเหลือ Hotmail ที่ต้องเชื่อมอีก ${pendingQueueCount} บัญชี`
            : `▶ Continue: ${pendingQueueCount} Hotmail(s) left to connect`}
        </button>
      )}

      {queueOpen && (
        <HotmailQueue
          connectedEmails={new Set(accounts.map(a => a.email.toLowerCase()))}
          onClose={() => setQueueOpen(false)}
        />
      )}

      {pop3Open && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={closePop3}>
          <div className="card-dark w-full max-w-lg p-5" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-white mb-1">{lang === 'th' ? 'เพิ่มอีเมล InstAddr' : 'Add InstAddr mailboxes'}</h3>
            <p className="text-xs text-slate-500 mb-3">
              {lang === 'th'
                ? 'วางบรรทัดละ 1 บัญชี รูปแบบ email:password (รหัสจากหน้า POP/IMAP ในแอป InstAddr)'
                : 'One per line as email:password (the password from the POP/IMAP screen in the InstAddr app)'}
            </p>
            <textarea
              value={pop3Text}
              onChange={e => setPop3Text(e.target.value)}
              rows={8}
              placeholder={'name1@adadad.uk:password1\nname2@mbox.re:password2'}
              className="input-dark w-full font-mono text-xs"
              spellCheck={false}
            />
            {pop3Result && (
              <div className="mt-3 text-xs space-y-1 max-h-40 overflow-y-auto">
                {pop3Result.error && <p className="text-red-400">{pop3Result.error}</p>}
                {pop3Result.added?.length > 0 && (
                  <p className="text-emerald-400">
                    {lang === 'th' ? `เพิ่มสำเร็จ ${pop3Result.added.length} บัญชี` : `Added ${pop3Result.added.length} mailbox(es)`}
                  </p>
                )}
                {pop3Result.failed?.map(f => (
                  <p key={f.email} className="text-red-400 font-mono break-all">✕ {f.email} — {f.error}</p>
                ))}
              </div>
            )}
            <div className="flex gap-2 justify-end mt-4">
              <button onClick={closePop3} className="px-4 py-2 text-sm rounded-xl border border-slate-600 text-slate-300 hover:bg-slate-700/40">
                {lang === 'th' ? 'ปิด' : 'Close'}
              </button>
              <button onClick={addPop3} disabled={pop3Saving || !pop3Text.trim()}
                className="btn-primary px-4 py-2 text-sm flex items-center gap-2 disabled:opacity-50">
                {pop3Saving && <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                {pop3Saving ? (lang === 'th' ? 'กำลังตรวจสอบ...' : 'Checking...') : (lang === 'th' ? 'เพิ่ม' : 'Add')}
              </button>
            </div>
          </div>
        </div>
      )}

      {!loading && accounts.length > 0 && (
        <div className="mb-4">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none text-sm">🔍</span>
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={lang === 'th' ? 'ค้นหาอีเมล...' : 'Search email...'}
              aria-label={lang === 'th' ? 'ค้นหาอีเมล' : 'Search email'}
              className="input-dark w-full !pl-9 !pr-9"
            />
            {search && (
              <button onClick={() => setSearch('')}
                aria-label={lang === 'th' ? 'ล้างการค้นหา' : 'Clear search'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors text-sm">
                ✕
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-600 mt-1.5 px-1">
            {query
              ? (lang === 'th' ? `พบ ${filteredAccounts.length} จาก ${accounts.length} บัญชี` : `${filteredAccounts.length} of ${accounts.length} account(s)`)
              : (lang === 'th' ? `ทั้งหมด ${accounts.length} บัญชี` : `${accounts.length} account(s)`)}
          </p>
        </div>
      )}

      {loading ? (
        <div className="space-y-2">{[1,2,3].map(i => <ListRowSkeleton key={i} />)}</div>
      ) : accounts.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 sm:py-24 text-center px-4">
          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-2xl sm:text-3xl mb-4">📬</div>
          <p className="text-slate-400 font-medium">{t('gmail_empty_title')}</p>
          <p className="text-slate-600 text-sm mt-1">{t('gmail_empty_sub')}</p>
        </div>
      ) : filteredAccounts.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center px-4">
          <p className="text-slate-400 font-medium">
            {lang === 'th' ? `ไม่พบอีเมล "${search}"` : `No email matching "${search}"`}
          </p>
          <button onClick={() => setSearch('')} className="text-xs text-purple-400 mt-2 hover:text-purple-300">
            {lang === 'th' ? 'ล้างการค้นหา' : 'Clear search'}
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {filteredAccounts.map(acc => (
            <div key={acc.id}
              className={`card-dark px-4 py-3.5 flex items-center gap-3 transition-opacity ${actionId === acc.id ? 'opacity-40' : ''}`}>
              <div className="w-2 h-2 rounded-full bg-emerald-400 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="font-medium text-sm text-slate-100 truncate font-mono">{acc.email}</div>
                  {acc.provider === 'hotmail' && (
                    <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-md bg-blue-500/15 text-blue-400 border border-blue-500/25 font-semibold">Hotmail</span>
                  )}
                  {acc.provider === 'pop3' && (
                    <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-400 border border-amber-500/25 font-semibold">InstAddr</span>
                  )}
                </div>
                <div className="text-xs text-slate-600 mt-0.5">
                  {acc._count.otps} {t('gmail_otps')}
                  {acc.lastPolledAt && (
                    <span className="hidden sm:inline"> · {t('gmail_last_poll')} {new Date(acc.lastPolledAt).toLocaleTimeString(locale)}</span>
                  )}
                </div>
              </div>
              <button onClick={() => deleteAccount(acc.id, acc.email)} disabled={actionId === acc.id}
                className="text-xs px-2.5 sm:px-3 py-1.5 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 transition-colors flex-shrink-0">
                {t('gmail_delete')}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
