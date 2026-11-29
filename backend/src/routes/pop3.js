const express = require('express');
const { authenticate, requireRole } = require('../middleware/auth');
const { verifyPop3Login } = require('../services/pop3.service');
const { invalidateAccountsCache } = require('../jobs/pollEmails');
const PLANS = require('../config/plans');
const prisma = require('../lib/prisma');

const router = express.Router();

const MAX_LINES = 500;
const VERIFY_CONCURRENCY = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// One mailbox per line: "email:password", "email|password" or "email password".
function parseLines(text) {
  const seen = new Set();
  const entries = [];
  const invalid = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([^\s:|]+)\s*[:|\s]\s*(\S.*)$/);
    const email = match?.[1].toLowerCase();
    if (!match || !EMAIL_RE.test(email)) {
      invalid.push(line.split(/[:|\s]/)[0]);
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    entries.push({ email, password: match[2].trim() });
  }
  return { entries, invalid };
}

// POST /api/pop3/accounts — add InstAddr (POP3) mailboxes in bulk
router.post('/accounts', authenticate, requireRole(['USER', 'ADMIN']), async (req, res) => {
  try {
    const { entries, invalid } = parseLines(req.body?.text);
    if (entries.length === 0) {
      return res.status(400).json({ error: 'ไม่พบบรรทัดที่ถูกต้อง (รูปแบบ email:password)' });
    }
    if (entries.length > MAX_LINES) {
      return res.status(400).json({ error: `เพิ่มได้ครั้งละไม่เกิน ${MAX_LINES} บัญชี` });
    }

    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    const existing = await prisma.gmailAccount.findMany({
      where: { userId: req.userId, provider: { not: 'alias' } },
      select: { email: true },
    });
    const existingEmails = new Set(existing.map((a) => a.email.toLowerCase()));
    if (user.role !== 'ADMIN') {
      const limit = PLANS[user.plan].maxGmails;
      const newCount = entries.filter((e) => !existingEmails.has(e.email)).length;
      if (limit !== -1 && existing.length + newCount > limit) {
        return res.status(403).json({
          error: `Plan ${user.plan} เพิ่มบัญชีได้สูงสุด ${limit} บัญชี (มีอยู่แล้ว ${existing.length})`,
        });
      }
    }

    const added = [];
    const failed = invalid.map((email) => ({ email, error: 'รูปแบบไม่ถูกต้อง' }));

    let next = 0;
    await Promise.all(Array.from({ length: Math.min(VERIFY_CONCURRENCY, entries.length) }, async () => {
      while (next < entries.length) {
        const { email, password } = entries[next++];
        try {
          await verifyPop3Login(email, password);
          await prisma.gmailAccount.upsert({
            where: { userId_email: { userId: req.userId, email } },
            update: { provider: 'pop3', accessToken: password, refreshToken: '', isActive: true },
            create: { email, provider: 'pop3', accessToken: password, refreshToken: '', userId: req.userId },
          });
          added.push(email);
        } catch (err) {
          failed.push({ email, error: err.message || 'login failed' });
        }
      }
    }));

    if (added.length > 0) invalidateAccountsCache();
    res.json({ added, failed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
