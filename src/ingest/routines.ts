// Discovering the operator's scheduled routines.
//
// Each routine is a folder under ~/Documents/Claude/Scheduled containing a
// SKILL.md. The folder name is a human-readable slug (`daily-briefing`,
// `weekly-meeting-analysis`). He had 21 of them on 2026-08-28.
//
// Two uses: filtering routine threads out of the grid (his decision), and —
// if that decision is ever reversed — giving routine tiles a better title
// than a first prompt could.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROUTINES_DIR } from '../config.js';

export function loadRoutineSlugs(dir: string = ROUTINES_DIR): Set<string> {
  if (!existsSync(dir)) return new Set();
  try {
    return new Set(
      readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name.toLowerCase()),
    );
  } catch {
    // An unreadable routines directory means we cannot filter. That degrades
    // to showing routine tiles, which is visibly wrong rather than silently
    // wrong — the operator will tell us, and nothing crashes.
    return new Set();
  }
}

/** What the filter needs to know about the operator's routines. */
export type RoutineIndex = {
  /** Folder names, lower-cased: `daily-briefing`. */
  slugs: Set<string>;
  /**
   * The saved text of each routine's SKILL.md, frontmatter removed and
   * normalised by normalisePrompt(). A routine fires with its saved prompt,
   * so a first message that matches one of these is that routine running.
   */
  prompts: string[];
};

/** Lower-case and collapse whitespace, so formatting never decides a match. */
export function normalisePrompt(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Drop a leading `---` YAML block, if there is one. */
function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

export function loadRoutines(dir: string = ROUTINES_DIR): RoutineIndex {
  const slugs = loadRoutineSlugs(dir);
  const prompts: string[] = [];
  for (const slug of slugs) {
    // Folder names were lower-cased above; find the real entry to read it.
    try {
      const entry = readdirSync(dir).find((n) => n.toLowerCase() === slug);
      if (!entry) continue;
      const file = join(dir, entry, 'SKILL.md');
      if (!existsSync(file)) continue;
      const text = normalisePrompt(stripFrontmatter(readFileSync(file, 'utf8')));
      if (text) prompts.push(text);
    } catch {
      // One unreadable routine costs only its own prompt match; the slug
      // match still applies to it.
    }
  }
  return { slugs, prompts };
}
