# Where things stand — 2026-12-28

**Read this first.** It is the fastest way to know what works, what is broken, and what to try next.

---

## CHANGED 2026-12-28 — orange tiles that never went away

Claude Code sends an `idle_prompt` notification ("Claude is waiting for your
input") about 60 seconds after a turn ends. The HUD read it as a question, so
finished local sessions went from green to orange, which broke sticky DONE.
Orange tiles had no clear button and never expire, so they stayed for months.

**Changed:** the nudge is its own event kind (`idle_nudge`) and only counts
when the HUD missed the end of the turn. "Needs you" tiles now have a Dismiss
button. Approvals still do not. Tiles already stuck need one Dismiss each.

### ASSUMPTIONS I MADE

1. **CR's four stuck tiles came from this nudge.** Their text matches the
   captured message word for word; his Mac's saved state was not read.
2. **Dismissing a waiting tile is safe.** It returns on the thread's next
   real event.

---

## CHANGED 2026-12-18 (later) — chats open again, via the app's local store; titling fixed

**Titles.** Topic names had silently stopped: the HUD starts with a short
PATH and `claude` now lives in `~/.local/bin`. `titler.ts` now finds it there
and logs each distinct failure (`titling failed: …` in hud.log).

**Chat clicks.** A chat's uuid (claude.ai/chat/<uuid>) is in no env var, no
config file and nothing linking it to the session id; 82,245 files of the app
data were searched. The Claude app's IndexedDB for claude.ai does keep each
chat it has shown, as a record `conversationUuid` → uuid followed by its
messages. The chat records carry no `session_id` (checked). So a click on a
chat tile searches that store for the thread's first message and takes the
nearest preceding `conversationUuid` (`src/main/chat-lookup.ts`), then opens
`claude://claude.ai/chat/<uuid>` (route verified: it opens the chat). The
result is cached on the thread. Ties are not guessed. Any failure falls back
to bring-forward-and-copy, and hud.log says why (`chat lookup for …`).

Test without clicking: `bash scripts/find-chat.sh "first words of a chat"`.

**Fixed same day:** the first version opened the wrong chat. A new chat is
not in the store for a while; meanwhile its words existed only as a mention
13,885 bytes into another chat, and any-distance matching took it and cached
it. Now a hit counts only within 3,000 bytes of a chat's header (the right
chat's first message was 228 bytes in), the closest wins, and the cache field
was renamed (`chatId`) so wrong cached answers are dropped.

### ASSUMPTIONS I MADE

1. **The store layout holds for every chat.** Read from one chat's records.
   UNVERIFIED until CR checks a few links with find-chat.sh.
2. **The chat has been shown in the desktop app,** so it is in the store.
   Chats started on the phone and never opened on the Mac may not be.
3. **The first line of the first message is distinctive.** Two chats opened
   with the same words tie, and the click falls back.

---

## CHANGED 2026-12-18 — chats can't be clicked open; tile titles cleaned

49 of 169 cloud tiles opened only the "name copied" fallback. They are
**Claude chats** with the Mac connected (link `claude.ai/chat/<uuid>`,
`CLAUDE_CODE_SESSION_ORIGIN=claude_ai_chat`, entrypoint `remote_cowork`). In
them `CLAUDE_CODE_REMOTE_SESSION_ID` is unset, `CLAUDE_CODE_SESSION_ID` is
Claude Code's internal UUID (not the chat id), and the chat id appears in no
env var and no file under `~/.claude`, `/etc` or `/proc/1/environ`. So the
HUD cannot address a chat from outside.

**Changed:** the click message for a tile with no app id now says chats
can't be opened directly, instead of blaming timing. Tile titles strip
`<system-reminder>` blocks the app prepends to chat prompts.

**Also on the Mac (no code):** the Cowork plugin syncs into local Claude Code
too, where Claude Code blocks it (Tailscale's address is private). CR ran
`claude plugin disable agent-hud-live@synced` and disabled the old
`@local-desktop-app-uploads` copy. Local sessions report via loopback hooks.

### ASSUMPTIONS I MADE

1. **Every no-id cloud tile is a chat.** Checked on one; the message says
   "chats" on that basis.
2. **Disabling the synced plugin locally leaves Cowork alone.** CR reported it
   worked; a later Cowork tile confirms it.

---

## CHANGED 2026-12-16 — Cowork scheduled tasks have their own marker

The 12-15 marker filter still let the Production Line crew and the meetings
filer through (health showed `filtered: 0`). Both build and plugin were
verified current (server.js has the header check; plugin 1.2.0 sends both
headers). The cause: those tasks run as **Cowork** scheduled tasks, and the
real run's init event (session `cse_01Kc65NkqRb2KFooLRJXTFsu`, 01:21Z) shows
`entrypoint: remote_cowork_trigger`. The probe task was a plain cloud task,
hence `remote_trigger`. A Cowork run evidently does not set ATTENDED=0
either. An interactive Cowork thread reports `ATTENDED=1`,
`ENTRYPOINT=remote_cowork`.

**Changed:** `IngestServer` treats any entrypoint ending in `_trigger` as a
scheduled run. HUD-only change: no plugin reinstall.

### ASSUMPTIONS I MADE

1. **Every Cowork scheduled task reports `remote_cowork_trigger`.** Seen on
   one Production Line run; the meetings filer is assumed to match.
2. **No thread CR starts has an entrypoint ending in `_trigger`.** His cloud
   and Cowork threads show `remote_desktop` and `remote_cowork`.

---

## CHANGED 2026-12-15 (later) — hide every unattended run, by marker

The 12-15 fix did not catch CR's two leaking examples ("You are the
production line crew…", "You are filing Chris Rubin's recent meetings into
Notion"). They are **cloud scheduled tasks on his Claude account**, not
Cowork routines: their prompts live on Anthropic's servers, never in
`~/Documents/Claude/Scheduled`, so no slug or saved-prompt match could see
them.

**Verified marker.** A one-off scheduled task (`trig_01EJhGrnMWpDG4puYUds1oaf`,
fired 23:20Z, session `cse_01Kc65Nky6hWZzmL65WCu5DL`, now self-disabled)
printed its environment: `CLAUDE_CODE_SESSION_ATTENDED=0`,
`CLAUDE_CODE_ENTRYPOINT=remote_trigger`. An attended cloud session has `1` and
`remote_desktop`. The run's server record also says `origin:
scheduled_trigger`, which confirms the reading.

**Changed:**

- The plugin (now v1.2.0) sends both as `X-Claude-Attended` and
  `X-Claude-Entrypoint`, through `allowedEnvVars`: the same mechanism that
  already carries `X-Claude-Session`.
- `IngestServer` hides a run when either says unattended, remembers the
  session, and removes any tile it built. Missing or unsubstituted headers
  (older plugin, local sessions) fall back to the heuristics, unchanged.
- **Needs the plugin reinstalled** via the card route below. Until then the
  HUD behaves exactly as before.

The `permission_mode` lead from the earlier entry is dead: CR's cloud
scheduled tasks run in `auto`, the same as his own threads.

### ASSUMPTIONS I MADE

1. **Every scheduled run sets these two variables the same way.** Verified
   on one fresh-session run. A scheduled task bound to an existing session
   (`persist_session`) wakes a session that may have been attended, so it
   may still show. CR has at least one of those (the second-brain watchdog,
   currently disabled).
2. **Phone-started threads count as attended.** Not tested. If one goes
   missing, this is the first thing to check.

---

## CHANGED 2026-12-15 — routine filter stops leaking; Clear done button

CR: the grid is cluttered with recurring and scheduled tasks; show only
threads he started himself. `hideRoutines` was already on. It leaked for a
reason worse than the "payload-identical" note in PHASE1-REPORT:

**The filter was stateless, so even routines it caught built tiles.** Only a
run's first event (`UserPromptSubmit`) carries the prompt. The adapter
dropped that one event, then passed the run's `PreToolUse`, `PostToolUse`
and `Stop` one by one, and lazy tile creation built the tile from the first
of them. The old test checked a single event, so it never saw this.

**Changed:**

- **Sticky per run.** `IngestServer` remembers each session it recognised as
  a routine and drops every later event from it (bounded to 2,000 sessions,
  in memory). If an event slipped in ahead of the prompt, `main.ts` removes
  the tile it built, with its subagents. That is not clearing a DONE: a
  routine tile was never meant to exist.
- **Saved-prompt match.** `loadRoutines()` now reads each routine's
  `SKILL.md` (frontmatter stripped). A run whose first prompt matches that
  saved text, case and line breaks ignored, is a routine, even when the
  prompt never names its slug. Prompts under 40 characters are not matched.
- **Live routine list.** The folder is re-read at most once a minute, so a
  routine added while the HUD runs is recognised without a restart.
- **Clear done (N)** in the title bar (shipped 2026-12-07, commit `ee1dc8d`)
  clears every top-level DONE tile through `acknowledge`. Errors and live
  work stay. CR asked for it, reversing the 09-21 note below.

**A lead, not built:** in the one captured scheduled run (`2fbd1490`),
`permission_mode` was `default`; in all four hand-started cloud threads it
was `auto`. The scheduled run also fired no `SubagentStop`. One sample
each. If routines still leak, `permission_mode` on a `/home/claude` session
is the next signal to test — but it would hide any thread CR starts in an
ask-first mode, so it needs his answer first.

### ASSUMPTIONS I MADE

1. **A routine fires with its SKILL.md text as the prompt.** Inferred from
   the probe run, which arrived with the task's saved wording, not what CR
   typed. `// UNVERIFIED` in `hook-adapter.ts`. If false, the saved-prompt
   match catches nothing and only the slug match and the sticky fix help.
2. **The sticky memory may forget across a restart.** A routine mid-run when
   the HUD restarts can leave one tile. Rare; Clear done handles it.
3. **Tiles already on the grid from routines are not removed by this
   change.** The filter only acts on new events; Clear done clears the
   finished ones.

---

## IN PROGRESS 2026-10-28 — moved to the Mac Studio M5; address renamed `agent-hud`

CR replaced the Mac mini M4 with a Mac Studio M5 Ultra, using Migration
Assistant. Migration copied `~/.agent-hud/config.json`, so the HUD kept
announcing `Listening … on studio-minim4-pro.tailbc2fea.ts.net` — an address
whose machine was gone. Google public DNS returned NXDOMAIN for it, and a
cloud session's hooks logged `getaddrinfo ENOTFOUND`. Nothing checked.

**Changed:**

- **The address is named after the HUD, not the hardware.** The M5 is renamed
  `agent-hud` in the Tailscale admin page, so the address is
  `agent-hud.tailbc2fea.ts.net`. On the next machine swap, rename the new Mac
  `agent-hud` and the plugin keeps working: no rebuild, no reinstall.
- **The HUD now checks its own address** (`src/main/address.ts`). At start and
  every 5 minutes it compares the saved hostname with `tailscale status
  --json` → `Self.DNSName`. A mismatch, or Tailscale stopped/signed out,
  replaces the "Listening…" line with a plain warning and turns the dot off.
  If Tailscale can't be asked, it says nothing — never a false alarm.
- **`scripts/move-to-new-mac.sh`** does the whole move: checks the name,
  rebuilds, opens the port (`tailscale funnel --bg`), saves the address,
  **rotates the ingest key** (the old one was printed into a cloud session's
  log on 10-28), re-registers local hooks, installs the login item and
  helpers, restarts the HUD, checks public DNS, and builds the plugin with
  its hooks file on the clipboard.
- **No more hardcoded `/Users/chris.rubin`.** `launch-hud.sh` and `update.sh`
  read the project folder from `~/.agent-hud/project-root`; the login-item
  plist is a template the move script fills in.
- Local-hook registration moved out of `setup.sh` into
  `scripts/install-local-hooks.sh`, so the key can be rotated without a
  full setup.

**Still to do (needs CR's hands):** rename the machine, run the script,
reinstall the plugin by the card route, confirm a new Cowork thread lands.
Not yet confirmed on the M5.

## UNEXPLAINED 2026-09-22 — Cowork went silent for a day and came back on its own

Cowork stopped arriving around **14:23 local on 09-21** and was reporting
again by the evening of 09-22. **Nothing was done to fix it.** No plugin
reinstall, no tunnel change, no config edit. It recovered by itself.

Write that down rather than claiming a cause. On 09-08 a reinstall was
nearly credited with a recovery it had nothing to do with, and inventing an
explanation here would repeat that mistake with a different label.

**Ruled out, with evidence:**

| Suspect | Evidence it was not the cause |
|---|---|
| The clear-button change | Its two commits touch four files: `renderer.ts`, `styles.css`, `README.md`, `CURRENT-STATE.md`. Zero lines in `ingest/`, `engine/` or `main/`. |
| The HUD's ingest path | A local session was started as a test: `accepted` climbed, a blue tile appeared, went green, cleared. End to end, working. |
| The TLS certificate | Valid. Issued **Aug 28 2026**, expires **Nov 26 2026**, full chain verified to ISRG Root X2. |
| The ingest secret | `rejected: 0` throughout. Nothing was arriving to be refused. |
| Local hooks | Reported normally the whole time, before and after. |

**Not established, and still open:** why the public path failed while the
local one worked. A phone on cellular got `ERR_SSL_PROTOCOL_ERROR`; it was
never confirmed whether that phone had Tailscale active, which would have
invalidated the test. The failure was never reproduced from a machine that
could be interrogated, so its cause is unknown. If Cowork goes silent again,
**that is the first thing to establish** — see the public-path test below.

**Two wrong turns from this session, marked so they are not repeated:**

1. *"The certificate expired."* It had not. The timing fitted beautifully
   and the evidence said no. A well-shaped story is not a diagnosis.
2. *`tailscale funnel status` showing "Funnel on" means the public path
   works.* It does not. That command prints the **local configuration**,
   not reachability. It looked healthy through the entire outage.

**The test that actually exercises the public path.** An `openssl s_client`
run from the Mac connects to `100.x` over the tailnet and never touches the
internet, so it cannot see this failure. Force the public address:

```bash
HOST=$(node -e "console.log(require(require('os').homedir()+'/.agent-hud/config.json').tunnelHostname)")
IP=$(dig +short "$HOST" @1.1.1.1 | tail -1)
curl -sS -m 20 --resolve "$HOST:443:$IP" "https://$HOST/health"
```

Empty `$IP` means the name is not published publicly at all.

---

## CHANGED 2026-09-22 — one command to update, and a health check that stops lying

**`bash ~/.agent-hud/update.sh`** now does the whole update: switch to main,
pull, rebuild, reinstall the helper scripts, stop the old copy, start the new
one, run the check. It exists because the six-command sequence it replaces
failed twice this week in ways that looked exactly like a broken release —
a skipped rebuild runs the old `dist/`, and closing the window with **×**
instead of ⌘Q leaves the app holding port 43200 so the relaunch silently
does nothing. The build runs before the running app is touched, so a failed
build leaves the working HUD alone instead of leaving nothing.

**`check.sh` printed "Everything looks healthy" while the HUD had received
nothing for ninety minutes.** Its only freshness test was a 36-hour window
against the saved tiles, a threshold chosen because Cowork routines run
daily. That window cannot see an outage that began an hour ago, which is the
only kind an operator notices. It now reads the ingest counters — which live
in memory and reset with the app, so `accepted` is exactly "events since
this app started" — and says **NOT RECEIVING** when the app has been up over
twenty minutes having received nothing at all. Under twenty minutes it says
so plainly instead of crying wolf.

That false all-clear cost roughly an hour of this session. A status line that
says "healthy" when it means "I have not checked the right thing" is worse
than no status line, and brief §2.1 already forbids it.

### ASSUMPTIONS I MADE

1. **Cowork's recovery had an external cause.** Nothing on this Mac changed
   between silence and recovery. Unverifiable from here, and the most
   honest reading of "we did nothing and it came back".
2. **The phone test was valid** — i.e. that phone was genuinely off the
   tailnet. Never confirmed. If Tailscale was running on it, the one piece
   of evidence pointing at the public path is worthless and the outage has
   no supporting evidence at all beyond Cowork's silence.
3. **Twenty minutes is the right threshold** for `check.sh` to call a silent
   HUD broken. Long enough that a genuinely quiet morning does not trip it,
   short enough to catch a real outage in one check. A guess, tuned by hand,
   not measured.
4. **`update.sh` hard-codes `/Users/chris.rubin/code/agent-hud`.** Single
   operator, single machine — per brief §2. It fails with a plain message
   naming the path if the project moves.
5. **The macOS-specific parts of `update.sh` are unverified.** `lsof` on the
   listening port and Electron's response to `kill` cannot be exercised on
   Linux. The failure paths (missing project, failed build) were tested; the
   restart path was not.

---

## CHANGED 2026-09-21 — the clear button moved to the top edge of each tile

A weekend of scheduled tasks plus threads started from another machine left
the grid packed with finished tiles. The clear button was the last element in
each tile, so reaching it meant scrolling the grid tile by tile, and the
window could not be dragged tall enough to escape that.

The button now sits in a head row at the top of the tile, right-aligned
opposite the state word, and it is short: **Clear** on a finished thread,
**Dismiss** on an errored one. Position no longer depends on tile height,
subagent count, or how many tiles are stacked above it.

Side effect worth having: tiles are roughly 30px shorter without the
full-width footer bar, so more fit in the same window.

Not built, and deliberately: a **Clear all** control in the title bar. CR
judged it unnecessary, and per-tile clearing keeps `acknowledge` a decision
about one thread rather than a bulk action that could sweep away a `DONE`
he had not read. Say the word and it is about ten lines.

---

## RESOLVED 2026-09-08 — the same break, the same fix, but it took 13 hours to land

Cowork ingest stopped again and was restored by the card route a second
time. Two things are worth more than the outcome:

**The fix is not instant.** The plugin was installed via `create-cowork-plugin`
at roughly 23:00 UTC on 09-07. Threads sent immediately after produced
nothing — a full hour of checking showed zero arrivals. The first Cowork
event landed at **12:45 UTC on 09-08**, about thirteen hours later. It has
run normally since.

If the card install appears not to work, **wait overnight before concluding
anything**. Reinstalling in that window would have looked like the cause of
a recovery it had nothing to do with, and would have re-taught the wrong
lesson.

**A transient container failure impersonated a structural one.** Mid-diagnosis,
`curl` from inside a Cowork container returned an empty body with exit 0, and
later an `SSL_ERROR_SYSCALL`. That was read as egress interception or TLS
termination breaking Funnel, and a Cloudflare migration was floated. It was
none of those: the container's proxy port changed between attempts and the
session state shifted underneath. A later check got HTTP/2 200 on both
`/health` and a live POST to `/ingest/cowork`.

**The HUD's own `/health` counters are the authority, not a report from inside
a container.** `accepted`, `rejected` and `lastRemote` settle in one call what
a container's `curl` only guesses at:

- arrivals climbing with `lastRemote` a public IP — Cowork is reaching you
- `rejected` climbing — arriving, failing auth (wrong key)
- nothing moving at all — not arriving; the gap is upstream of the Mac

`lastRemote: "local"` while local sessions still report is the exact signature
of Cowork being down while everything else looks healthy.

**What this recurrence ruled out, with evidence:** not the address (Funnel
survived the reboot and answered from Anthropic's network); not the plugin
content (rebuilt, 14 events, current hostname and key); not auth (zero
rejections — nothing to reject); not the HUD (71 local events accepted in the
same window); not a display filter (`filtered: 0`). The only install on record
was `agent-hud-live@local-desktop-app-uploads` from 08-28 — the broken upload
route. The card install from 08-31 was simply gone.

---

## Working

| | |
|---|---|
| The HUD app | Running. `npm start` from the repo root, or `bash ~/.agent-hud/launch-hud.sh`. |
| Updating it | `bash ~/.agent-hud/update.sh` — the whole thing, one command. |
| Local Claude Code sessions | Reporting normally, with the app's generated names. |
| Cowork threads | Reporting again as of the evening of 09-22, after a day's silence nobody explained. See the 09-22 entry at the top. |
| Tiles already on the grid | Intact, including click-through where the thread has an app id. |
| Clearing a finished tile | **Clear**, top-right corner of the tile. **Dismiss** on an errored one. |
| Click-to-jump | Works: `claude://claude.ai/cowork/<cse_id>` opens the exact thread. |
| Ingest address | Tailscale Funnel; the hostname is `tunnelHostname` in `~/.agent-hud/config.json`. Cert valid to 26 Nov 2026. |
| Tests | 87 passing (`npm test`). |

## RESOLVED 2026-08-31 — install the plugin via `create-cowork-plugin`, not "Upload plugin"

Cowork ingest is working again. A thread using no tools — the exact case that had been silent for three days — arrived, went `WORKING → DONE`, and was clickable.

**The working install route:**

1. In a Cowork thread, ask the `cowork-plugin-management` plugin's **`create-cowork-plugin`** skill to build the plugin, giving it the exact `hooks/hooks.json` (generate with `bash scripts/make-plugin.sh`, then read the file out of the zip).
2. It returns a `.plugin` card. Click **Save plugin** on the card.
3. Start a new Cowork thread.

**The broken route: the desktop app's "Upload plugin".** Four uploads across an evening never delivered the plugin to a Cowork container. The synced manifest never listed it and `find ~/.claude/plugins -name hooks.json` inside a session returned nothing.

A Cowork session inspecting its own state judged these two routes to be "the same install path". They are not: after the card install, `agent-hud-live` appears in `~/.claude/plugins/synced/` alongside the four marketplace plugins, where four uploads had failed to put it.

**Unexplained, and worth remembering:** the uploaded plugin *did* work on 2026-08-28 for about fifteen minutes — five Cowork sessions fired its hooks. So the upload path is not simply non-functional; it is unreliable. Prefer the card route.

Kept below for the record: what the failure looked like and what was ruled out.

## The failure, 2026-08-28 to 2026-08-31 (resolved, see above)

**New Cowork threads were not reaching the HUD.** Started at roughly 20:00 UTC, after four plugin installs in an hour.

What was ruled out, with evidence:

- **Not the address.** Fetched successfully from Anthropic's own network at 20:35 UTC.
- **Not the plugin file.** The shipped zip is 14 events, http-only, one entry each, structurally identical to the version that worked.
- **Not a stale broken version.** Under the broken 1.3.0, tool events still arrived; a tool-using thread now produces nothing either.
- **Not auth.** Zero rejections. Nothing is arriving to reject.
- **Not the HUD.** 110 events accepted from local sessions in the same period.

**CAUSE FOUND (2026-08-31).** The plugin is not being delivered to Cowork sessions at all. A session was asked to inspect its own filesystem and reported:

```
~/.claude/plugins/   →  one subfolder, `synced`, and nothing else
find ~/.claude/plugins -name hooks.json  →  no results
```

No plugin with a hooks config exists in the session. Nothing in this repo can fix that: the plugin file is valid, the address is reachable, and the app reports it installed and enabled. Delivery is failing upstream.

**Narrowed further, same day.** Plugin sync itself is healthy: four marketplace plugins (`cowork-plugin-management`, `dropbox`, `marketing`, `sales`) arrive intact. The uploaded plugin is simply not among them.

`manifest.json` in that directory lists only those four, each with `"marketplaceName": "knowledge-work-plugins"`. Its `lastUpdated` is **2026-08-28T06:35Z** — roughly twelve hours *before* the plugin was first uploaded — and it has not refreshed since. The synced catalog has never contained any version of it.

**The contradiction, stated honestly:** on 2026-08-28 the plugin demonstrably ran inside five Cowork sessions, carrying a header substituted from `${CLAUDE_CODE_REMOTE_SESSION_ID}` — impossible unless it was present in the session. So uploaded plugins reached containers by some path other than this catalog, and that path has stopped. That path is not observable from this machine.

Full write-up for Anthropic, with evidence and a reproduction: [`SUPPORT-REPORT.md`](SUPPORT-REPORT.md).

**Do not keep reinstalling.** Four reinstalls in one evening produced no change, and the diagnostic above explains why. This is a support question for Anthropic, not a build problem.

## If it breaks again, in order

**Before any of this, run `bash ~/.agent-hud/check.sh` and believe the
`Since it started` line, not the three above it.** It separates "nothing is
arriving" from "nothing has been sent", which is the distinction that cost
an hour on 09-21. Then establish which half is broken before touching
anything:

- **Local sessions arriving, Cowork silent** → the public path. Run the
  public-path test in the 09-22 entry at the top of this file. Note that
  `tailscale funnel status` will look healthy either way; it prints local
  configuration, not reachability.
- **Nothing arriving at all** → the HUD or the hooks on this Mac, not
  Cowork. Start a terminal Claude Code session and watch `accepted`.

Only once the public path is confirmed open does the plugin become the
suspect:

0. **Reinstall via the `create-cowork-plugin` card route above.** That is what fixed it. Do not use "Upload plugin".
1. **Check whether plugin sync has recovered** — ask a Cowork session to run `find ~/.claude/plugins -name hooks.json`. If it finds one, the plugin is being delivered again and threads should flow.
2. **If it is still empty, do not reinstall.** That was tried four times to no effect, and the session's own filesystem shows why. Raise it with Anthropic support: a personal plugin, uploaded via the desktop app, shows as installed and enabled but is not delivered to Cowork sessions.
3. **Check the address only if the above recovers and threads still do not arrive.** The hostname is baked into the plugin at build time; confirm with `tailscale funnel status` and rebuild if it differs.

**Waiting did not help.** The "it will probably settle" prediction was wrong: three days passed with no change.

## A wrong conclusion, corrected 2026-08-31

This document previously stated that attaching a `command` hook to an event that already has an http hook **suppresses `Stop`**, and the title feature was disabled because of it.

**That was false, and the cause was a bug in the test, not the plugin.** The test listener truncated request bodies at 400 bytes. A `Stop` payload is larger than that (it carries `last_assistant_message`, `background_tasks`, `session_crons`), so it failed to parse and was counted as a missing event.

Re-run with truncation removed, three variants were compared:

| Variant | UserPromptSubmit | Stop | SessionEnd | ThreadTitle |
|---|---|---|---|---|
| http hooks only | yes | yes | yes | — |
| command hook as a separate entry | yes | yes | yes | yes |
| command hook inside the same entry | yes | yes | yes | yes |

**The command hook suppresses nothing.** Either attachment style works. The title feature is re-enabled (`ENABLE_TITLE_HOOK = True`).

The real cause of the outage was always plugin delivery — the upload path failing — which is resolved above.

**Lesson:** an instrument that quietly discards data will manufacture a plausible bug. The truncation was added for readable logs and cost a working feature plus an evening.

## Thread naming — the open item

CR's requirement: tiles should show the name the Claude app's sidebar shows, not the text of a prompt.

- **Local sessions: solved.** Claude Code writes an `ai-title` record into each transcript; the HUD reads it directly.
- **Cowork sessions: not achievable by this route. Settled 2026-08-31 with a direct measurement.**

Inside a live Cowork session, with the correct plugin installed:

```
grep -o '"type": *"command"' …/agent-hud-live/hooks/hooks.json | wc -l   →  2
grep -c '"ai-title"' ~/.claude/projects/*/*.jsonl                        →  0
```

The plugin and its title hook are present and correct. **Cowork transcripts contain no `ai-title` records whatsoever.** The generated name is produced server-side by claude.ai and rendered in the sidebar; it is never written into the container. The hook was reading a file that never contains the answer.

This invalidates the assumption the whole approach rested on — that Cowork transcripts resemble local ones. Local Claude Code writes `ai-title`; the Cowork runtime does not.

**RESOLVED — CR chose local generation (2026-08-31).**

Title precedence, strongest first:

1. **The app's own name** — read from the transcript's `ai-title` record. Local sessions only; Cowork transcripts have none.
2. **A generated label** — the HUD asks Haiku to title the first prompt. One call per thread ever, two at a time, 30s timeout, every failure leaves the previous title untouched. Runs behind ingest so it can never delay a hook.
3. **The first prompt**, truncated.
4. **A fallback** — the folder name locally, `Claude thread` for Cowork.

A generated label can never displace a real name; a real name arriving later replaces a generated one. Restored threads are titled at startup, since titling is otherwise only triggered by incoming events.

The instruction is written defensively: an early version answered the prompt instead of labelling it ("Run `echo hud-live`…" → "It worked"). It now states the message is data to summarise. A direct injection attempt titles as "Prompt injection attempt ignored".

**These names do not match the sidebar word for word** and cannot: the sidebar's names exist only on Anthropic's servers. This names threads the same *way* the app does.

---

## Two findings worth keeping

**Claude Code blocks HTTP hooks to private or link-local addresses.** Verbatim: `HTTP hook blocked: … resolves to 100.80.121.82 (private/link-local address). Loopback (127.0.0.1, ::1) is allowed for local dev.` Tailscale addresses are in a private range, so *on this Mac* the tunnel hostname is refused; from Anthropic's cloud it resolves publicly and is allowed. Local sessions must use loopback, which they do.

**`allowedEnvVars` substitutes into headers, not into the URL.** Verified live. That is what carries `CLAUDE_CODE_REMOTE_SESSION_ID` out of a Cowork session and makes click-through possible.

---

## A note on method, for whoever picks this up

Four conclusions in `PHASE0-FINDINGS.md` were later overturned, two of them false negatives on the operator's primary use case. All four came from the same habit: **treating an unsuccessful search as proof of absence, and writing it up with more confidence than the evidence carried.**

Tonight added the mirror-image error: **treating partial verification as confirmation.** The title hook was reported working because it fired — without checking whether the existing hooks still did. Click-through was recorded as verified because CR said it worked — without asking where he landed.

Both directions have the same fix, and it is cheap: state what was actually checked, and ask the one more question that distinguishes "it did something" from "it did the right thing."
