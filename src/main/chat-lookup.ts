// Finding a chat's address from its first message.
//
// Why this exists (2026-12-18): Claude chats (claude.ai/chat/<uuid>) run the
// plugin but expose no id the HUD can open them by. CLAUDE_CODE_REMOTE_SESSION_ID
// is unset, and the chat's uuid appears nowhere in the session (env, config,
// /proc searched). On the Mac, 82,245 files of the Claude app's data were
// searched: nothing links a chat to its session id either.
//
// What does exist: the Claude app keeps a local copy of the chats it has
// shown, in Chromium IndexedDB under the origin claude.ai. Each chat is a
// record headed `conversationUuid` → `<uuid>`, followed by its messages. The
// operator's first message is in there. So: find the first message, take the
// nearest `conversationUuid` before it, and that is the chat.
//
// UNVERIFIED beyond one chat's layout, read through a probe on 2026-12-18.
// This reads another app's private storage, which can change in any update.
// Every failure returns undefined and the click falls back to "bring Claude
// forward, copy the name". It never throws and never writes.

import { readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_STORE = join(
  homedir(),
  'Library',
  'Application Support',
  'Claude',
  'IndexedDB',
);

/** Long enough to be specific, short enough to survive the store's own line handling. */
const NEEDLE_CHARS = 48;
/** Shorter than this, a first message is too generic to identify a chat. */
const MIN_NEEDLE_CHARS = 12;
/**
 * A chat's FIRST message sits right after its record's header: 228 bytes in
 * the one measured on 2026-12-18. The same words deeper inside another chat
 * (a quote, a mention) were 13,885 bytes in, and the first version of this
 * lookup, which accepted any distance, opened that wrong chat. So only a hit
 * this close to a header counts, and the closest one wins.
 */
const MAX_RECORD_DISTANCE = 3_000;
const MAX_FILE_BYTES = 60_000_000;
const MAX_TOTAL_BYTES = 600_000_000;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// Matched in latin1 so every byte is one character. The key and value are
// separated by one to three serialisation bytes (type tag, length).
const RECORD = new RegExp(`conversationUuid[\\s\\S]{1,3}?(${UUID})`, 'g');

export type LookupResult = {
  uuid?: string;
  /** Plain-language reason, for the HUD log. */
  why: string;
};

/** The words to search for: the first line-ish of what the operator typed. */
export function needleFor(prompt: string | undefined): string | undefined {
  if (!prompt) return undefined;
  const text = prompt.trim();
  // Stop at the first line break: stores and hooks disagree about \r\n.
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? '';
  const base = firstLine.length >= MIN_NEEDLE_CHARS ? firstLine : text.replace(/\s+/g, ' ');
  const needle = base.slice(0, NEEDLE_CHARS);
  return needle.length >= MIN_NEEDLE_CHARS ? needle : undefined;
}

/** The ways a JS engine may have written that text to disk. */
function encodings(needle: string): Buffer[] {
  const out: Buffer[] = [Buffer.from(needle, 'utf16le')];
  // One-byte strings are Latin-1; only possible if every char fits.
  if ([...needle].every((c) => c.charCodeAt(0) < 256)) out.push(Buffer.from(needle, 'latin1'));
  // Some layers store UTF-8; identical to Latin-1 for plain ASCII.
  if (/[^\x00-\x7f]/.test(needle)) out.push(Buffer.from(needle, 'utf8'));
  return out;
}

function storeFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    let entries: string[];
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const name of entries) {
      const p = join(d, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        // Only the claude.ai origin; its .leveldb and .blob folders.
        if (depth === 0 && !name.includes('claude.ai')) continue;
        if (depth < 6) walk(p, depth + 1);
      } else if (depth > 0 && st.size > 0 && st.size <= MAX_FILE_BYTES) {
        out.push(p);
      }
    }
  };
  walk(dir, 0);
  // Newest first: the chat being clicked is usually recent.
  return out.sort((a, b) => {
    try {
      return statSync(b).mtimeMs - statSync(a).mtimeMs;
    } catch {
      return 0;
    }
  });
}

/**
 * Find the chat whose messages contain `prompt`. Returns the uuid only when
 * one chat clearly wins; two chats tied means the text is not specific enough,
 * and guessing would open the wrong thread.
 */
export async function findChatByPrompt(
  prompt: string | undefined,
  dir = DEFAULT_STORE,
): Promise<LookupResult> {
  const needle = needleFor(prompt);
  if (!needle) return { why: 'no first message long enough to search for' };

  const forms = encodings(needle);
  const closest = new Map<string, number>();
  let scanned = 0;
  let textHits = 0;

  for (const file of storeFiles(dir)) {
    if (scanned > MAX_TOTAL_BYTES) break;
    let data: Buffer;
    try {
      data = await readFile(file);
    } catch {
      continue;
    }
    // Let the HUD's window keep drawing between files.
    await new Promise((r) => setImmediate(r));
    scanned += data.length;

    const hits: number[] = [];
    for (const form of forms) {
      let at = data.indexOf(form);
      while (at !== -1) {
        hits.push(at);
        at = data.indexOf(form, at + form.length);
      }
    }
    if (!hits.length) continue;
    textHits += hits.length;

    const text = data.toString('latin1');
    const records: Array<{ at: number; uuid: string }> = [];
    for (const m of text.matchAll(RECORD)) if (m[1]) records.push({ at: m.index ?? 0, uuid: m[1] });
    if (!records.length) continue;

    for (const hit of hits) {
      let owner: { at: number; uuid: string } | undefined;
      for (const r of records) {
        if (r.at < hit) owner = r;
        else break;
      }
      const gap = owner ? hit - owner.at : Infinity;
      if (owner && gap <= MAX_RECORD_DISTANCE) {
        closest.set(owner.uuid, Math.min(gap, closest.get(owner.uuid) ?? Infinity));
      }
    }
  }

  if (!textHits) return { why: `first message not found in the Claude app's store ("${needle.slice(0, 20)}…")` };
  const ranked = [...closest.entries()].sort((a, b) => a[1] - b[1]);
  const [best, second] = ranked;
  if (!best) {
    // Typically a chat so new the app has not saved it yet: its words exist
    // only as a mention elsewhere. Say so; the next click tries again.
    return { why: `first message found ${textHits}x, but not at the start of any chat (not saved yet?)` };
  }
  if (second && best[1] === second[1]) {
    return { why: `first message opens ${ranked.length} chats equally; not guessing` };
  }
  return { uuid: best[0], why: `matched (${best[1]} bytes from its chat's start, ${textHits} hits)` };
}
