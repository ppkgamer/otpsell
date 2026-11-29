const { simpleParser } = require('mailparser');
const {
  isNetflixOTP, extractOTP,
  isNetflixHousehold, extractHouseholdLink,
  isNetflixNewDevice, extractPasswordResetLink,
  isNetflixTempCode, extractTempCodeLink,
  isIqiyiEmail, isIqiyiOTP,
  extractOriginalRecipient,
} = require('./gmail.service');
const { openPop3Session } = require('../lib/pop3Client');
const { getPollSinceMs } = require('../lib/pollCursor');
const prisma = require('../lib/prisma');

// InstAddr (kuku.lu) mailboxes. Override for another POP3 provider.
const POP3_HOST = process.env.POP3_HOST || 'pop3.kuku.lu';
const POP3_PORT = Number(process.env.POP3_PORT || 995);

// Only the newest messages are looked at each poll, so a mailbox full of old
// mail does not trigger hundreds of downloads after a restart.
const MAX_MESSAGES_PER_POLL = 20;

function openSession(email, password) {
  return openPop3Session(POP3_HOST, POP3_PORT, email, password);
}

// Throws if the mailbox login is rejected.
async function verifyPop3Login(email, password) {
  const client = await openSession(email, password);
  await client.quit();
}

function classifyMail({ sender, subject, body }) {
  const isNetflix = (sender || '').toLowerCase().includes('netflix.com');
  const isIqiyi = !isNetflix && isIqiyiEmail(sender);
  if (!isNetflix && !isIqiyi) return null;

  if (isNetflix && isNetflixNewDevice(subject)) {
    const link = extractPasswordResetLink(body);
    return link ? { type: 'password_reset_link', code: link } : null;
  }
  if (isNetflix && isNetflixHousehold(subject, sender)) {
    const link = extractHouseholdLink(body);
    return link ? { type: 'household_link', code: link } : null;
  }
  if (isNetflix && isNetflixTempCode(subject)) {
    const link = extractTempCodeLink(body);
    return link ? { type: 'temp_code_link', code: link } : null;
  }
  if ((isNetflix && isNetflixOTP(subject, body)) || (isIqiyi && isIqiyiOTP(subject, body))) {
    const code = extractOTP(subject + ' ' + body);
    return code ? { type: 'otp', code } : null;
  }
  return null;
}

async function pollPop3Account(account, { persistLastPolledAt = true } = {}) {
  const pollStartedAt = new Date();
  const since = getPollSinceMs(account);
  // POP3 UIDs are stable, so remember every one already handled (in memory).
  if (!account.popSeen) account.popSeen = new Set();

  const newOtps = [];
  const client = await openSession(account.email, account.accessToken);
  try {
    const list = await client.uidl();
    const recent = list.slice(-MAX_MESSAGES_PER_POLL).reverse();

    for (const { num, uid } of recent) {
      if (account.popSeen.has(uid)) continue;

      // Check the date from headers first; only download mail inside the window.
      const headers = await simpleParser(Buffer.from(await client.top(num, 0), 'latin1'));
      const headerDate = headers.date || pollStartedAt;
      if (headerDate.getTime() < since) {
        account.popSeen.add(uid);
        continue;
      }

      const messageId = `pop3:${uid}`;
      const exists = await prisma.otp.findUnique({
        where: { messageId_gmailAccountId: { messageId, gmailAccountId: account.id } },
        select: { id: true },
      });
      account.popSeen.add(uid);
      if (exists) continue;

      const raw = await client.retr(num);
      const mail = await simpleParser(Buffer.from(raw, 'latin1'));

      const sender = mail.from?.value?.[0]?.address || '';
      const subject = mail.subject || '';
      const body = mail.html || mail.textAsHtml || mail.text || '';
      const found = classifyMail({ sender, subject, body });
      if (!found) continue;

      const toFromHeader = mail.to?.value?.[0]?.address?.toLowerCase() ?? null;
      const toEmail = (toFromHeader && toFromHeader !== account.email.toLowerCase())
        ? toFromHeader
        : extractOriginalRecipient(body);

      newOtps.push({
        ...found,
        sender,
        toEmail,
        subject,
        messageId,
        gmailAccountId: account.id,
        receivedAt: mail.date || headerDate,
      });
      console.log(`[pop3-poll] ${found.type} (to: ${toEmail ?? 'unknown'}) in ${account.email}`);
    }
  } finally {
    await client.quit();
  }

  // Forget OTP messages so a failed DB save is retried next poll; the DB
  // unique key stops duplicates when the save did succeed.
  for (const otp of newOtps) account.popSeen.delete(otp.messageId.slice('pop3:'.length));

  account.lastPolledAt = pollStartedAt;
  if (persistLastPolledAt) {
    await prisma.gmailAccount.update({
      where: { id: account.id },
      data: { lastPolledAt: account.lastPolledAt },
    });
  }
  return newOtps;
}

module.exports = { verifyPop3Login, pollPop3Account };
