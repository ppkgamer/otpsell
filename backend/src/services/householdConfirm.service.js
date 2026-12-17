const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const BUTTON = '[data-uia="set-primary-location-action"]';
const SUCCESS = /คุณอัปเดตครัวเรือน Netflix แล้ว|you (?:have )?updated your netflix household|netflix household (?:has been |was )?updated/i;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function validateHouseholdLink(link) {
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.hostname !== 'www.netflix.com'
    || !['/account/update-primary-location', '/account/household/confirm'].includes(url.pathname)
    || !['t', 'nftoken'].some((key) => url.searchParams.has(key))) {
    throw new Error('Invalid Netflix Household link');
  }
  return url;
}

function isNetflixSender(sender) {
  const value = (sender || '').trim();
  const address = (value.match(/<([^<>]+)>\s*$/)?.[1] || value).toLowerCase();
  return /^[^@\s]+@(?:[a-z0-9-]+\.)*netflix\.com$/.test(address);
}

function chromeExecutable() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (process.platform === 'win32') return 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  return 'chromium';
}

async function waitFor(fn, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const result = await fn();
      if (result) return result;
    } catch { /* Page or browser may still be loading. */ }
    await sleep(200);
  }
  throw new Error('Netflix Household page timed out');
}

async function confirmHouseholdLink(link) {
  validateHouseholdLink(link);
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'netflix-household-'));
  const chrome = spawn(chromeExecutable(), [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  let socket;
  try {
    const port = await waitFor(async () => {
      const file = await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
      return Number(file.split('\n')[0]);
    }, 15000);
    const targetResponse = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    if (!targetResponse.ok) throw new Error('Could not open Chromium tab');
    const target = await targetResponse.json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await Promise.race([
      new Promise((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      }),
      sleep(10000).then(() => { throw new Error('Chromium connection timed out'); }),
    ]);

    let id = 0;
    const pending = new Map();
    socket.on('message', (data) => {
      const message = JSON.parse(data);
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result);
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const nextId = ++id;
      const timeout = setTimeout(() => {
        pending.delete(nextId);
        reject(new Error(`${method} timed out`));
      }, 10000);
      pending.set(nextId, {
        resolve: (result) => { clearTimeout(timeout); resolve(result); },
        reject: (error) => { clearTimeout(timeout); reject(error); },
      });
      socket.send(JSON.stringify({ id: nextId, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true });
      return result.result.value;
    };

    await call('Page.enable');
    await call('Runtime.enable');
    await call('Page.navigate', { url: link });
    const initialState = await waitFor(async () => {
      const text = await evaluate('document.body?.innerText || ""');
      if (SUCCESS.test(text)) return 'confirmed';
      return await evaluate(`document.querySelector(${JSON.stringify(BUTTON)})?.textContent?.trim()`) ? 'ready' : null;
    }, 25000);
    if (initialState === 'confirmed') return true;
    // Netflix includes the button in server-rendered HTML before React hydrates.
    await sleep(2500);
    const point = await evaluate(`(() => {
      const button = document.querySelector(${JSON.stringify(BUTTON)});
      if (!button || button.disabled) return null;
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    if (!point) throw new Error('Netflix confirmation button unavailable');
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    await waitFor(async () => {
      const text = await evaluate('document.body?.innerText || ""');
      return SUCCESS.test(text);
    }, 20000);
    return true;
  } finally {
    socket?.close();
    chrome.kill();
    if (path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}

module.exports = { confirmHouseholdLink, validateHouseholdLink, isNetflixSender };
