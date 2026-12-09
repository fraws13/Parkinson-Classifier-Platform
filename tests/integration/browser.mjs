import { spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from 'node:tls';

const browser = process.env.TEST_CHROMIUM;
const port = process.env.TEST_HTTPS_PORT;
const cert = process.env.TEST_TLS_CERT;
const password = process.env.TEST_ADMIN_PASSWORD;
const report = { id: 'B-01', group: 'functional', status: 'BLOCKED', evidence: {} };
let deadline;

function remaining() {
  const duration = Math.min(5000, Math.ceil(deadline - performance.now()));
  if (duration <= 0) throw new Error('Chromium work deadline exceeded');
  return duration;
}

async function waitFor(getValue, until = Math.min(deadline, performance.now() + 12000)) {
  do {
    const value = await getValue();
    if (value) return value;
    await delay(150);
  } while (performance.now() < until);
  return null;
}

function send(socket, method, params = {}) {
  const id = ++send.sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.removeEventListener('message', onMessage);
      reject(new Error('Browser command timed out'));
    }, remaining());
    function onMessage(event) {
      const { id: reply, result, error } = JSON.parse(event.data);
      if (id !== reply) return;
      clearTimeout(timer);
      socket.removeEventListener('message', onMessage);
      if (error) reject(new Error('Browser command failed'));
      else resolve(result);
    }
    socket.addEventListener('message', onMessage);
    socket.send(JSON.stringify({ id, method, params }));
  });
}
send.sequence = 0;

function tlsPeer(ca) {
  return new Promise((resolve, reject) => {
    const tls = connect({ host: '127.0.0.1', port: Number(port), ca, rejectUnauthorized: true });
    tls.setTimeout(remaining(), () => tls.destroy(new Error('Test TLS connection timed out')));
    tls.once('error', reject);
    tls.once('secureConnect', () => {
      tls.destroy();
      resolve();
    });
  });
}

function open(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DevTools connection timed out')), remaining());
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('DevTools connection failed'));
    }, { once: true });
  });
}

async function useBrowser() {
  if (!browser || !password || !/^\d{4,5}$/.test(port)) {
    report.evidence.reason = 'Browser or synthetic configuration unavailable';
    return;
  }
  const profile = process.env.TEST_BROWSER_PROFILE;
  const pem = await readFile(cert);
  await tlsPeer(pem);
  const ca = new X509Certificate(pem);
  const pin = createHash('sha256').update(ca.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const origin = `https://127.0.0.1:${port}`;
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv).filter(key => key.startsWith('TEST_'))) delete childEnv[key];
  let child;
  let socket;
  try {
    child = spawn(browser, [
      '--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, `--ignore-certificate-errors-spki-list=${pin}`, '--no-first-run',
      '--disable-sync', '--disable-background-networking', '--disable-breakpad', '--disable-crash-reporter',
      '--no-proxy-server', 'about:blank',
    ], { env: childEnv, stdio: 'ignore', windowsHide: true });
    let launchError;
    child.on('error', error => { launchError = error; });
    const debugPort = await waitFor(async () => {
      if (launchError || child.exitCode !== null) throw new Error('Chromium failed to start');
      try {
        return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/, 1)[0];
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    });
    if (!debugPort || !/^\d{4,5}$/.test(debugPort)) throw new Error('Local Chromium endpoint unavailable');
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
      signal: AbortSignal.timeout(remaining()), redirect: 'error',
    })).json();
    const target = targets.find(item => item.type === 'page' && item.url === 'about:blank');
    const address = new URL(target?.webSocketDebuggerUrl);
    if (address.protocol !== 'ws:' || address.hostname !== '127.0.0.1' || address.port !== debugPort) {
      throw new Error('Chromium endpoint is outside loopback');
    }
    socket = new WebSocket(address);
    await open(socket);
    report.evidence.http = {};
    const observed = new Set(['/api/auth/login', '/api/admin/dashboard', '/api/admin/retraining', '/api/auth/logout']);
    socket.addEventListener('message', event => {
      const { method, params } = JSON.parse(event.data);
      if (method !== 'Network.responseReceived') return;
      const { status, url } = params.response;
      const { origin: responseOrigin, pathname } = new URL(url);
      if (responseOrigin === origin && observed.has(pathname)) report.evidence.http[pathname] = status;
    });
    await send(socket, 'Network.enable');
    const evaluate = async expression => {
      const response = await send(socket, 'Runtime.evaluate', { expression, returnByValue: true });
      return response.result?.value;
    };
    await send(socket, 'Page.navigate', { url: origin });
    report.evidence.login_form = Boolean(await waitFor(() => evaluate(
      `location.origin === ${JSON.stringify(origin)} && !!document.querySelector('form input[name=username]') && !!document.querySelector('form input[name=password]')`,
    )));
    if (!report.evidence.login_form) { report.status = 'FAIL'; return; }
    await evaluate(`(() => {
      document.querySelector('input[name=username]').value = 'integration-admin';
      document.querySelector('input[name=password]').value = ${JSON.stringify(password)};
      document.querySelector('form button[type=submit], form button.primary').click();
    })()`);
    report.evidence.dashboard = Boolean(await waitFor(async () =>
      ['/api/auth/login', '/api/admin/dashboard', '/api/admin/retraining'].every(
        path => report.evidence.http[path] === 200,
      ) && await evaluate("!!document.querySelector('main .governance-panel')"),
    ));
    if (!report.evidence.dashboard) { report.status = 'FAIL'; return; }
    await evaluate(`document.querySelector('button[aria-label="Esci dal workspace"]').click()`);
    report.evidence.logout_returns_to_login = Boolean(await waitFor(async () =>
      report.evidence.http['/api/auth/logout'] === 204 &&
      await evaluate("!!document.querySelector('form input[name=password]') && !document.querySelector('.governance-panel')"),
    ));
    report.status = report.evidence.logout_returns_to_login ? 'PASS' : 'FAIL';
  } finally {
    socket?.close();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      if (!await waitFor(() => child.exitCode !== null || child.signalCode !== null, performance.now() + 2500)) {
        child.kill('SIGKILL');
        if (!await waitFor(() => child.exitCode !== null || child.signalCode !== null, performance.now() + 2500)) {
          throw new Error('Chromium process did not stop');
        }
      }
    }
  }
}

try {
  // The runner releases this gate only after assigning the worker to its session.
  const gate = createInterface({ input: process.stdin });
  let started = false;
  for await (const line of gate) {
    started = line === 'start';
    break;
  }
  if (!started || !process.env.TEST_BROWSER_PROFILE) throw new Error('Browser session was not authorized by runner');
  deadline = performance.now() + 52_000;
  await useBrowser();
} catch (error) {
  report.status = 'BLOCKED';
  report.evidence.exception_type = ['Error', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError'].includes(error.name)
    ? error.name : 'OtherError';
}
console.log(JSON.stringify(report));
process.exitCode = Number(report.status !== 'PASS');
