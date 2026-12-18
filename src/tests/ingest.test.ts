// Ingest server tests — real HTTP over a real socket.
//
// The authentication rules here are the ones protecting an endpoint that is
// exposed to the public internet the moment the tunnel is up. They get tested
// against actual requests, not mocks.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { IngestServer } from '../ingest/server.js';
import { StateEngine } from '../engine/state-engine.js';
import type { ThreadEvent } from '../shared/types.js';

const SECRET = 'a'.repeat(64);
const SID = '4603d1d5-aa0e-53dc-8213-7679f4d76203';

async function withServer(
  fn: (base: string, events: ThreadEvent[], server: IngestServer) => Promise<void>,
  opts: {
    hideRoutines?: boolean;
    routineSlugs?: Set<string>;
    routinePrompts?: string[];
    onRoutineSession?: (sid: string) => void;
  } = {},
): Promise<void> {
  const events: ThreadEvent[] = [];
  // Port 0 lets the OS pick a free one, so tests never collide with a running HUD.
  const server = new IngestServer({
    port: 0,
    secret: SECRET,
    hideRoutines: opts.hideRoutines ?? false,
    routineSlugs: opts.routineSlugs ?? new Set(),
    routinePrompts: opts.routinePrompts,
    onRoutineSession: opts.onRoutineSession,
    onEvent: (e) => events.push(e),
  });
  await server.start();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const port = (server as any).server.address().port as number;
  try {
    await fn(`http://127.0.0.1:${port}`, events, server);
  } finally {
    await server.stop();
  }
}

const AUTH = { 'x-hud-secret': SECRET };

const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/ingest/test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

test('a local caller must present the secret too — there is no local exemption', async () => {
  // The exemption used to exist and was removed: a tunnel daemon runs on this
  // machine and proxies to loopback, so "local" is not a safe thing to trust.
  await withServer(async (base, events) => {
    const bare = await post(base, { hook_event_name: 'Stop', session_id: SID });
    assert.equal(bare.status, 401, 'no secret, no write — even from 127.0.0.1');

    const res = await post(base, { hook_event_name: 'Stop', session_id: SID }, AUTH);
    assert.equal(res.status, 200);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, 'turn_finished');
  });
});

test('a forwarded request without the secret is refused', async () => {
  await withServer(async (base, events) => {
    const res = await post(
      base,
      { hook_event_name: 'Stop', session_id: SID },
      { 'x-forwarded-for': '34.135.11.159' },
    );
    assert.equal(res.status, 401, 'the endpoint is public once the tunnel is up');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(events.length, 0);
  });
});

test('a forwarded request with the right secret is accepted', async () => {
  await withServer(async (base, events) => {
    const res = await post(
      base,
      { hook_event_name: 'Stop', session_id: SID, cwd: '/home/claude' },
      { 'x-forwarded-for': '34.135.11.159', ...AUTH },
    );
    assert.equal(res.status, 200);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(events.length, 1);
    assert.equal(events[0]!.source, 'cowork-hook');
  });
});

test('a wrong secret is refused, whatever its length', async () => {
  await withServer(async (base, events) => {
    for (const bad of ['b'.repeat(64), 'short', '']) {
      const res = await post(
        base,
        { hook_event_name: 'Stop', session_id: SID },
        { 'x-forwarded-for': '1.2.3.4', 'x-hud-secret': bad },
      );
      assert.equal(res.status, 401);
    }
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(events.length, 0);
  });
});

test('malformed and unknown payloads are shrugged off, not crashed on', async () => {
  await withServer(async (base, events, server) => {
    const bad = await fetch(`${base}/ingest/x`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...AUTH },
      body: 'not json at all',
    });
    assert.equal(bad.status, 200, 'hooks are on the critical path — always answer fast');

    await post(base, { hook_event_name: 'SomethingNew', session_id: SID }, AUTH);
    await post(base, { hook_event_name: 'Stop' }, AUTH); // no session_id

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(events.length, 0);
    assert.equal(server.stats.ignored, 3);
  });
});

test('a handler that throws does not take the listener down', async () => {
  let calls = 0;
  const server = new IngestServer({
    port: 0,
    secret: SECRET,
    hideRoutines: false,
    routineSlugs: new Set(),
    onEvent: () => {
      calls += 1;
      throw new Error('downstream is broken');
    },
  });
  await server.start();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const port = (server as any).server.address().port as number;
  const base = `http://127.0.0.1:${port}`;
  try {
    await post(base, { hook_event_name: 'Stop', session_id: SID }, AUTH);
    await new Promise((r) => setTimeout(r, 30));
    const res = await post(base, { hook_event_name: 'Stop', session_id: SID }, AUTH);
    assert.equal(res.status, 200, 'still serving after a downstream failure');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls, 2);
  } finally {
    await server.stop();
  }
});

test('health reports what has been received', async () => {
  await withServer(async (base) => {
    await post(base, { hook_event_name: 'Stop', session_id: SID }, AUTH);
    await new Promise((r) => setTimeout(r, 30));
    const res = await fetch(`${base}/health`);
    const body = (await res.json()) as { ok: boolean; accepted: number };
    assert.equal(body.ok, true);
    assert.equal(body.accepted, 1);
  });
});

test('routine filtering is counted separately so it is visible, not silent', async () => {
  await withServer(
    async (base, events, server) => {
      await post(
        base,
        {
          hook_event_name: 'Stop',
          session_id: SID,
          cwd: '/Users/chris.rubin/Documents/Claude/Scheduled/daily-briefing',
        },
        AUTH,
      );
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(events.length, 0);
      assert.equal(server.stats.filtered, 1);
      assert.equal(server.stats.ignored, 0, 'filtered is not the same as unrecognised');
    },
    { hideRoutines: true, routineSlugs: new Set(['daily-briefing']) },
  );
});

test('a routine caught by its prompt stays caught for the rest of its run', async () => {
  // The leak this fixes: only the first event carries the prompt. The tool
  // calls and the finish that follow used to pass the filter one by one, and
  // the first of them built the tile anyway.
  const recognised: string[] = [];
  await withServer(
    async (base, events, server) => {
      const seq = [
        { hook_event_name: 'UserPromptSubmit', prompt: 'Produce my daily briefing', cwd: '/home/claude' },
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/home/claude' },
        { hook_event_name: 'PostToolUse', tool_name: 'Bash', cwd: '/home/claude' },
        { hook_event_name: 'Stop', last_assistant_message: 'Done.', cwd: '/home/claude' },
      ];
      for (const p of seq) await post(base, { ...p, session_id: SID }, AUTH);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(events.length, 0, 'no event from a routine run reaches the engine');
      assert.equal(server.stats.filtered, 4);
      assert.deepEqual(recognised, [SID], 'the app is told once, so it can drop any early tile');
    },
    {
      hideRoutines: true,
      routineSlugs: new Set(['daily-briefing']),
      onRoutineSession: (sid) => recognised.push(sid),
    },
  );
});

test('a routine caught by its saved prompt is filtered even when the prompt never names it', async () => {
  const saved = 'summarise yesterday\'s calls and post the three biggest risks to the team channel';
  await withServer(
    async (base, events) => {
      await post(
        base,
        { hook_event_name: 'UserPromptSubmit', session_id: SID, cwd: '/home/claude',
          prompt: "Summarise yesterday's calls and post the three biggest risks to the team channel" },
        AUTH,
      );
      await post(base, { hook_event_name: 'Stop', session_id: SID, cwd: '/home/claude' }, AUTH);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, 0);
    },
    { hideRoutines: true, routineSlugs: new Set(['call-risks']), routinePrompts: [saved] },
  );
});

test('a thread the operator started is untouched by the routine memory', async () => {
  await withServer(
    async (base, events) => {
      await post(base, { hook_event_name: 'UserPromptSubmit', session_id: SID, cwd: '/home/claude', prompt: 'Draft the Q1 proposal' }, AUTH);
      await post(base, { hook_event_name: 'Stop', session_id: SID, cwd: '/home/claude' }, AUTH);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, 2);
    },
    { hideRoutines: true, routineSlugs: new Set(['daily-briefing']) },
  );
});

test('a run that says nobody is present is hidden, whatever its prompt', async () => {
  // Values verified 2026-12-15 against a real scheduled run.
  const recognised: string[] = [];
  await withServer(
    async (base, events, server) => {
      const unattended = { ...AUTH, 'x-claude-attended': '0', 'x-claude-entrypoint': 'remote_trigger' };
      await post(base, { hook_event_name: 'UserPromptSubmit', session_id: SID, cwd: '/home/claude',
        prompt: 'You are the production line crew for Chris Rubin.' }, unattended);
      await post(base, { hook_event_name: 'Stop', session_id: SID, cwd: '/home/claude' }, unattended);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, 0);
      assert.equal(server.stats.filtered, 2);
      assert.deepEqual(recognised, [SID], 'reported once, so any early tile is removed');
    },
    { hideRoutines: true, onRoutineSession: (sid) => recognised.push(sid) },
  );
});

test('either marker alone is enough', async () => {
  await withServer(
    async (base, events) => {
      await post(base, { hook_event_name: 'Stop', session_id: 'a', cwd: '/home/claude' }, { ...AUTH, 'x-claude-attended': '0' });
      await post(base, { hook_event_name: 'Stop', session_id: 'b', cwd: '/home/claude' }, { ...AUTH, 'x-claude-entrypoint': 'remote_trigger' });
      // A Cowork scheduled task: its own entrypoint, and ATTENDED is not 0.
      await post(base, { hook_event_name: 'Stop', session_id: 'c', cwd: '/home/claude' },
        { ...AUTH, 'x-claude-attended': '1', 'x-claude-entrypoint': 'remote_cowork_trigger' });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, 0);
    },
    { hideRoutines: true },
  );
});

test('a thread the operator is in, or one from an older plugin, still shows', async () => {
  await withServer(
    async (base, events) => {
      await post(base, { hook_event_name: 'Stop', session_id: 'attended', cwd: '/home/claude' },
        { ...AUTH, 'x-claude-attended': '1', 'x-claude-entrypoint': 'remote_desktop' });
      await post(base, { hook_event_name: 'Stop', session_id: 'cowork-thread', cwd: '/home/claude' },
        { ...AUTH, 'x-claude-attended': '1', 'x-claude-entrypoint': 'remote_cowork' });
      // An older plugin, or a variable the session does not set, arrives unsubstituted.
      await post(base, { hook_event_name: 'Stop', session_id: 'old-plugin', cwd: '/home/claude' },
        { ...AUTH, 'x-claude-attended': '${CLAUDE_CODE_SESSION_ATTENDED}' });
      await post(base, { hook_event_name: 'Stop', session_id: 'no-header', cwd: '/home/claude' }, AUTH);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, 4);
    },
    { hideRoutines: true },
  );
});

test('with routine hiding off, unattended runs show like any other', async () => {
  await withServer(async (base, events) => {
    await post(base, { hook_event_name: 'Stop', session_id: SID, cwd: '/home/claude' }, { ...AUTH, 'x-claude-attended': '0' });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(events.length, 1);
  });
});

test('end to end: a full session arrives over HTTP and lands as one DONE tile', async () => {
  await withServer(async (base, events) => {
    const engine = new StateEngine();
    const seq = [
      { hook_event_name: 'UserPromptSubmit', prompt: 'run the report', cwd: '/home/claude' },
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/home/claude' },
      { hook_event_name: 'PostToolUse', tool_name: 'Bash', cwd: '/home/claude' },
      { hook_event_name: 'Stop', last_assistant_message: 'Report done.', cwd: '/home/claude' },
      { hook_event_name: 'SessionEnd', reason: 'other', cwd: '/home/claude' },
    ];
    for (const p of seq) await post(base, { ...p, session_id: SID }, AUTH);
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(events.length, 5);
    for (const e of events) engine.apply(e);

    const t = engine.get(SID)!;
    assert.equal(t.state, 'DONE', 'SessionEnd must not undo the DONE that Stop produced');
    assert.equal(t.title, 'run the report');
    assert.equal(t.finalMessage, 'Report done.');
    assert.equal(t.source, 'cowork-hook');
  });
});

test('the app session id is read from its header and reaches the event', async () => {
  // This is what makes click-to-jump open the actual thread. The id cannot
  // come from the payload — it is not in it. The plugin substitutes
  // ${CLAUDE_CODE_REMOTE_SESSION_ID} into a header via allowedEnvVars.
  await withServer(async (base, events) => {
    await post(
      base,
      { hook_event_name: 'Stop', session_id: SID, cwd: '/home/claude' },
      { ...AUTH, 'x-claude-session': 'cse_01NKo9Gg3jGjRFMMJHh9kNWX' },
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(events[0]!.detail.appSessionId, 'cse_01NKo9Gg3jGjRFMMJHh9kNWX');
  });
});

test('an unsubstituted placeholder is ignored rather than stored as an id', async () => {
  // If a session lacks the variable, the hook sends the literal "${...}".
  // Storing that would produce a tile that claims it can be opened and cannot.
  await withServer(async (base, events) => {
    await post(
      base,
      { hook_event_name: 'Stop', session_id: SID },
      { ...AUTH, 'x-claude-session': '${CLAUDE_CODE_REMOTE_SESSION_ID}' },
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(events[0]!.detail.appSessionId, undefined);
  });
});

test("the HUD's own naming runs never become tiles, even with routine hiding off", async () => {
  const removed: string[] = [];
  await withServer(
    async (base, events) => {
      await post(base, { hook_event_name: 'UserPromptSubmit', session_id: 'namer', cwd: '/Users/cr',
        prompt: 'You are labelling a conversation for a dashboard, the way a chat app names a thread' }, AUTH);
      // Its later events carry no prompt, and must still be dropped.
      await post(base, { hook_event_name: 'Stop', session_id: 'namer', cwd: '/Users/cr' }, AUTH);
      await post(base, { hook_event_name: 'UserPromptSubmit', session_id: 'mine', cwd: '/Users/cr', prompt: 'Fix the HUD' }, AUTH);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, 1);
      assert.deepEqual(removed, ['namer']);
    },
    { hideRoutines: false, onRoutineSession: (sid) => removed.push(sid) },
  );
});
