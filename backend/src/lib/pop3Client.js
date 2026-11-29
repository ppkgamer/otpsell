const tls = require('tls');

const TIMEOUT_MS = 20 * 1000;

// Minimal POP3-over-TLS client: just the commands needed to read mail
// (USER, PASS, UIDL, TOP, RETR, QUIT). Data is kept as 'latin1' strings so
// the raw bytes survive untouched and can be handed to the MIME parser.
class Pop3Client {
  constructor(host, port) {
    this.host = host;
    this.port = port;
    this.buffer = '';
    this.pending = [];
    this.socket = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.pending.push({ multi: false, resolve, reject });
      this.socket = tls.connect({ host: this.host, port: this.port, servername: this.host });
      this.socket.setEncoding('latin1');
      this.socket.setTimeout(TIMEOUT_MS);
      this.socket.on('data', (chunk) => { this.buffer += chunk; this.drain(); });
      this.socket.on('timeout', () => this.fail(new Error('POP3 timeout')));
      this.socket.on('error', (err) => this.fail(err));
      this.socket.on('close', () => this.fail(new Error('POP3 connection closed')));
    });
  }

  fail(err) {
    const pending = this.pending;
    this.pending = [];
    for (const p of pending) p.reject(err);
    if (this.socket && !this.socket.destroyed) this.socket.destroy();
  }

  drain() {
    while (this.pending.length > 0) {
      const head = this.pending[0];
      const statusEnd = this.buffer.indexOf('\r\n');
      if (statusEnd === -1) return;
      const status = this.buffer.slice(0, statusEnd);

      if (!status.startsWith('+OK')) {
        this.buffer = this.buffer.slice(statusEnd + 2);
        this.pending.shift();
        head.reject(new Error(status.replace(/^-ERR\s*/, '') || 'POP3 error'));
        continue;
      }

      if (!head.multi) {
        this.buffer = this.buffer.slice(statusEnd + 2);
        this.pending.shift();
        head.resolve(status);
        continue;
      }

      // Multi-line reply ends with CRLF.CRLF; an empty one is "+OK\r\n.\r\n".
      const endMarker = this.buffer.indexOf('\r\n.\r\n', statusEnd);
      if (endMarker === -1) return;
      const body = endMarker === statusEnd ? '' : this.buffer.slice(statusEnd + 2, endMarker + 2);
      this.buffer = this.buffer.slice(endMarker + 5);
      this.pending.shift();
      head.resolve(body.replace(/^\.\./gm, '.'));
    }
  }

  send(command, multi = false) {
    return new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) return reject(new Error('POP3 not connected'));
      this.pending.push({ multi, resolve, reject });
      this.socket.write(`${command}\r\n`);
    });
  }

  async login(user, pass) {
    await this.send(`USER ${user}`);
    await this.send(`PASS ${pass}`);
  }

  // Returns [{ num, uid }] in mailbox order (oldest first).
  async uidl() {
    const body = await this.send('UIDL', true);
    return body.split('\r\n').filter(Boolean).map((line) => {
      const [num, uid] = line.trim().split(/\s+/);
      return { num: Number(num), uid };
    });
  }

  top(num, lines = 0) {
    return this.send(`TOP ${num} ${lines}`, true);
  }

  retr(num) {
    return this.send(`RETR ${num}`, true);
  }

  async quit() {
    try { await this.send('QUIT'); } catch { /* closing anyway */ }
    if (this.socket && !this.socket.destroyed) this.socket.end();
  }
}

async function openPop3Session(host, port, user, pass) {
  const client = new Pop3Client(host, port);
  await client.connect();
  try {
    await client.login(user, pass);
  } catch (err) {
    await client.quit();
    throw err;
  }
  return client;
}

module.exports = { openPop3Session };
