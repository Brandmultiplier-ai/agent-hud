// Routine discovery: the folder of SKILL.md files is the filter's only list
// of what counts as a routine, so reading it wrong means routines leak.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadRoutines } from '../ingest/routines.js';

test('loadRoutines reads each SKILL.md body, without its frontmatter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hud-routines-'));
  try {
    mkdirSync(join(dir, 'Daily-Briefing'));
    writeFileSync(
      join(dir, 'Daily-Briefing', 'SKILL.md'),
      '---\nname: daily-briefing\ndescription: morning rundown\n---\n\nRead my inbox   and\ncalendar, then brief me.\n',
    );
    mkdirSync(join(dir, 'no-skill-file'));
    mkdirSync(join(dir, '.hidden'));

    const r = loadRoutines(dir);
    assert.deepEqual([...r.slugs].sort(), ['daily-briefing', 'no-skill-file']);
    assert.deepEqual(r.prompts, ['read my inbox and calendar, then brief me.']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing routines folder means an empty list, not a crash', () => {
  const r = loadRoutines('/definitely/not/here');
  assert.equal(r.slugs.size, 0);
  assert.equal(r.prompts.length, 0);
});
