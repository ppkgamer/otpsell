const { confirmHouseholdLink, validateHouseholdLink, isNetflixSender } = require('../services/householdConfirm.service');

let queue = Promise.resolve();
const queued = new Set();

function queueHouseholdConfirm(otp) {
  if (process.env.AUTO_CONFIRM_HOUSEHOLD === 'false' || otp.type !== 'household_link') return;
  if (!isNetflixSender(otp.sender)) {
    console.warn('[household-auto] Skipped message with untrusted sender');
    return;
  }
  try { validateHouseholdLink(otp.code); }
  catch { console.warn('[household-auto] Skipped invalid link'); return; }
  if (Date.now() - new Date(otp.receivedAt).getTime() > 14 * 60 * 1000) {
    console.warn('[household-auto] Skipped expired link');
    return;
  }
  const key = `${otp.gmailAccountId}:${otp.messageId}`;
  if (queued.has(key)) return;
  queued.add(key);
  queue = queue.then(async () => {
    try {
      await confirmHouseholdLink(otp.code);
      console.log(`[household-auto] Confirmed for mailbox ${otp.gmailAccountId}`);
    } catch (error) {
      console.error(`[household-auto] Failed for mailbox ${otp.gmailAccountId}: ${error.message}`);
    } finally {
      queued.delete(key);
    }
  });
}

module.exports = { queueHouseholdConfirm };
