#!/usr/bin/env node
/**
 * PLUTO Local Desktop Agent v2.0.0
 * Runs locally on your laptop (127.0.0.1:8765) to bridge PLUTO Web Command Center
 * with real browser tabs, allowlisted apps, screen capture, AND Skydive-style controls:
 *   1. Approval-gated desktop mouse/keyboard control (gui_click, gui_move, gui_type, gui_hotkey, gui_scroll)
 *   2. Global Escape×2 kill switch & automatic mouse-movement takeover
 *   3. Click-through on-screen highlight/annotation overlay
 *
 * Zero required npm dependencies (Node.js 18+ built-ins only).
 * Optional Playwright support: `npm install playwright` inside desktop-agent/
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.PLUTO_AGENT_PORT || 8765);
const HOST = '127.0.0.1';
const AGENT_VERSION = '2.0.0';
const CONFIG_DIR = path.join(os.homedir(), '.pluto-agent');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

const DOUBLE_ESC_WINDOW_MS = 650;
const TAKEOVER_DISTANCE_PX = 18;
const TAKEOVER_SETTLE_MS = 220;
const TAKEOVER_POLL_MS = 250;
const TAKEOVER_ARM_MS = 12_000;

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

// ---------------------------------------------------------------------------
// Safety state: Global Escape×2 kill switch & mouse-movement takeover
// ---------------------------------------------------------------------------
const safetyState = {
  paused: false,
  reason: null,
  triggerType: null, // 'double_escape' | 'mouse_takeover' | 'manual_kill' | null
  triggeredAt: null,
  escapeWatcherMode: 'terminal', // 'terminal' | 'os_global+terminal'
  mouseWatcherActive: false,
  guiArmedUntil: 0,
};

let lastEscPressAt = 0;
let lastAgentCursor = null; // { x, y, at }
let mousePollTimer = null;
let escapeWatcherProc = null;
let overlayProc = null;
let overlayClearTimer = null;
let activeOverlay = null; // { x, y, width, height, label, color, expiresAt }
const inFlightGuiChildren = new Set();

function clearNativeOverlay() {
  if (overlayClearTimer) {
    clearTimeout(overlayClearTimer);
    overlayClearTimer = null;
  }
  if (overlayProc) {
    try {
      overlayProc.kill('SIGTERM');
    } catch {}
    overlayProc = null;
  }
  activeOverlay = null;
}

function getSafetySnapshot() {
  const now = Date.now();
  if (activeOverlay && now >= activeOverlay.expiresAt) {
    activeOverlay = null;
  }
  return {
    paused: safetyState.paused,
    reason: safetyState.reason,
    triggerType: safetyState.triggerType,
    triggeredAt: safetyState.triggeredAt,
    escapeWatcherMode: safetyState.escapeWatcherMode,
    mouseWatcherActive: Boolean(mousePollTimer) && now < safetyState.guiArmedUntil,
    overlayActive: Boolean(activeOverlay),
    activeOverlay,
  };
}

function activateKillSwitch(reason, triggerType = 'manual_kill') {
  safetyState.paused = true;
  safetyState.reason = reason;
  safetyState.triggerType = triggerType;
  safetyState.triggeredAt = new Date().toISOString();
  safetyState.guiArmedUntil = 0;
  lastAgentCursor = null;

  for (const child of inFlightGuiChildren) {
    try {
      child.kill('SIGTERM');
    } catch {}
  }
  inFlightGuiChildren.clear();
  clearNativeOverlay();
  stopMouseTakeoverWatcher();

  console.warn(`\n[PLUTO Safety] KILL SWITCH ENGAGED (${triggerType}): ${reason}\n`);
}

function resumeFromKillSwitch() {
  safetyState.paused = false;
  safetyState.reason = null;
  safetyState.triggerType = null;
  safetyState.triggeredAt = null;
  lastAgentCursor = null;
  console.log('[PLUTO Safety] Agent resumed and ready.');
}

function recordEscapePress(source = 'terminal') {
  const now = Date.now();
  if (now - lastEscPressAt <= DOUBLE_ESC_WINDOW_MS) {
    lastEscPressAt = 0;
    activateKillSwitch(`Double Escape pressed (${source}) — all automation stopped.`, 'double_escape');
    return true;
  }
  lastEscPressAt = now;
  return false;
}

function startTerminalEscapeWatcher() {
  if (!process.stdin.isTTY) return;
  try {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', (chunk) => {
      // Ctrl+C still exits cleanly
      if (chunk.length === 1 && chunk[0] === 0x03) {
        cleanupBackgroundWatchers();
        process.exit(0);
      }
      // Bare Escape byte
      if (chunk.length === 1 && chunk[0] === 0x1b) {
        recordEscapePress('terminal');
      }
    });
  } catch {
    // Non-fatal if stdin doesn't support raw mode
  }
}

function startGlobalEscapeWatcher() {
  if (process.platform === 'win32') {
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PlutoKey {
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
}
"@
$prev = $false
while ($true) {
  $down = ([PlutoKey]::GetAsyncKeyState(0x1B) -band 0x8000) -ne 0
  if ($down -and -not $prev) {
    [Console]::Out.WriteLine("ESC")
    [Console]::Out.Flush()
  }
  $prev = $down
  Start-Sleep -Milliseconds 60
}
`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      escapeWatcherProc = child;
      safetyState.escapeWatcherMode = 'os_global+terminal';
      child.stdout.on('data', (buf) => {
        if (String(buf).includes('ESC')) recordEscapePress('os_global');
      });
      child.on('exit', () => {
        if (escapeWatcherProc === child) {
          escapeWatcherProc = null;
          safetyState.escapeWatcherMode = 'terminal';
        }
      });
    } catch {
      safetyState.escapeWatcherMode = 'terminal';
    }
    return;
  }

  if (process.platform === 'darwin') {
    // Lightweight JXA AppKit global monitor for Escape (keycode 53); degrades gracefully if Accessibility isn't granted.
    const jxa = `
ObjC.import('AppKit');
ObjC.import('Foundation');
const handler = $.NSEvent.addGlobalMonitorForEventsMatchingMaskHandler(
  $.NSEventMaskKeyDown,
  function(ev) {
    if (ev.keyCode === 53) {
      $.NSFileHandle.fileHandleWithStandardOutput.writeData(
        $('ESC\\n').dataUsingEncoding($.NSUTF8StringEncoding)
      );
    }
  }
);
$.NSRunLoop.currentRunLoop.run;
`;
    try {
      const child = spawn('osascript', ['-l', 'JavaScript', '-e', jxa], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      escapeWatcherProc = child;
      safetyState.escapeWatcherMode = 'os_global+terminal';
      child.stdout.on('data', (buf) => {
        if (String(buf).includes('ESC')) recordEscapePress('os_global');
      });
      child.on('exit', () => {
        if (escapeWatcherProc === child) {
          escapeWatcherProc = null;
          safetyState.escapeWatcherMode = 'terminal';
        }
      });
    } catch {
      safetyState.escapeWatcherMode = 'terminal';
    }
  }
}

async function getCurrentCursorPos() {
  try {
    if (process.platform === 'darwin') {
      const jxa = `
ObjC.import('AppKit');
const p = $.NSEvent.mouseLocation;
const h = $.NSScreen.mainScreen.frame.size.height;
JSON.stringify({ x: Math.round(p.x), y: Math.round(h - p.y) });
`;
      const { stdout } = await runExecFile('osascript', ['-l', 'JavaScript', '-e', jxa], 2000);
      const parsed = JSON.parse(stdout);
      if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) return parsed;
    } else if (process.platform === 'win32') {
      const ps = `
Add-Type -AssemblyName System.Windows.Forms
$p = [System.Windows.Forms.Cursor]::Position
Write-Output "$($p.X),$($p.Y)"
`;
      const encoded = Buffer.from(ps, 'utf16le').toString('base64');
      const { stdout } = await runExecFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        2500
      );
      const [xs, ys] = stdout.trim().split(',');
      const x = Number(xs);
      const y = Number(ys);
      if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
    } else {
      const { stdout } = await runExecFile('xdotool', ['getmouselocation', '--shell'], 2000);
      const xm = stdout.match(/X=(\d+)/);
      const ym = stdout.match(/Y=(\d+)/);
      if (xm && ym) return { x: Number(xm[1]), y: Number(ym[1]) };
    }
  } catch {
    return null;
  }
  return null;
}

function stopMouseTakeoverWatcher() {
  if (mousePollTimer) {
    clearInterval(mousePollTimer);
    mousePollTimer = null;
  }
  safetyState.mouseWatcherActive = false;
}

function armMouseTakeoverWatcher() {
  safetyState.guiArmedUntil = Date.now() + TAKEOVER_ARM_MS;
  safetyState.mouseWatcherActive = true;
  if (mousePollTimer) return;

  mousePollTimer = setInterval(async () => {
    if (safetyState.paused || Date.now() > safetyState.guiArmedUntil) {
      stopMouseTakeoverWatcher();
      return;
    }
    if (!lastAgentCursor || Date.now() - lastAgentCursor.at < TAKEOVER_SETTLE_MS) return;
    const pos = await getCurrentCursorPos();
    if (!pos || !lastAgentCursor) return;
    const dist = Math.hypot(pos.x - lastAgentCursor.x, pos.y - lastAgentCursor.y);
    if (dist >= TAKEOVER_DISTANCE_PX) {
      activateKillSwitch(
        `You moved the mouse (${Math.round(dist)}px) — paused for manual takeover.`,
        'mouse_takeover'
      );
    }
  }, TAKEOVER_POLL_MS);
}

function cleanupBackgroundWatchers() {
  clearNativeOverlay();
  stopMouseTakeoverWatcher();
  if (escapeWatcherProc) {
    try {
      escapeWatcherProc.kill('SIGTERM');
    } catch {}
    escapeWatcherProc = null;
  }
}

process.on('SIGINT', () => {
  cleanupBackgroundWatchers();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupBackgroundWatchers();
  process.exit(0);
});

// ---------------------------------------------------------------------------
// CORS, auth, HTTP helpers
// ---------------------------------------------------------------------------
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
        u.hostname.endsWith('.pages.dev') ||
        u.hostname.endsWith('.workers.dev') ||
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

function runExecFile(cmd, args, timeoutMs = 10000, extraEnv = undefined, trackGui = false) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      {
        shell: false,
        timeout: timeoutMs,
        ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
      },
      (err, stdout, stderr) => {
        if (trackGui) inFlightGuiChildren.delete(child);
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
          return;
        }
        resolve({ stdout: stdout?.trim() || '', stderr: stderr?.trim() || '' });
      }
    );
    if (trackGui) inFlightGuiChildren.add(child);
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

// ---------------------------------------------------------------------------
// Strict GUI action validation (mouse/keyboard/scroll/overlay)
// ---------------------------------------------------------------------------
const ALLOWED_BUTTONS = new Set(['left', 'right', 'middle']);
const ALLOWED_MODIFIERS = new Set(['cmd', 'command', 'ctrl', 'control', 'alt', 'option', 'shift']);
const ALLOWED_SPECIAL_KEYS = new Set([
  'enter', 'return', 'tab', 'esc', 'escape', 'space', 'backspace', 'delete',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
]);

function clampInt(value, min, max, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function validateHotkeyList(rawKeys) {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0 || rawKeys.length > 4) {
    throw new Error('Hotkey requires 1 to 4 allowlisted key names.');
  }
  const normalized = rawKeys.map((k) => String(k || '').trim().toLowerCase());
  for (const k of normalized) {
    const isSingleAlnum = /^[a-z0-9]$/.test(k);
    if (!ALLOWED_MODIFIERS.has(k) && !ALLOWED_SPECIAL_KEYS.has(k) && !isSingleAlnum) {
      throw new Error(`Unsupported or disallowed key token: "${k}"`);
    }
  }
  return normalized;
}

function validateOverlayInput(raw) {
  const x = clampInt(raw?.x, 0, 16384, 120);
  const y = clampInt(raw?.y, 0, 16384, 120);
  const width = clampInt(raw?.width, 24, 4096, 180);
  const height = clampInt(raw?.height, 24, 4096, 56);
  const rawColor = String(raw?.color || '#00D9FF').trim();
  const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : '#00D9FF';
  const label = String(raw?.label || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 120);
  const durationMs = clampInt(raw?.durationMs, 500, 15000, 4500);
  return { x, y, width, height, color, label, durationMs };
}

function formatHotkeyLabel(keys) {
  return keys
    .map((k) => {
      if (k === 'cmd' || k === 'command') return 'Cmd';
      if (k === 'ctrl' || k === 'control') return 'Ctrl';
      if (k === 'alt' || k === 'option') return 'Alt';
      if (k === 'shift') return 'Shift';
      if (k === 'esc' || k === 'escape') return 'Esc';
      return k.charAt(0).toUpperCase() + k.slice(1);
    })
    .join('+');
}

// ---------------------------------------------------------------------------
// Native OS mouse/keyboard automation (zero shell injection)
// ---------------------------------------------------------------------------
async function performGuiMove(x, y) {
  const sx = clampInt(x, 0, 16384, 0);
  const sy = clampInt(y, 0, 16384, 0);
  if (process.platform === 'darwin') {
    const jxa = `
ObjC.import('CoreGraphics');
function run(argv) {
  const pt = $.CGPointMake(Number(argv[0]), Number(argv[1]));
  const ev = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);
  $.CGEventPost($.kCGHIDEventTap, ev);
}
`;
    await runExecFile('osascript', ['-l', 'JavaScript', '-e', jxa, '--', String(sx), String(sy)], 5000, undefined, true);
  } else if (process.platform === 'win32') {
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point([int]$env:PLUTO_X, [int]$env:PLUTO_Y)
`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], 5000, { PLUTO_X: String(sx), PLUTO_Y: String(sy) }, true);
  } else {
    await runExecFile('xdotool', ['mousemove', '--sync', String(sx), String(sy)], 5000, undefined, true);
  }
  lastAgentCursor = { x: sx, y: sy, at: Date.now() };
  armMouseTakeoverWatcher();
  return `Moved cursor to (${sx}, ${sy})`;
}

async function performGuiClick(x, y, button = 'left', doubleClick = false) {
  const sx = clampInt(x, 0, 16384, 0);
  const sy = clampInt(y, 0, 16384, 0);
  const btn = ALLOWED_BUTTONS.has(button) ? button : 'left';
  const clicks = doubleClick ? 2 : 1;

  if (process.platform === 'darwin') {
    const jxa = `
ObjC.import('CoreGraphics');
function run(argv) {
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const btn = argv[2];
  const clicks = Number(argv[3]);
  const pt = $.CGPointMake(x, y);
  const downType = btn === 'right' ? $.kCGEventRightMouseDown : btn === 'middle' ? $.kCGEventOtherMouseDown : $.kCGEventLeftMouseDown;
  const upType = btn === 'right' ? $.kCGEventRightMouseUp : btn === 'middle' ? $.kCGEventOtherMouseUp : $.kCGEventLeftMouseUp;
  const cgBtn = btn === 'right' ? $.kCGMouseButtonRight : btn === 'middle' ? $.kCGMouseButtonCenter : $.kCGMouseButtonLeft;
  for (let i = 1; i <= clicks; i++) {
    const d = $.CGEventCreateMouseEvent(null, downType, pt, cgBtn);
    $.CGEventSetIntegerValueField(d, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, d);
    const u = $.CGEventCreateMouseEvent(null, upType, pt, cgBtn);
    $.CGEventSetIntegerValueField(u, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, u);
  }
}
`;
    await runExecFile(
      'osascript',
      ['-l', 'JavaScript', '-e', jxa, '--', String(sx), String(sy), btn, String(clicks)],
      6000,
      undefined,
      true
    );
  } else if (process.platform === 'win32') {
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public static class PlutoMouse {
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);
}
"@
[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point([int]$env:PLUTO_X, [int]$env:PLUTO_Y)
$down = 0x0002; $up = 0x0004
if ($env:PLUTO_BTN -eq 'right') { $down = 0x0008; $up = 0x0010 }
elseif ($env:PLUTO_BTN -eq 'middle') { $down = 0x0020; $up = 0x0040 }
$n = [int]$env:PLUTO_CLICKS
for ($i = 0; $i -lt $n; $i++) {
  [PlutoMouse]::mouse_event($down, 0, 0, 0, 0)
  [PlutoMouse]::mouse_event($up, 0, 0, 0, 0)
  Start-Sleep -Milliseconds 40
}
`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    await runExecFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      6000,
      { PLUTO_X: String(sx), PLUTO_Y: String(sy), PLUTO_BTN: btn, PLUTO_CLICKS: String(clicks) },
      true
    );
  } else {
    const xBtn = btn === 'right' ? '3' : btn === 'middle' ? '2' : '1';
    await runExecFile(
      'xdotool',
      ['mousemove', '--sync', String(sx), String(sy), 'click', '--repeat', String(clicks), xBtn],
      6000,
      undefined,
      true
    );
  }
  lastAgentCursor = { x: sx, y: sy, at: Date.now() };
  armMouseTakeoverWatcher();
  return `${doubleClick ? 'Double-clicked' : 'Clicked'} (${btn}) at (${sx}, ${sy})`;
}

async function performGuiType(rawText) {
  const text = String(rawText || '').slice(0, 500);
  if (!text) throw new Error('gui_type requires non-empty text.');
  if (process.platform === 'darwin') {
    const appleScript = `
on run argv
  set txt to item 1 of argv
  tell application "System Events"
    keystroke txt
  end tell
end run
`;
    await runExecFile('osascript', ['-e', appleScript, '--', text], 8000, undefined, true);
  } else if (process.platform === 'win32') {
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
$escaped = [System.Text.RegularExpressions.Regex]::Replace($env:PLUTO_GUI_TEXT, '([+^%~(){}\\[\\]])', '{$1}')
[System.Windows.Forms.SendKeys]::SendWait($escaped)
`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    await runExecFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      8000,
      { PLUTO_GUI_TEXT: text },
      true
    );
  } else {
    await runExecFile('xdotool', ['type', '--clearmodifiers', '--', text], 8000, undefined, true);
  }
  armMouseTakeoverWatcher();
  return `Typed ${text.length} character(s)`;
}

async function performGuiHotkey(rawKeys) {
  const keys = validateHotkeyList(rawKeys);
  const label = formatHotkeyLabel(keys);

  if (process.platform === 'darwin') {
    const mods = [];
    let mainKey = '';
    for (const k of keys) {
      if (k === 'cmd' || k === 'command') mods.push('command down');
      else if (k === 'ctrl' || k === 'control') mods.push('control down');
      else if (k === 'alt' || k === 'option') mods.push('option down');
      else if (k === 'shift') mods.push('shift down');
      else mainKey = k;
    }
    const keyCodes = {
      enter: 36, return: 36, tab: 48, esc: 53, escape: 53, space: 49,
      backspace: 51, delete: 117, up: 126, down: 125, left: 123, right: 124,
      home: 115, end: 119, pageup: 116, pagedown: 121,
      f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
    };
    const usingClause = mods.length > 0 ? ` using {${mods.join(', ')}}` : '';
    const script =
      mainKey && keyCodes[mainKey] !== undefined
        ? `tell application "System Events" to key code ${keyCodes[mainKey]}${usingClause}`
        : `on run argv\ntell application "System Events" to keystroke (item 1 of argv)${usingClause}\nend run`;
    const args =
      mainKey && keyCodes[mainKey] !== undefined
        ? ['-e', script]
        : ['-e', script, '--', mainKey || ' '];
    await runExecFile('osascript', args, 5000, undefined, true);
  } else if (process.platform === 'win32') {
    const winKeyMap = {
      enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}',
      space: ' ', backspace: '{BACKSPACE}', delete: '{DELETE}',
      up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}',
      home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
      f1: '{F1}', f2: '{F2}', f3: '{F3}', f4: '{F4}', f5: '{F5}', f6: '{F6}',
      f7: '{F7}', f8: '{F8}', f9: '{F9}', f10: '{F10}', f11: '{F11}', f12: '{F12}',
    };
    let seq = '';
    for (const k of keys) {
      if (k === 'cmd' || k === 'command' || k === 'ctrl' || k === 'control') seq += '^';
      else if (k === 'alt' || k === 'option') seq += '%';
      else if (k === 'shift') seq += '+';
      else seq += winKeyMap[k] || k;
    }
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:PLUTO_HOTKEY)
`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], 5000, { PLUTO_HOTKEY: seq }, true);
  } else {
    const xMap = {
      cmd: 'Super_L', command: 'Super_L', ctrl: 'ctrl', control: 'ctrl',
      alt: 'alt', option: 'alt', shift: 'shift',
      enter: 'Return', return: 'Return', tab: 'Tab', esc: 'Escape', escape: 'Escape',
      space: 'space', backspace: 'BackSpace', delete: 'Delete',
      up: 'Up', down: 'Down', left: 'Left', right: 'Right',
      home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down',
    };
    const combo = keys.map((k) => xMap[k] || k).join('+');
    await runExecFile('xdotool', ['key', '--clearmodifiers', combo], 5000, undefined, true);
  }
  armMouseTakeoverWatcher();
  return `Pressed hotkey ${label}`;
}

async function performGuiScroll(deltaX = 0, deltaY = 0) {
  const dx = clampInt(deltaX, -2000, 2000, 0);
  const dy = clampInt(deltaY, -2000, 2000, 0);
  if (process.platform === 'darwin') {
    const jxa = `
ObjC.import('CoreGraphics');
function run(argv) {
  const dy = Number(argv[0]);
  const dx = Number(argv[1]);
  const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitPixel, 2, dy, dx);
  $.CGEventPost($.kCGHIDEventTap, ev);
}
`;
    await runExecFile('osascript', ['-l', 'JavaScript', '-e', jxa, '--', String(-dy), String(-dx)], 5000, undefined, true);
  } else if (process.platform === 'win32') {
    const ps = `
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public static class PlutoScroll {
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, int dwExtraInfo);
}
"@
[PlutoScroll]::mouse_event(0x0800, 0, 0, [int]$env:PLUTO_DY, 0)
`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    await runExecFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], 5000, { PLUTO_DY: String(-dy) }, true);
  } else {
    const steps = Math.max(1, Math.min(12, Math.round(Math.abs(dy) / 80)));
    const btn = dy >= 0 ? '5' : '4';
    await runExecFile('xdotool', ['click', '--repeat', String(steps), btn], 5000, undefined, true);
  }
  armMouseTakeoverWatcher();
  return `Scrolled by (${dx}, ${dy})`;
}

// ---------------------------------------------------------------------------
// Click-through always-on-top highlight overlay
// ---------------------------------------------------------------------------
function showNativeOverlay(spec) {
  clearNativeOverlay();
  const expiresAt = Date.now() + spec.durationMs;
  activeOverlay = { ...spec, expiresAt };

  overlayClearTimer = setTimeout(() => {
    clearNativeOverlay();
  }, spec.durationMs + 150);

  if (process.platform === 'darwin') {
    const jxa = `
ObjC.import('AppKit');
ObjC.import('Foundation');
function run(argv) {
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const w = Number(argv[2]);
  const h = Number(argv[3]);
  const label = argv[4] || '';
  const hex = argv[5] || '#00D9FF';
  const durSec = Math.max(0.5, Number(argv[6]) / 1000);
  const r = parseInt(hex.slice(1, 3), 16) / 255.0;
  const g = parseInt(hex.slice(3, 5), 16) / 255.0;
  const b = parseInt(hex.slice(5, 7), 16) / 255.0;
  const screenH = $.NSScreen.mainScreen.frame.size.height;
  const winY = screenH - y - h - 28;
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const rect = $.NSMakeRect(x - 6, winY, w + 12, h + 38);
  const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    rect,
    $.NSWindowStyleMaskBorderless,
    $.NSBackingStoreBuffered,
    false
  );
  win.setOpaque(false);
  win.setBackgroundColor($.NSColor.clearColor);
  win.setHasShadow(false);
  win.setLevel($.NSFloatingWindowLevel);
  win.setIgnoresMouseEvents(true);
  win.setCollectionBehavior($.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary);
  const box = $.NSBox.alloc.initWithFrame($.NSMakeRect(6, 4, w, h));
  box.setBoxType($.NSBoxCustom);
  box.setBorderType($.NSLineBorder);
  box.setBorderWidth(3.0);
  box.setCornerRadius(10.0);
  box.setBorderColor($.NSColor.colorWithRedGreenBlueAlpha(r, g, b, 0.95));
  box.setFillColor($.NSColor.colorWithRedGreenBlueAlpha(r, g, b, 0.12));
  win.contentView.addSubview(box);
  if (label) {
    const tf = $.NSTextField.labelWithString(label);
    tf.setFrame($.NSMakeRect(8, h + 8, Math.max(120, Math.min(340, label.length * 7.5 + 16)), 22));
    tf.setTextColor($.NSColor.whiteColor);
    tf.setBackgroundColor($.NSColor.colorWithRedGreenBlueAlpha(0.02, 0.05, 0.1, 0.9));
    tf.setDrawsBackground(true);
    tf.setFont($.NSFont.boldSystemFontOfSize(12));
    win.contentView.addSubview(tf);
  }
  win.orderFrontRegardless;
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(durSec));
}
`;
    try {
      const child = spawn(
        'osascript',
        [
          '-l',
          'JavaScript',
          '-e',
          jxa,
          '--',
          String(spec.x),
          String(spec.y),
          String(spec.width),
          String(spec.height),
          spec.label,
          spec.color,
          String(spec.durationMs),
        ],
        { stdio: 'ignore' }
      );
      overlayProc = child;
      child.on('exit', () => {
        if (overlayProc === child) overlayProc = null;
      });
      return 'macos_native_overlay';
    } catch {
      return 'web_overlay_only';
    }
  }

  if (process.platform === 'win32') {
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.StartPosition = 'Manual'
$form.Bounds = New-Object System.Drawing.Rectangle(([int]$env:PLUTO_OX - 6), ([int]$env:PLUTO_OY - 30), ([int]$env:PLUTO_OW + 12), ([int]$env:PLUTO_OH + 38))
$form.BackColor = [System.Drawing.Color]::Magenta
$form.TransparencyKey = [System.Drawing.Color]::Magenta
$form.Add_Paint({
  param($s, $e)
  $col = [System.Drawing.ColorTranslator]::FromHtml($env:PLUTO_OC)
  $pen = New-Object System.Drawing.Pen($col, 4)
  $e.Graphics.DrawRectangle($pen, 6, 30, [int]$env:PLUTO_OW, [int]$env:PLUTO_OH)
  $pen.Dispose()
  if ($env:PLUTO_OL) {
    $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(240, 5, 9, 18))
    $fg = New-Object System.Drawing.SolidBrush($col)
    $font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
    $e.Graphics.FillRectangle($bg, 6, 4, [Math]::Min(320, [Math]::Max(120, $env:PLUTO_OL.Length * 7 + 16)), 22)
    $e.Graphics.DrawString($env:PLUTO_OL, $font, $fg, 12, 7)
    $bg.Dispose(); $fg.Dispose(); $font.Dispose()
  }
})
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [int]$env:PLUTO_OD
$timer.Add_Tick({ $timer.Stop(); $form.Close() })
$timer.Start()
[void]$form.ShowDialog()
`;
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          PLUTO_OX: String(spec.x),
          PLUTO_OY: String(spec.y),
          PLUTO_OW: String(spec.width),
          PLUTO_OH: String(spec.height),
          PLUTO_OC: spec.color,
          PLUTO_OL: spec.label,
          PLUTO_OD: String(spec.durationMs),
        },
      });
      overlayProc = child;
      child.on('exit', () => {
        if (overlayProc === child) overlayProc = null;
      });
      return 'windows_native_overlay';
    } catch {
      return 'web_overlay_only';
    }
  }

  return 'web_overlay_only';
}

// ---------------------------------------------------------------------------
// Existing browser/app/screen capabilities
// ---------------------------------------------------------------------------
async function openUrlInRealBrowser(safeUrl, preferredBrowser = '') {
  const platform = process.platform;
  const b = preferredBrowser.toLowerCase();

  if (platform === 'darwin') {
    if (b.includes('chrome')) await runExecFile('open', ['-a', 'Google Chrome', safeUrl]);
    else if (b.includes('safari')) await runExecFile('open', ['-a', 'Safari', safeUrl]);
    else if (b.includes('firefox')) await runExecFile('open', ['-a', 'Firefox', safeUrl]);
    else if (b.includes('edge')) await runExecFile('open', ['-a', 'Microsoft Edge', safeUrl]);
    else await runExecFile('open', [safeUrl]);
    return `Opened ${safeUrl} in macOS browser`;
  }

  if (platform === 'win32') {
    if (b.includes('chrome')) await runExecFile('cmd.exe', ['/c', 'start', '', 'chrome', safeUrl]);
    else if (b.includes('edge')) await runExecFile('cmd.exe', ['/c', 'start', '', 'msedge', safeUrl]);
    else if (b.includes('firefox')) await runExecFile('cmd.exe', ['/c', 'start', '', 'firefox', safeUrl]);
    else await runExecFile('rundll32.exe', ['url.dll,FileProtocolHandler', safeUrl]);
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
$bmp.Save($env:PLUTO_SNAP_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
`;
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      await runExecFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        9000,
        { PLUTO_SNAP_OUT: tmpPng }
      );
      const buf = fs.readFileSync(tmpPng);
      return { base64: buf.toString('base64'), mimeType: 'image/png' };
    }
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

// ---------------------------------------------------------------------------
// HTTP Server (strict 127.0.0.1 loopback)
// ---------------------------------------------------------------------------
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
      safetyPaused: safetyState.paused,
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
      version: AGENT_VERSION,
      platform: process.platform,
      hostname: os.hostname(),
      playwrightReady: pw,
      capabilities: [
        'open_url',
        'open_app',
        'capture_screen',
        'system_info',
        'gui_move',
        'gui_click',
        'gui_type',
        'gui_hotkey',
        'gui_scroll',
        'screen_overlay',
        'kill_switch_esc2',
        'mouse_takeover',
        ...(pw ? ['playwright_browser'] : []),
      ],
      allowlistedApps: Object.keys(APP_MAP),
      safety: getSafetySnapshot(),
    });
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/safety/status') {
    sendJson(res, 200, { ok: true, safety: getSafetySnapshot() });
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/kill') {
    const body = await readJsonBody(req).catch(() => ({}));
    const reason = String(body.reason || 'Kill switch triggered from PLUTO UI.').slice(0, 180);
    activateKillSwitch(reason, 'manual_kill');
    sendJson(res, 200, { ok: true, safety: getSafetySnapshot() });
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/safety/resume') {
    resumeFromKillSwitch();
    sendJson(res, 200, { ok: true, safety: getSafetySnapshot() });
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/overlay') {
    try {
      const body = await readJsonBody(req);
      const spec = validateOverlayInput(body);
      const mode = showNativeOverlay(spec);
      sendJson(res, 200, {
        ok: true,
        mode,
        overlay: activeOverlay,
        detail: spec.label
          ? `Highlighted "${spec.label}" at (${spec.x}, ${spec.y})`
          : `Highlighted region at (${spec.x}, ${spec.y})`,
      });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Invalid overlay parameters.' });
    }
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/overlay/clear') {
    clearNativeOverlay();
    sendJson(res, 200, { ok: true, safety: getSafetySnapshot() });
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

      // Safe visual-only overlay does NOT require kill-switch pause override or approval
      if (actionKind === 'screen_overlay') {
        const spec = validateOverlayInput(body.gui || body);
        const mode = showNativeOverlay(spec);
        sendJson(res, 200, {
          ok: true,
          mode,
          overlay: activeOverlay,
          detail: spec.label
            ? `Highlighted "${spec.label}" on screen`
            : `Highlighted (${spec.x}, ${spec.y}) on screen`,
        });
        return;
      }

      // Check approval-gated GUI actions
      const isGuiAction = ['gui_move', 'gui_click', 'gui_type', 'gui_hotkey', 'gui_scroll'].includes(
        actionKind
      );
      if (isGuiAction) {
        if (safetyState.paused) {
          sendJson(res, 409, {
            ok: false,
            takeover: safetyState.triggerType === 'mouse_takeover',
            killed: true,
            safety: getSafetySnapshot(),
            error: `Paused: ${safetyState.reason || 'Resume PLUTO Desktop Agent first.'}`,
          });
          return;
        }
        if (body.approved !== true) {
          sendJson(res, 403, {
            ok: false,
            requiresApproval: true,
            error: 'Explicit user approval is required before executing mouse or keyboard control.',
          });
          return;
        }
        const gui = body.gui || {};
        let detail = '';
        if (actionKind === 'gui_move') {
          detail = await performGuiMove(gui.x, gui.y);
        } else if (actionKind === 'gui_click') {
          detail = await performGuiClick(gui.x, gui.y, gui.button, Boolean(gui.doubleClick));
        } else if (actionKind === 'gui_type') {
          detail = await performGuiType(gui.text);
        } else if (actionKind === 'gui_hotkey') {
          detail = await performGuiHotkey(gui.keys);
        } else if (actionKind === 'gui_scroll') {
          detail = await performGuiScroll(gui.deltaX, gui.deltaY);
        }
        sendJson(res, 200, {
          ok: true,
          mode: actionKind,
          detail,
          safety: getSafetySnapshot(),
        });
        return;
      }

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
          safety: getSafetySnapshot(),
        });
        return;
      }

      if (safetyState.paused) {
        sendJson(res, 409, {
          ok: false,
          killed: true,
          safety: getSafetySnapshot(),
          error: `Paused: ${safetyState.reason || 'Resume PLUTO Desktop Agent first.'}`,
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
          'Command was not an allowlisted laptop app, https:// URL, or supported GUI/overlay action.',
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
  startTerminalEscapeWatcher();
  startGlobalEscapeWatcher();
  console.log('\n====================================================');
  console.log(`  PLUTO Local Desktop Agent v${AGENT_VERSION} is ONLINE`);
  console.log(`  Endpoint      : http://${HOST}:${PORT}`);
  console.log(`  Platform      : ${process.platform} (${os.hostname()})`);
  console.log(`  Kill Switch   : Press Esc twice (${safetyState.escapeWatcherMode})`);
  console.log('  Takeover      : Move mouse during GUI control to pause');
  console.log(`  Pairing Token : ${PAIRING_TOKEN}`);
  console.log('====================================================');
  console.log('Paste the Pairing Token above into PLUTO -> Computer Control -> Pair Laptop.\n');
});
