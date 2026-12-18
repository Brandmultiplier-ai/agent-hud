// The chat lookup reads the Claude app's IndexedDB. These tests build a
// store with the layout seen on 2026-12-18: a `conversationUuid` key, one to
// three serialisation bytes, the uuid, then the chat's messages, written as
// one-byte (Latin-1) or two-byte (UTF-16LE) strings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { findChatByPrompt, needleFor } from '../main/chat-lookup.js';

const A = '9c1da000-fdf4-3a70-952b-67c8f5f794d5';
const B = '1b2c3d4e-0000-3a70-952b-67c8f5f79400';
const PROMPT = 'Draft the Rosedale launch email for Thursday';

function record(uuid: string, text: string, wide: boolean, depth = 0): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x01junk"\x10conversationUuid"$', 'latin1'),
    Buffer.from(uuid, 'latin1'),
    Buffer.alloc(depth, 0x2e),
    Buffer.from('"\x0cmessageCount\x49\x04"\x06sender"\x05human"\x04text', 'latin1'),
    wide ? Buffer.from('c' + text, 'utf16le') : Buffer.from('"' + text, 'latin1'),
    Buffer.from('\x00\x00tail', 'latin1'),
  ]);
}

function store(files: Record<string, Buffer>): string {
  const dir = mkdtempSync(join(tmpdir(), 'hud-store-'));
  const db = join(dir, 'https_claude.ai_0.indexeddb.leveldb');
  mkdirSync(db);
  for (const [name, data] of Object.entries(files)) writeFileSync(join(db, name), data);
  // An unrelated origin must be ignored.
  mkdirSync(join(dir, 'https_example.com_0.indexeddb.leveldb'));
  writeFileSync(join(dir, 'https_example.com_0.indexeddb.leveldb', 'x.log'), record(B, PROMPT, false));
  return dir;
}

test('finds a chat from its first message, in either string width', async () => {
  for (const wide of [false, true]) {
    const dir = store({ '000001.log': Buffer.concat([record(B, 'Something else entirely here', wide), record(A, PROMPT + ' please', wide)]) });
    const r = await findChatByPrompt(PROMPT, dir);
    assert.equal(r.uuid, A, r.why);
  }
});

test('the same words deep inside another chat never win: the 2026-12-18 wrong-chat bug', async () => {
  // Measured: the right chat had the words 228 bytes after its header; the
  // wrong one, 13,885 bytes in. Before the right chat is saved, only the
  // wrong one exists, and the lookup must decline rather than open it.
  const wrongOnly = store({ '000001.log': record(B, PROMPT, false, 13_885) });
  const early = await findChatByPrompt(PROMPT, wrongOnly);
  assert.equal(early.uuid, undefined);
  assert.match(early.why, /not saved yet/);

  const both = store({ '000001.log': Buffer.concat([record(B, PROMPT, false, 13_885), record(A, PROMPT, false, 200)]) });
  assert.equal((await findChatByPrompt(PROMPT, both)).uuid, A);
});

test('a tie between chats is not guessed', async () => {
  const dir = store({ '000001.log': Buffer.concat([record(A, PROMPT, false), record(B, PROMPT, false)]) });
  const r = await findChatByPrompt(PROMPT, dir);
  assert.equal(r.uuid, undefined);
  assert.match(r.why, /equally/);
});

test('missing text, missing store, or a too-short message give a reason, never a throw', async () => {
  const dir = store({ '000001.log': record(A, 'unrelated', false) });
  assert.equal((await findChatByPrompt(PROMPT, dir)).uuid, undefined);
  assert.equal((await findChatByPrompt(PROMPT, join(dir, 'nope'))).uuid, undefined);
  assert.equal((await findChatByPrompt('hi', dir)).uuid, undefined);
  assert.equal((await findChatByPrompt(undefined, dir)).uuid, undefined);
});

test('the search uses the first line, capped', () => {
  assert.equal(needleFor('Fix the HUD click-through today\nmore detail'), 'Fix the HUD click-through today');
  assert.equal(needleFor('x'.repeat(100))?.length, 48);
  assert.equal(needleFor('short'), undefined);
});
