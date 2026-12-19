#!/usr/bin/env node
/**
 * PLUTO Local Desktop Agent (Option 1)
 * Runs locally on your laptop (127.0.0.1:8765) to bridge PLUTO Web Command Center
 * with your real browser, desktop apps, and laptop screen capture.
 *
 * Zero required npm dependencies (Node.js 18+ built-ins only).
 * Optional Playwright support: `npm install playwright` inside desktop-agent/
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.PLUTO_AGENT_PORT || 8765);
const HOST = '127.0.0.1';
const AGENT_VERSION = '1.0.0';
const CONFIG_DIR = path.join(os.homedir(), '.pluto-agent');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

function ensureToken() {
  if (process.env.PLUTO_AGENT_TOKEN && process.env.PLUTO_AGENT_TOKEN.trim().length >= 16) {
    return process.env.PLUTO_AGENT_TOKEN.trim();
  }
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (typeof parsed.token === 'string' && parsed.token.length >= 16) {
        return parsed.token;
      }
    }
  } catch {
    // regenerate below if corrupt
  }
  const freshToken = crypto.randomBytes(24).toString('hex');
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      CONFIG_FILE,
      JSON.stringify({ token: freshToken, createdAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 }
    );
  } catch (err) {
    console.warn('Warning: could not persist token to ~/.pluto-agent/config.json:', err?.message || err);
  }
  return freshToken;
}

const PAIRING_TOKEN = ensureToken();

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const u = new URL(origin);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') {
      return u.protocol === 'http:' || u.protocol === 'https:';
    }
    if (
      u.protocol === 'https:' &&
      (u.hostname.endsWith('.run.app') ||
        u.hostname.endsWith('.web.app') ||
        u.hostname.endsWith('.firebaseapp.com') ||
        u.hostname.endsWith('.googleusercontent.com') ||
        u.hostname.endsWith('.usercontent.goog') ||
        u.hostname === 'aistudio.google.com')
    ) {
      return true;
    }
    const customAllowed = process.env.PLUTO_ALLOWED_ORIGIN?.trim();
    if (customAllowed && origin === customAllowed) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    if (isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      console.warn(`[PLUTO Agent] Blocked CORS request from untrusted origin: ${origin}`);
    }
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '600');
}

function verifyBearer(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return false;
  const presented = auth.slice(7).trim();
  if (!presented) return false;
  const expectedHash = crypto.createHash('sha256').update(PAIRING_TOKEN).digest();
  const actualHash = crypto.createHash('sha256').update(presented).digest();
  return crypto.timingSafeEqual(expectedHash, actualHash);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readJsonBody(req, maxBytes = 128 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function runExecFile(cmd, args, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { shell: false, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message));
        return;
      }
      resolve({ stdout: stdout?.trim() || '', stderr: stderr?.trim() || '' });
    });
  });
}

function validateSafeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

async function openUrlInRealBrowser(safeUrl, preferredBrowser = '') {
  const platform = process.platform;
  const b = preferredBrowser.toLowerCase();

  if (platform === 'darwin') {
    if (b.includes('chrome')) {
      await runExecFile('open', ['-a', 'Google Chrome', safeUrl]);
    } else if (b.includes('safari')) {
      await runExecFile('open', ['-a', 'Safari', safeUrl]);
    } else if (b.includes('firefox')) {
      await runExecFile('open', ['-a', 'Firefox', safeUrl]);
    } else if (b.includes('edge')) {
      await runExecFile('open', ['-a', 'Microsoft Edge', safeUrl]);
    } else {
      await runExecFile('open', [safeUrl]);
    }
    return `Opened ${safeUrl} in macOS browser`;
  }

  if (platform === 'win32') {
    if (b.includes('chrome')) {
      await runExecFile('cmd.exe', ['/c', 'start', '', 'chrome', safeUrl]);
    } else if (b.includes('edge')) {
      await runExecFile('cmd.exe', ['/c', 'start', '', 'msedge', safeUrl]);
    } else if (b.includes('firefox')) {
      await runExecFile('cmd.exe', ['/c', 'start', '', 'firefox', safeUrl]);
    } else {
      await runExecFile('rundll32.exe', ['url.dll,FileProtocolHandler', safeUrl]);
    }
    return `Opened ${safeUrl} in Windows browser`;
  }

  await runExecFile('xdg-open', [safeUrl]);
  return `Opened ${safeUrl} in Linux default browser`;
}

const APP_MAP = {
  chrome: {
    darwin: ['open', ['-a', 'Google Chrome']],
    win32: ['cmd.exe', ['/c', 'start', '', 'chrome']],
    linux: ['google-chrome', []],
  },
  edge: {
    darwin: ['open', ['-a', 'Microsoft Edge']],
    win32: ['cmd.exe', ['/c', 'start', '', 'msedge']],
    linux: ['microsoft-edge', []],
  },
  firefox: {
    darwin: ['open', ['-a', 'Firefox']],
    win32: ['cmd.exe', ['/c', 'start', '', 'firefox']],
    linux: ['firefox', []],
  },
  safari: {
    darwin: ['open', ['-a', 'Safari']],
  },
  vscode: {
    darwin: ['open', ['-a', 'Visual Studio Code']],
    win32: ['cmd.exe', ['/c', 'start', '', 'code']],
    linux: ['code', []],
  },
  notes: {
    darwin: ['open', ['-a', 'Notes']],
    win32: ['notepad.exe', []],
    linux: ['gedit', []],
  },
  calculator: {
    darwin: ['open', ['-a', 'Calculator']],
    win32: ['calc.exe', []],
    linux: ['gnome-calculator', []],
  },
  files: {
    darwin: ['open', ['-a', 'Finder']],
    win32: ['explorer.exe', []],
    linux: ['xdg-open', [os.homedir()]],
  },
  spotify: {
    darwin: ['open', ['-a', 'Spotify']],
    win32: ['cmd.exe', ['/c', 'start', '', 'spotify:']],
    linux: ['spotify', []],
  },
  terminal: {
    darwin: ['open', ['-a', 'Terminal']],
    win32: ['cmd.exe', ['/c', 'start', '', 'wt.exe']],
    linux: ['x-terminal-emulator', []],
  },
};

function resolveAllowlistedAppKey(appName, command) {
  const combined = `${appName || ''} ${command || ''}`.toLowerCase();
  if (/\b(chrome|google\s*chrome)\b/.test(combined)) return 'chrome';
  if (/\b(edge|microsoft\s*edge)\b/.test(combined)) return 'edge';
  if (/\bfirefox\b/.test(combined)) return 'firefox';
  if (/\bsafari\b/.test(combined)) return 'safari';
  if (/\b(vs\s*code|visual\s*studio\s*code|vscode)\b/.test(combined)) return 'vscode';
  if (/\b(notepad|notes)\b/.test(combined)) return 'notes';
  if (/\b(calc|calculator)\b/.test(combined)) return 'calculator';
  if (/\b(finder|explorer|file\s*manager|files)\b/.test(combined)) return 'files';
  if (/\bspotify\b/.test(combined)) return 'spotify';
  if (/\b(terminal|console|powershell|command\s*prompt)\b/.test(combined)) return 'terminal';
  return null;
}

async function launchAllowlistedApp(appKey) {
  const spec = APP_MAP[appKey]?.[process.platform];
  if (!spec) {
    throw new Error(`Application "${appKey}" is not configured for ${process.platform}.`);
  }
  const [bin, args] = spec;
  await runExecFile(bin, args);
  return `Launched ${appKey} on ${process.platform}`;
}

async function captureDesktopScreenBase64() {
  const tmpFile = path.join(os.tmpdir(), `pluto-snap-${Date.now()}.jpg`);
  const tmpPng = path.join(os.tmpdir(), `pluto-snap-${Date.now()}.png`);
  try {
    if (process.platform === 'darwin') {
      await runExecFile('screencapture', ['-x', '-t', 'jpg', tmpFile], 8000);
      const buf = fs.readFileSync(tmpFile);
      return { base64: buf.toString('base64'), mimeType: 'image/jpeg' };
    }
    if (process.platform === 'win32') {
      const psScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save('${tmpPng.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
`;
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], 9000);
      const buf = fs.readFileSync(tmpPng);
      return { base64: buf.toString('base64'), mimeType: 'image/png' };
    }
    // Linux: try grim (Wayland), scrot, or ImageMagick import
    try {
      await runExecFile('grim', ['-t', 'jpeg', tmpFile], 8000);
      return { base64: fs.readFileSync(tmpFile).toString('base64'), mimeType: 'image/jpeg' };
    } catch {
      try {
        await runExecFile('scrot', ['-q', '82', tmpFile], 8000);
        return { base64: fs.readFileSync(tmpFile).toString('base64'), mimeType: 'image/jpeg' };
      } catch {
        await runExecFile('import', ['-window', 'root', tmpFile], 8000);
        return { base64: fs.readFileSync(tmpFile).toString('base64'), mimeType: 'image/jpeg' };
      }
    }
  } finally {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
    try { if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng); } catch {}
  }
}

let playwrightModulePromise = null;
async function checkPlaywrightAvailable() {
  if (!playwrightModulePromise) {
    playwrightModulePromise = import('playwright').catch(() => null);
  }
  const mod = await playwrightModulePromise;
  return Boolean(mod?.chromium);
}

let activeBrowser = null;
async function runPlaywrightOpen(safeUrl) {
  const mod = await import('playwright');
  if (!activeBrowser || !activeBrowser.isConnected()) {
    activeBrowser = await mod.chromium.launch({ headless: false });
  }
  const ctx = activeBrowser.contexts()[0] || (await activeBrowser.newContext());
  const page = await ctx.newPage();
  await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
  const title = await page.title().catch(() => safeUrl);
  return `Opened ${safeUrl} in controlled Chromium (${title})`;
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (req.method === 'GET' && reqUrl.pathname === '/health') {
    const pw = await checkPlaywrightAvailable();
    sendJson(res, 200, {
      ok: true,
      service: 'pluto-desktop-agent',
      version: AGENT_VERSION,
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      playwrightReady: pw,
    });
    return;
  }

  // All operational routes require strict bearer pairing token
  if (!verifyBearer(req)) {
    sendJson(res, 401, { error: 'Unauthorized: valid PLUTO pairing token required.' });
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/capabilities') {
    const pw = await checkPlaywrightAvailable();
    sendJson(res, 200, {
      ok: true,
      platform: process.platform,
      hostname: os.hostname(),
      playwrightReady: pw,
      capabilities: [
        'open_url',
        'open_app',
        'capture_screen',
        'system_info',
        ...(pw ? ['playwright_browser'] : []),
      ],
      allowlistedApps: Object.keys(APP_MAP),
    });
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/screenshot') {
    try {
      const snap = await captureDesktopScreenBase64();
      sendJson(res, 200, { ok: true, ...snap });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: `Screen capture failed: ${err?.message || 'Check OS screen recording permission.'}`,
      });
    }
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/execute') {
    try {
      const body = await readJsonBody(req);
      const appName = String(body.appName || '').trim();
      const command = String(body.command || '').trim();
      const launchUrl = validateSafeHttpUrl(body.launchUrl);
      const actionKind = String(body.actionKind || '').trim();

      if (actionKind === 'capture_screen' || /\b(screenshot|capture\s+screen|see\s+my\s+screen)\b/i.test(command)) {
        const snap = await captureDesktopScreenBase64();
        sendJson(res, 200, {
          ok: true,
          mode: 'native_screen_capture',
          detail: 'Captured live laptop screen',
          screenshotBase64: snap.base64,
          screenshotMimeType: snap.mimeType,
        });
        return;
      }

      if (actionKind === 'system_info') {
        sendJson(res, 200, {
          ok: true,
          mode: 'system_info',
          detail: `${os.hostname()} (${process.platform}/${os.arch()}) · Up ${Math.round(os.uptime() / 60)}m`,
          info: {
            hostname: os.hostname(),
            platform: process.platform,
            arch: process.arch,
            uptimeSec: Math.round(os.uptime()),
            freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
            totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
          },
        });
        return;
      }

      if (launchUrl) {
        let detail = '';
        if (actionKind === 'playwright_browser' && (await checkPlaywrightAvailable())) {
          detail = await runPlaywrightOpen(launchUrl);
        } else {
          detail = await openUrlInRealBrowser(launchUrl, appName);
        }
        sendJson(res, 200, {
          ok: true,
          mode: 'browser_open',
          detail,
          launchUrl,
        });
        return;
      }

      const appKey = resolveAllowlistedAppKey(appName, command);
      if (appKey) {
        const detail = await launchAllowlistedApp(appKey);
        sendJson(res, 200, {
          ok: true,
          mode: 'allowlisted_app_launch',
          detail,
          appKey,
        });
        return;
      }

      sendJson(res, 400, {
        ok: false,
        error:
          'Command was not an allowlisted laptop app or https:// URL. Add a supported app or open a browser/search URL.',
      });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err?.message || 'Execution failed on desktop agent.',
      });
    }
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log('\n====================================================');
  console.log('  PLUTO Local Desktop Agent is ONLINE');
  console.log(`  Endpoint      : http://${HOST}:${PORT}`);
  console.log(`  Platform      : ${process.platform} (${os.hostname()})`);
  console.log(`  Pairing Token : ${PAIRING_TOKEN}`);
  console.log('====================================================');
  console.log('Paste the Pairing Token above into PLUTO -> Computer Control -> Pair Laptop.\n');
});
