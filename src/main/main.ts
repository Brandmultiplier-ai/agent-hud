// Electron main process. Owns the window, the ingest listener, the state
// engine, and the clock. The renderer owns nothing but pixels.
//
// Chosen over Tauri because this is one packaged app with one runtime: one
// thing to install, one thing to restart, one thing to explain to someone who
// does not write code (PHASE0-FINDINGS Q8).

import { app, BrowserWindow, ipcMain, Notification, clipboard, shell, screen } from 'electron';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadConfig, saveConfig, STATE_PATH, LOG_PATH, type HudConfig } from '../config.js';
import { StateEngine } from '../engine/state-engine.js';
import { loadSnapshot, saveSnapshot } from '../engine/persistence.js';
import { project } from '../engine/project.js';
import { TITLER_MARK, TitleQueue, findClaude, setTitlerLogger } from '../engine/titler.js';
import { findChatByPrompt } from './chat-lookup.js';
import { promptForTitle } from '../ingest/hook-adapter.js';
import { IngestServer } from '../ingest/server.js';
import { checkAddress, describeAddress } from './address.js';
import { loadRoutines } from '../ingest/routines.js';
import type { ThreadEvent, ThreadState } from '../shared/types.js';

const TICK_MS = 1000;
const SAVE_DEBOUNCE_MS = 2000;
const ADDRESS_CHECK_MS = 5 * 60 * 1000;

let win: BrowserWindow | null = null;
let cfg: HudConfig = loadConfig();
const engine = new StateEngine();
let ingest: IngestServer | null = null;
let ingestError: string | null = null;
let addressWarning: string | null = null;
let saveTimer: NodeJS.Timeout | null = null;

/** States that earn a desktop notification when a thread enters them. */
const NOTIFY_ON: ThreadState[] = ['NEEDS_APPROVAL', 'NEEDS_INPUT', 'ERROR'];
const lastNotified = new Map<string, ThreadState>();

function log(line: string): void {
  const entry = `[${new Date().toISOString()}] ${line}\n`;
  try {
    appendFileSync(LOG_PATH, entry);
  } catch {
    /* logging must never be the thing that breaks the app */
  }
}

/**
 * The status line the operator reads when something looks wrong. Plain
 * language, and it always ends with what to do next — never a stack trace.
 */
function statusLine(): string {
  if (ingestError) return ingestError;
  // A dead address outranks "listening": claiming to listen on it is the lie.
  if (addressWarning) return addressWarning;
  const s = ingest?.stats;
  const where = cfg.tunnelHostname
    ? `Listening for your Claude sessions on ${cfg.tunnelHostname}`
    : 'Listening for Claude Code sessions on this Mac only';
  const cloud = cfg.tunnelHostname
    ? ''
    : ' · Cowork and phone threads need the tunnel — run the setup script to add it';
  const seen = s?.accepted ? ` · ${s.accepted} events received` : ' · nothing received yet';
  return `${where}${seen}${cloud}`;
}

async function refreshAddress(): Promise<void> {
  if (!cfg.tunnelHostname) return;
  const check = await checkAddress(cfg.tunnelHostname);
  const next = describeAddress(check);
  if (next !== addressWarning) {
    log(`address check: ${check.kind}`);
    addressWarning = next;
    pushSnapshot();
  }
}

function pushSnapshot(): void {
  if (!win || win.isDestroyed()) return;
  const snap = project(engine.all(), Date.now(), {
    showQuiet: cfg.showQuiet,
    connected: ingest !== null && ingestError === null && addressWarning === null,
    statusLine: statusLine(),
  });
  win.webContents.send('hud:snapshot', snap);
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      saveSnapshot(STATE_PATH, engine.all());
    } catch (err) {
      log(`snapshot save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, SAVE_DEBOUNCE_MS);
}

function notifyIfNeeded(threadId: string): void {
  const t = engine.get(threadId);
  if (!t) return;
  if (lastNotified.get(threadId) === t.state) return;
  lastNotified.set(threadId, t.state);

  if (!NOTIFY_ON.includes(t.state)) return;
  const enabled =
    (t.state === 'NEEDS_APPROVAL' && cfg.notifications.needsApproval) ||
    (t.state === 'NEEDS_INPUT' && cfg.notifications.needsInput) ||
    (t.state === 'ERROR' && cfg.notifications.error);
  if (!enabled || !Notification.isSupported()) return;

  const body =
    t.state === 'NEEDS_APPROVAL'
      ? t.pendingTool
        ? `Waiting to approve ${t.pendingTool}`
        : 'Waiting for your approval'
      : t.state === 'NEEDS_INPUT'
        ? 'Waiting on your answer'
        : (t.errorText ?? 'Stopped with an error');

  const n = new Notification({ title: t.title, body, silent: true });
  n.on('click', () => {
    win?.show();
    win?.focus();
    win?.webContents.send('hud:focus-tile', t.threadId);
  });
  n.show();
}

/**
 * Names threads whose real name exists only on Anthropic's servers — every
 * Cowork thread. Local sessions get a genuine title from their transcript and
 * are skipped, so no cost is incurred for them.
 */
setTitlerLogger(log);
log(`titling uses: ${findClaude() ?? 'NOT FOUND'}`);
const titles = new TitleQueue((threadId, title) => {
  if (engine.setGeneratedTitle(threadId, title)) {
    scheduleSave();
    pushSnapshot();
  }
});

function maybeTitle(threadId: string, ev: ThreadEvent): void {
  const t = engine.get(threadId);
  if (!t) return;
  // A real name always wins; never spend on a thread that has one.
  if (t.titleFromApp) return titles.skip(threadId);
  const prompt = ev.detail.promptText;
  if (!prompt) return;
  // Never name a naming run (belt and braces; ingest already drops them).
  if (prompt.trimStart().startsWith(TITLER_MARK)) return;
  titles.request(threadId, prompt);
}

/**
 * Name threads that came back from disk still wearing their prompt text.
 *
 * Titling is normally triggered by an incoming event, so a thread that is
 * alive across a restart would otherwise keep its raw prompt forever — which
 * is exactly what happened to a live Cowork thread after a restart.
 *
 * The thread's current title IS the prompt (that is what a prompt-derived
 * title is), so it can be used as the source. Restricted to threads on the
 * visible grid: there is no reason to spend on quiet or cleared ones.
 */
function titleRestoredThreads(): void {
  for (const t of engine.all()) {
    if (t.acknowledged || t.parentThreadId) continue;
    if (t.titleFromApp) {
      titles.skip(t.threadId);
      continue;
    }
    if (t.titleGenerated || !t.titleFromPrompt) continue;
    if (t.state === 'IDLE' || t.state === 'STALE') continue;
    titles.request(t.threadId, t.title);
  }
}

function onEvent(ev: ThreadEvent): void {
  engine.apply(ev);
  maybeTitle(ev.threadId, ev);
  notifyIfNeeded(ev.threadId);
  scheduleSave();
  pushSnapshot();
}

/**
 * A run turned out to be a routine after some of its events had already
 * arrived. Remove the tile they built, and its subagents. This is not the
 * operator clearing DONE: a routine tile was never meant to exist, so taking
 * it away does not touch the sticky-DONE rule.
 */
function forgetRoutineSession(sessionId: string): void {
  let changed = engine.forget(sessionId);
  for (const t of engine.all()) {
    if (t.parentThreadId === sessionId) changed = engine.forget(t.threadId) || changed;
  }
  if (changed) {
    lastNotified.delete(sessionId);
    scheduleSave();
    pushSnapshot();
  }
}

async function startIngest(): Promise<void> {
  const routines = loadRoutines();
  const slugs = routines.slugs;
  const server = new IngestServer({
    port: cfg.port,
    secret: cfg.ingestSecret,
    hideRoutines: cfg.hideRoutines,
    routineSlugs: routines.slugs,
    routinePrompts: routines.prompts,
    reloadRoutines: () => loadRoutines(),
    onEvent,
    onRoutineSession: forgetRoutineSession,
    onLog: log,
  });
  try {
    await server.start();
    ingest = server;
    ingestError = null;
    log(`ingest listening on ${cfg.port}; ${slugs.size} routines known`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // Plain language plus a specific next action — brief §2.1.
    ingestError =
      code === 'EADDRINUSE'
        ? `Port ${cfg.port} is already in use, so the HUD can't receive updates. Something else is probably using it — quit the other Agent HUD window if one is open, then restart this one.`
        : `The HUD couldn't start listening for updates. Restart the app; if it keeps happening, send your engineer the file at ${LOG_PATH}.`;
    log(`ingest failed to start: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// A saved position can point at a display that is no longer there — an
// external monitor unplugged, or a rearranged desk. Electron will happily
// open the window off-screen, which looks exactly like the HUD failing to
// start. Only reuse a saved position if it still lands somewhere visible.
function stillOnScreen(bounds: HudConfig['windowBounds']): HudConfig['windowBounds'] {
  if (!bounds) return undefined;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    const overlapX = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x);
    const overlapY = Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y);
    return overlapX >= 200 && overlapY >= 100;
  });
  return visible ? bounds : undefined;
}

function createWindow(): void {
  const bounds = stillOnScreen(cfg.windowBounds);
  const area = screen.getPrimaryDisplay().workAreaSize;

  win = new BrowserWindow({
    width: bounds?.width ?? Math.min(900, area.width),
    height: bounds?.height ?? Math.min(700, area.height),
    x: bounds?.x,
    y: bounds?.y,
    frame: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0b0d12',
    alwaysOnTop: cfg.alwaysOnTop,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(join(__dirname, '..', 'renderer', 'index.html'));

  const remember = () => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    cfg.windowBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
    saveConfig(cfg);
  };
  win.on('moved', remember);
  win.on('resized', remember);
  win.on('closed', () => {
    win = null;
  });

  win.webContents.on('did-finish-load', () => pushSnapshot());
}

// --- IPC: the renderer asks, the main process decides -----------------------

ipcMain.handle('hud:acknowledge', (_e, threadId: string) => {
  const ok = engine.acknowledge(threadId);
  if (ok) {
    lastNotified.delete(threadId);
    scheduleSave();
    pushSnapshot();
  }
  return ok;
});

ipcMain.handle('hud:acknowledge-all-done', () => {
  const cleared = engine.acknowledgeAllDone();
  if (cleared.length) {
    for (const id of cleared) lastNotified.delete(id);
    scheduleSave();
    pushSnapshot();
  }
  return cleared.length;
});

ipcMain.handle('hud:toggle-quiet', () => {
  cfg.showQuiet = !cfg.showQuiet;
  saveConfig(cfg);
  pushSnapshot();
  return cfg.showQuiet;
});

ipcMain.handle('hud:toggle-on-top', () => {
  cfg.alwaysOnTop = !cfg.alwaysOnTop;
  win?.setAlwaysOnTop(cfg.alwaysOnTop);
  saveConfig(cfg);
  return cfg.alwaysOnTop;
});

/**
 * Click-to-jump. Opens the exact thread in the Claude app.
 *
 * The route is `claude://claude.ai/code/session_<id>`, read out of the app's
 * own deep-link table and confirmed live on 2026-08-28. Phase 0 recorded this
 * as impossible; that was wrong — six guessed URL formats had all omitted the
 * `claude.ai` host segment, and the failures were read as absence of the
 * capability rather than malformed input.
 *
 * The id comes from CLAUDE_CODE_REMOTE_SESSION_ID inside the Cowork session,
 * forwarded by the plugin as a header. It arrives prefixed `cse_`; the app's
 * URL form is `session_`. Same value, different prefix.
 *
 * Threads captured before the plugin carried that header have no id, so the
 * old focus-and-copy behaviour remains as the fallback — and says so plainly
 * rather than looking like a failed click.
 */
/**
 * The thread's address in the Claude app.
 *
 * This is the app's own web URL with the `claude:` scheme in front of it —
 * `https://claude.ai/cowork/cse_01D8DAge…` becomes
 * `claude://claude.ai/cowork/cse_01D8DAge…`. The id is used exactly as it
 * arrives from CLAUDE_CODE_REMOTE_SESSION_ID; no rewriting.
 *
 * An earlier version invented two transformations — `/code` instead of
 * `/cowork` (because the env var is named CLAUDE_CODE_…) and `cse_` rewritten
 * to `session_` (copied from a commit-message template). Both were guesses,
 * and together they opened the Code section instead of the thread. The correct
 * form came from reading the actual URL out of the browser's address bar.
 */
function appUrlFor(appSessionId: string): string {
  return `claude://claude.ai/cowork/${appSessionId}`;
}

ipcMain.handle('hud:jump', async (_e, threadId: string) => {
  const t = engine.get(threadId);
  if (!t) return { ok: false, message: 'That thread is no longer being tracked.' };

  if (t.appSessionId) {
    try {
      await shell.openExternal(appUrlFor(t.appSessionId));
      return { ok: true, message: 'Opened in Claude.' };
    } catch {
      // Fall through to the copy behaviour rather than leaving a dead click.
    }
  }

  if (t.source === 'claude-code-local') {
    clipboard.writeText(t.cwd ?? t.title);
    return {
      ok: true,
      message: 'Copied this session’s folder — terminal sessions can’t be opened directly.',
    };
  }

  // A chat: no app id, but its first message can be found in the Claude
  // app's local store. See chat-lookup.ts. Cached once found.
  if (t.source === 'cowork-hook') {
    let uuid = t.chatUuid;
    if (!uuid) {
      // Older tiles have no stored first message; their prompt-derived title
      // will do, minus any app context. A title made of nothing but app
      // context would match every connected chat, so it is never used.
      const prompt =
        t.firstPrompt ??
        (t.titleFromPrompt && !t.titleGenerated && !t.titleFromApp
          ? promptForTitle(t.title.replace(/…$/, ''))
          : undefined);
      const found = await findChatByPrompt(prompt);
      log(`chat lookup for ${threadId.slice(0, 8)}: ${found.why}`);
      uuid = found.uuid;
      if (uuid && engine.setChatUuid(threadId, uuid)) scheduleSave();
    }
    if (uuid) {
      try {
        await shell.openExternal(`claude://claude.ai/chat/${uuid}`);
        return { ok: true, message: 'Opened in Claude.' };
      } catch {
        // fall through
      }
    }
  }

  // No app id. Verified 2026-12-18: these are almost always Claude CHATS
  // (claude.ai/chat/<uuid>, session origin claude_ai_chat), which run the
  // plugin but expose neither CLAUDE_CODE_REMOTE_SESSION_ID nor their chat
  // id anywhere in the session (env and config searched). There is no way to
  // address them from outside, so say so instead of blaming timing.
  clipboard.writeText(t.title);
  try {
    await shell.openExternal('claude://');
  } catch {
    return { ok: true, message: 'Copied the thread name. Couldn’t bring the Claude app forward.' };
  }
  return {
    ok: true,
    message: 'Couldn’t find this chat to open it. Claude is in front and the name is copied — search for it in the sidebar.',
  };
});

ipcMain.handle('hud:close', () => win?.close());
ipcMain.handle('hud:minimize', () => win?.minimize());

// --- lifecycle --------------------------------------------------------------

app.whenReady().then(async () => {
  const restored = loadSnapshot(STATE_PATH);
  if (restored.length) {
    engine.load(restored, new Date().toISOString());
    log(`restored ${restored.length} threads`);
    // Tiles left by the 2026-12-18 naming loop: the HUD's own naming runs.
    let purged = 0;
    for (const t of engine.all()) {
      const opening = (t.firstPrompt ?? t.title).trimStart();
      if (opening.startsWith(TITLER_MARK)) {
        forgetRoutineSession(t.threadId);
        purged += 1;
      }
    }
    if (purged) log(`removed ${purged} tiles from the HUD's own naming runs`);
    titleRestoredThreads();
  }

  await startIngest();
  createWindow();

  void refreshAddress();
  setInterval(() => void refreshAddress(), ADDRESS_CHECK_MS);

  // One timer drives staleness and the ticking time-in-state readouts.
  setInterval(() => {
    const changed = engine.tick(Date.now());
    if (changed.length) scheduleSave();
    pushSnapshot();
  }, TICK_MS);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  try {
    saveSnapshot(STATE_PATH, engine.all());
  } catch {
    /* nothing useful left to do at exit */
  }
  void ingest?.stop();
});
