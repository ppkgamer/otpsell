const cron = require('node-cron');
const { pollGmailAccount, recoverToEmailForAccount } = require('../services/gmail.service');
const { pollHotmailAccount } = require('../services/hotmail.service');
const { pollPop3Account } = require('../services/pop3.service');
const prisma = require('../lib/prisma');
const { notifyNewOtps } = require('../lib/wsHub');
const { buildAliasCopies } = require('../lib/aliasCopy');
const { queueHouseholdConfirm } = require('./confirmHouseholds');

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const LAST_POLLED_CHECKPOINT_MS = 15 * 60 * 1000;
// Kept below the Prisma connection_limit so API requests still get a connection.
const POLL_CONCURRENCY = 8;
let accountsCache = null;
let cacheExpiry = 0;
let pollInProgress = false;

async function getAccounts() {
  if (accountsCache && Date.now() < cacheExpiry) {
    return accountsCache;
  }

  const accounts = await prisma.gmailAccount.findMany({
    // Alias accounts have no mailbox to poll; they only receive copies.
    where: { isActive: true, provider: { not: 'alias' }, user: { isActive: true } },
    select: {
      id: true,
      userId: true,
      email: true,
      provider: true,
      accessToken: true,
      refreshToken: true,
      lastPolledAt: true,
      isActive: true,
    },
  });
  const previousAccounts = new Map((accountsCache || []).map((account) => [account.id, account]));
  accountsCache = accounts.map((account) => {
    const previous = previousAccounts.get(account.id);
    return {
      ...account,
      // Preserve the fresher in-memory cursor across cache refreshes. The DB
      // cursor is deliberately checkpointed less often to reduce writes.
      lastPolledAt: previous?.lastPolledAt ?? account.lastPolledAt,
      lastCheckpointAt: previous?.lastCheckpointAt ?? account.lastPolledAt,
      seenMessages: previous?.seenMessages,
      popSeen: previous?.popSeen,
    };
  });
  cacheExpiry = Date.now() + CACHE_TTL_MS;
  return accountsCache;
}

function invalidateAccountsCache() {
  cacheExpiry = 0;
}

async function pollAccount(account) {
  try {
    const pollFn = account.provider === 'hotmail' ? pollHotmailAccount
      : account.provider === 'pop3' ? pollPop3Account
      : pollGmailAccount;
    const otps = await pollFn(account, { persistLastPolledAt: false });
    const checkpointDue = !account.lastCheckpointAt
      || account.lastPolledAt.getTime() - account.lastCheckpointAt.getTime() >= LAST_POLLED_CHECKPOINT_MS;

    if (otps.length > 0) {
      const rows = [...otps, ...await buildAliasCopies(account.userId, otps)];
      await prisma.otp.createMany({ data: rows, skipDuplicates: true });
      console.log(`[poll] ${account.email}: ${otps.length} item(s) found`);
      notifyNewOtps(prisma, rows).catch((err) => console.error('[ws] notify error:', err.message));
      otps.filter((otp) => otp.type === 'household_link').forEach(queueHouseholdConfirm);
    }

    if (otps.length > 0 || checkpointDue) {
      await prisma.gmailAccount.update({
        where: { id: account.id },
        data: { lastPolledAt: account.lastPolledAt },
      });
      account.lastCheckpointAt = account.lastPolledAt;
    }
  } catch (err) {
    console.error(`[poll] Error on ${account.email}:`, err.message);
  }
}

async function runPoll() {
  if (pollInProgress) {
    console.warn('[poll] Previous run is still active; skipping overlapping run');
    return;
  }

  pollInProgress = true;
  let accounts;
  try {
    accounts = await getAccounts();
  } catch (err) {
    console.error('[poll] Error fetching accounts:', err.message);
    pollInProgress = false;
    return;
  }

  try {
    let nextIndex = 0;
    const workerCount = Math.min(POLL_CONCURRENCY, accounts.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (nextIndex < accounts.length) {
        await pollAccount(accounts[nextIndex++]);
      }
    }));
  } finally {
    pollInProgress = false;
  }
}

async function runToEmailRecovery() {
  try {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const pending = await prisma.otp.findMany({
      where: {
        toEmail: null,
        receivedAt: { gt: twoHoursAgo },
        gmailAccount: { provider: 'gmail' },
      },
      select: { gmailAccountId: true },
      distinct: ['gmailAccountId'],
    });

    if (pending.length === 0) return;

    const accounts = await prisma.gmailAccount.findMany({
      where: { id: { in: pending.map(p => p.gmailAccountId) } },
      select: { id: true, userId: true, email: true, accessToken: true, refreshToken: true },
    });

    let total = 0;
    for (const account of accounts) {
      try {
        const recovered = await recoverToEmailForAccount(account);
        total += recovered.length;
        const copies = await buildAliasCopies(account.userId, recovered);
        if (copies.length > 0) {
          await prisma.otp.createMany({ data: copies, skipDuplicates: true });
          notifyNewOtps(prisma, copies).catch((err) => console.error('[ws] notify error:', err.message));
        }
      } catch (err) {
        console.error(`[toEmail-recovery] Error on ${account.email}:`, err.message);
      }
    }
    if (total > 0) {
      console.log(`[toEmail-recovery] Recovered ${total} toEmail value(s)`);
    }
  } catch (err) {
    console.error('[toEmail-recovery] Error:', err.message);
  }
}

async function runCleanup() {
  try {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const result = await prisma.otp.deleteMany({
      where: { receivedAt: { lt: oneHourAgo } },
    });
    if (result.count > 0) {
      console.log(`[cleanup] Deleted ${result.count} OTP(s) older than 1 hour`);
    }
  } catch (err) {
    console.error('[cleanup] Error:', err.message);
  }
}

function startPollingJob() {
  cron.schedule('*/10 * * * * *', runPoll);
  cron.schedule('*/10 * * * *', runCleanup); // cleanup every 10 minutes
  cron.schedule('*/5 * * * *', runToEmailRecovery); // toEmail recovery every 5 minutes
  runCleanup(); // cleanup on startup
  console.log('[poll] Job started — every 10 seconds');
  console.log('[cleanup] Job started — every 10 minutes');
  console.log('[toEmail-recovery] Job started — every 5 minutes');
}

module.exports = { startPollingJob, invalidateAccountsCache };
