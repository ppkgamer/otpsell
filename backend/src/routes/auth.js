const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { authenticate, requireRole } = require('../middleware/auth');
const PLANS = require('../config/plans');
const prisma = require('../lib/prisma');

const router = express.Router();

function signToken(user) {
  return jwt.sign({ userId: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
}

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const MAX_EXPIRY_DAYS = 3650;
const MAX_BULK_RENEWALS = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

// Renewals add to the time still remaining; an expired or unset assignment
// counts from today. Expiry is the end of the final day, Thailand time, so the
// sold period always covers that whole day regardless of the server timezone.
function computeExpiresAt(days, currentExpiry) {
  const base = currentExpiry && currentExpiry > new Date() ? currentExpiry.getTime() : Date.now();
  const bangkok = new Date(base + BANGKOK_OFFSET_MS);
  bangkok.setUTCDate(bangkok.getUTCDate() + days);
  bangkok.setUTCHours(23, 59, 59, 999);
  return new Date(bangkok.getTime() - BANGKOK_OFFSET_MS);
}

function bangkokDateString(daysFromToday) {
  return new Date(Date.now() + BANGKOK_OFFSET_MS + daysFromToday * DAY_MS).toISOString().slice(0, 10);
}

function isSelectableExpiryDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return false;
  return date >= bangkokDateString(1) && date <= bangkokDateString(MAX_EXPIRY_DAYS);
}

function expiryInputError({ days, date }) {
  if (date !== undefined) return isSelectableExpiryDate(date) ? null : 'date is not selectable';
  if (days === null || (Number.isInteger(days) && days >= 1 && days <= MAX_EXPIRY_DAYS)) return null;
  return `days must be a whole number from 1 to ${MAX_EXPIRY_DAYS}, or null`;
}

// { days } adds to the current expiry, { date } sets that exact date, and
// { days: null } removes the expiry.
function nextExpiry({ days, date }, currentExpiry) {
  if (date !== undefined) return new Date(`${date}T23:59:59.999+07:00`);
  return days === null ? null : computeExpiresAt(days, currentExpiry);
}

async function generateUniqueCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  for (let i = 0; i < 30; i++) {
    let code = '';
    for (let j = 0; j < 2; j++) code += letters[Math.floor(Math.random() * letters.length)];
    for (let j = 0; j < 4; j++) code += digits[Math.floor(Math.random() * digits.length)];
    const exists = await prisma.user.findUnique({ where: { code } });
    if (!exists) return code;
  }
  throw new Error('Cannot generate unique code');
}

// POST /api/auth/register
router.post('/register', async (req, res) => {
  try {
    const { email, username, password } = req.body;
    if (!email || !username || !password)
      return res.status(400).json({ error: 'email, username, password required' });

    const hashed = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { email, username, password: hashed, role: 'USER', plan: 'FREE' },
      select: { id: true, email: true, username: true, role: true, plan: true },
    });
    res.json({ token: signToken(user), user });
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ error: 'Email or username already taken' });
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.password)))
      return res.status(401).json({ error: 'Invalid credentials' });
    if (!user.isActive) return res.status(403).json({ error: 'Account disabled' });

    res.json({
      token: signToken(user),
      user: { id: user.id, email: user.email, username: user.username, role: user.role, plan: user.plan },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/code-login
router.post('/code-login', async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'code required' });
    const user = await prisma.user.findUnique({ where: { code: code.toUpperCase() } });
    if (!user || user.role !== 'SUBUSER') return res.status(401).json({ error: 'รหัสไม่ถูกต้อง' });
    if (!user.isActive) return res.status(403).json({ error: 'บัญชีถูกปิดใช้งาน' });
    res.json({
      token: signToken(user),
      user: { id: user.id, username: user.username, role: user.role, code: user.code },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      select: { id: true, email: true, username: true, role: true, plan: true, code: true, createdAt: true },
    });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/auth/password — change own password
router.patch('/password', authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword)
      return res.status(400).json({ error: 'currentPassword and newPassword required' });
    if (newPassword.length < 6)
      return res.status(400).json({ error: 'New password must be at least 6 characters' });

    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const valid = await bcrypt.compare(currentPassword, user.password);
    if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });

    const hashed = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ where: { id: req.userId }, data: { password: hashed } });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/subuser — USER creates sub-user
router.post('/subuser', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const { username } = req.body;
    if (!username) return res.status(400).json({ error: 'username required' });

    // เช็ค plan limit
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    const limit = PLANS[user.plan].maxSubUsers;
    if (limit !== -1) {
      const count = await prisma.user.count({ where: { parentId: req.userId, role: 'SUBUSER' } });
      if (count >= limit)
        return res.status(403).json({ error: `Plan ${user.plan} รองรับ sub-user ได้สูงสุด ${limit} คน` });
    }

    const code = await generateUniqueCode();
    const email = `${code.toLowerCase()}@subuser.internal`;
    const password = await bcrypt.hash(code, 10);

    const subUser = await prisma.user.create({
      data: { email, username, password, code, role: 'SUBUSER', parentId: req.userId },
      select: { id: true, username: true, code: true, role: true, isActive: true, createdAt: true },
    });
    res.json(subUser);
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ error: 'Username already taken' });
    res.status(500).json({ error: err.message });
  }
});

// GET /api/auth/subusers
router.get('/subusers', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    const subUsers = await prisma.user.findMany({
      where: { parentId: req.userId, role: 'SUBUSER' },
      select: {
        id: true, username: true, code: true, isActive: true, createdAt: true,
        assignedGmails: { include: { gmailAccount: { select: { id: true, email: true, isAdminManaged: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ subUsers, plan: user.plan }); // return string 'FREE'|'BASIC'|'PRO'
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/auth/subuser/:id/toggle
router.patch('/subuser/:id/toggle', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const su = await prisma.user.findFirst({ where: { id: req.params.id, parentId: req.userId } });
    if (!su) return res.status(404).json({ error: 'Sub-user not found' });
    const updated = await prisma.user.update({
      where: { id: req.params.id },
      data: { isActive: !su.isActive },
      select: { id: true, isActive: true },
    });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/auth/subuser/:id
router.delete('/subuser/:id', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const su = await prisma.user.findFirst({ where: { id: req.params.id, parentId: req.userId } });
    if (!su) return res.status(404).json({ error: 'Sub-user not found' });
    await prisma.user.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/subuser/:subUserId/assign
router.post('/subuser/:subUserId/assign', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const { subUserId } = req.params;
    const { gmailAccountId, days, date } = req.body;
    const hasExpiry = days !== undefined || date !== undefined;
    const inputError = hasExpiry ? expiryInputError({ days, date }) : null;
    if (inputError) return res.status(400).json({ error: inputError });

    const subUser = await prisma.user.findFirst({ where: { id: subUserId, parentId: req.userId } });
    if (!subUser) return res.status(404).json({ error: 'Sub-user not found' });
    const gmail = await prisma.gmailAccount.findFirst({ where: { id: gmailAccountId, userId: req.userId } });
    if (!gmail) return res.status(404).json({ error: 'Gmail account not found' });

    // เช็คว่า Gmail นี้ถูก assign ให้ sub-user อื่นของ user นี้แล้วหรือยัง
    const alreadyAssigned = await prisma.subUserGmail.findFirst({
      where: {
        gmailAccountId,
        subUserId: { not: subUserId },
        subUser: { parentId: req.userId },
      },
    });
    if (alreadyAssigned) {
      return res.status(400).json({ error: 'Gmail นี้ถูก assign ให้ sub-user อื่นแล้ว' });
    }

    const assignment = await prisma.subUserGmail.create({
      data: { subUserId, gmailAccountId, expiresAt: hasExpiry ? nextExpiry({ days, date }, null) : null },
    });
    res.json(assignment);
  } catch (err) {
    if (err.code === 'P2002') return res.status(400).json({ error: 'Already assigned' });
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/subuser/:subUserId/assign-emails
// Body: { emails: "a@x.com\nb@y.com", days | date }. Each address is matched to
// a connected mailbox; any other address becomes an alias that shows only the
// OTPs sent to it. Assigning an address the sub-user already has renews it.
const MAX_ASSIGN_EMAILS = 500;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.post('/subuser/:subUserId/assign-emails', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const { subUserId } = req.params;
    const { emails, days, date } = req.body;
    const hasExpiry = days !== undefined || date !== undefined;
    const inputError = hasExpiry ? expiryInputError({ days, date }) : null;
    if (inputError) return res.status(400).json({ error: inputError });

    const list = [...new Set(String(emails || '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
    if (list.length === 0) return res.status(400).json({ error: 'ใส่อีเมลอย่างน้อย 1 อีเมล' });
    if (list.length > MAX_ASSIGN_EMAILS) return res.status(400).json({ error: `ใส่ได้ครั้งละไม่เกิน ${MAX_ASSIGN_EMAILS} อีเมล` });

    const subUser = await prisma.user.findFirst({ where: { id: subUserId, parentId: req.userId } });
    if (!subUser) return res.status(404).json({ error: 'Sub-user not found' });

    const owned = await prisma.gmailAccount.findMany({
      where: { userId: req.userId },
      select: { id: true, email: true, isAdminManaged: true },
    });
    const accountByEmail = new Map(owned.map((a) => [a.email.toLowerCase(), a]));

    const assigned = [];
    const failed = [];
    for (const email of list) {
      try {
        if (!EMAIL_RE.test(email)) throw new Error('รูปแบบอีเมลไม่ถูกต้อง');

        let account = accountByEmail.get(email);
        if (account?.isAdminManaged) throw new Error('อีเมลนี้จัดการโดยแอดมิน');
        if (!account) {
          account = await prisma.gmailAccount.create({
            data: { email, provider: 'alias', accessToken: '', refreshToken: '', userId: req.userId },
            select: { id: true, email: true, isAdminManaged: true },
          });
          accountByEmail.set(email, account);
        }

        const takenByOther = await prisma.subUserGmail.findFirst({
          where: { gmailAccountId: account.id, subUserId: { not: subUserId }, subUser: { parentId: req.userId } },
          select: { subUser: { select: { username: true } } },
        });
        if (takenByOther) throw new Error(`assign ให้ ${takenByOther.subUser.username} อยู่แล้ว`);

        const current = await prisma.subUserGmail.findUnique({
          where: { subUserId_gmailAccountId: { subUserId, gmailAccountId: account.id } },
        });
        if (current) {
          if (hasExpiry) {
            await prisma.subUserGmail.update({
              where: { id: current.id },
              data: { expiresAt: nextExpiry({ days, date }, current.expiresAt) },
            });
          }
        } else {
          await prisma.subUserGmail.create({
            data: { subUserId, gmailAccountId: account.id, expiresAt: hasExpiry ? nextExpiry({ days, date }, null) : null },
          });
        }
        assigned.push(email);
      } catch (err) {
        failed.push({ email, error: err.message });
      }
    }

    res.json({ assigned, failed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/auth/subuser/:subUserId/assign/:gmailAccountId
router.delete('/subuser/:subUserId/assign/:gmailAccountId', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const { subUserId, gmailAccountId } = req.params;
    const subUser = await prisma.user.findFirst({ where: { id: subUserId, parentId: req.userId } });
    if (!subUser) return res.status(404).json({ error: 'Sub-user not found' });
    // ป้องกันไม่ให้ user ลบ admin-managed account ออก
    const gmail = await prisma.gmailAccount.findUnique({ where: { id: gmailAccountId } });
    if (gmail?.isAdminManaged) return res.status(403).json({ error: 'Cannot remove admin-managed account' });
    await prisma.subUserGmail.deleteMany({ where: { subUserId, gmailAccountId } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/auth/subuser/:subUserId/assign/:gmailAccountId/expiry
// Body: { days: 30 } adds to the current expiry; { date: 'YYYY-MM-DD' } sets
// that exact date; { days: null } removes the expiry.
router.patch('/subuser/:subUserId/assign/:gmailAccountId/expiry', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const { subUserId, gmailAccountId } = req.params;
    const { days, date } = req.body;
    const inputError = expiryInputError({ days, date });
    if (inputError) return res.status(400).json({ error: inputError });

    const subUser = await prisma.user.findFirst({ where: { id: subUserId, parentId: req.userId } });
    if (!subUser) return res.status(404).json({ error: 'Sub-user not found' });
    const gmail = await prisma.gmailAccount.findUnique({ where: { id: gmailAccountId } });
    if (gmail?.isAdminManaged) return res.status(403).json({ error: 'Cannot change admin-managed account' });

    const assignment = await prisma.subUserGmail.findUnique({
      where: { subUserId_gmailAccountId: { subUserId, gmailAccountId } },
    });
    if (!assignment) return res.status(404).json({ error: 'Assignment not found' });

    const updated = await prisma.subUserGmail.update({
      where: { id: assignment.id },
      data: { expiresAt: nextExpiry({ days, date }, assignment.expiresAt) },
      select: { expiresAt: true },
    });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/auth/subusers/expiry — renew many assignments at once, all or none
// Body: { assignmentIds: [...], days: 30 } or { assignmentIds: [...], date: 'YYYY-MM-DD' }
router.patch('/subusers/expiry', authenticate, requireRole(['USER']), async (req, res) => {
  try {
    const { assignmentIds, days, date } = req.body;
    if (!Array.isArray(assignmentIds) || assignmentIds.length === 0 || assignmentIds.length > MAX_BULK_RENEWALS
      || !assignmentIds.every((id) => typeof id === 'string')) {
      return res.status(400).json({ error: `assignmentIds must list 1 to ${MAX_BULK_RENEWALS} ids` });
    }
    if (date === undefined && days === null) return res.status(400).json({ error: 'days is required' });
    const inputError = expiryInputError({ days, date });
    if (inputError) return res.status(400).json({ error: inputError });

    const ids = [...new Set(assignmentIds)];
    const assignments = await prisma.subUserGmail.findMany({
      where: { id: { in: ids }, subUser: { parentId: req.userId } },
      select: { id: true, expiresAt: true, gmailAccount: { select: { isAdminManaged: true } } },
    });
    if (assignments.length !== ids.length) return res.status(404).json({ error: 'Assignment not found' });
    if (assignments.some((a) => a.gmailAccount.isAdminManaged)) {
      return res.status(403).json({ error: 'Cannot change admin-managed account' });
    }

    await prisma.$transaction(assignments.map((a) => prisma.subUserGmail.update({
      where: { id: a.id },
      data: { expiresAt: nextExpiry({ days, date }, a.expiresAt) },
    })));
    res.json({ updated: assignments.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/auth/my-expiries — the signed-in sub-user's accounts that have an expiry
router.get('/my-expiries', authenticate, requireRole(['SUBUSER']), async (req, res) => {
  try {
    const assignments = await prisma.subUserGmail.findMany({
      where: { subUserId: req.userId, expiresAt: { not: null } },
      select: { expiresAt: true, gmailAccount: { select: { id: true, email: true } } },
      orderBy: { expiresAt: 'asc' },
    });
    res.json(assignments.map((a) => ({
      gmailAccountId: a.gmailAccount.id,
      email: a.gmailAccount.email,
      expiresAt: a.expiresAt,
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
