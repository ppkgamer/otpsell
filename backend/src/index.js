// Fix SSL cert verification on Windows dev environment only
if (process.env.NODE_ENV !== 'production') {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

require('dotenv').config();
const http = require('http');
const express = require('express');
const cors = require('cors');

const authRoutes = require('./routes/auth');
const gmailRoutes = require('./routes/gmail');
const hotmailRoutes = require('./routes/hotmail');
const pop3Routes = require('./routes/pop3');
const otpRoutes = require('./routes/otp');
const adminRoutes = require('./routes/admin');
const { startPollingJob } = require('./jobs/pollEmails');
const { startCreditDeductionJob } = require('./jobs/creditDeduction');
const { initWsServer } = require('./lib/wsHub');
const prisma = require('./lib/prisma');

process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});

const app = express();

app.use(cors({ origin: process.env.FRONTEND_URL || 'http://localhost:5173' }));
app.use(express.json());

app.use('/api/auth', authRoutes);
app.use('/api/gmail', gmailRoutes);
app.use('/api/hotmail', hotmailRoutes);
app.use('/api/pop3', pop3Routes);
app.use('/api/otp', otpRoutes);
app.use('/api/admin', adminRoutes);

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

const server = http.createServer(app);
initWsServer(server, prisma);

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log('[ws] OTP push server listening on /ws/otp');
  startPollingJob();
  startCreditDeductionJob();
});
