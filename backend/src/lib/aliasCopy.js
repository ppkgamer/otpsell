const prisma = require('./prisma');

// An "alias" account is a single address (ab.c@gmail.com, abc@outlookfr.com)
// whose mail lands in one of the owner's real mailboxes. It is never polled;
// instead every OTP sent to that address is copied onto it, so assigning the
// alias to a sub-user shows them only that address's OTPs.
//
// Only aliases owned by the same user as the receiving mailbox get a copy,
// so mail can never cross into another customer's account.
async function buildAliasCopies(ownerUserId, otps) {
  const toEmails = [...new Set(otps.map((o) => o.toEmail?.toLowerCase()).filter(Boolean))];
  if (!ownerUserId || toEmails.length === 0) return [];

  const aliases = await prisma.gmailAccount.findMany({
    where: { userId: ownerUserId, provider: 'alias', isActive: true, email: { in: toEmails } },
    select: { id: true, email: true },
  });
  if (aliases.length === 0) return [];

  const aliasIdByEmail = new Map(aliases.map((a) => [a.email, a.id]));
  const copies = [];
  for (const otp of otps) {
    const aliasId = aliasIdByEmail.get(otp.toEmail?.toLowerCase());
    if (!aliasId || aliasId === otp.gmailAccountId) continue;
    copies.push({
      type: otp.type,
      code: otp.code,
      sender: otp.sender,
      toEmail: otp.toEmail,
      subject: otp.subject,
      messageId: otp.messageId,
      receivedAt: otp.receivedAt,
      gmailAccountId: aliasId,
    });
  }
  return copies;
}

module.exports = { buildAliasCopies };
