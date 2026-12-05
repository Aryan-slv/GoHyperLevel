# Fix plan: (A) calls that don't end or ring again, (B) English everywhere

Draft, 5 December 2026. Based on agy's Phase 0 report, the code on `test-dev` (`8bbec72`), and the local call records.
Nothing here is implemented yet.

## Before anything: state of the repository

- `test-dev` equals `origin/test-dev`, so all Telnyx phases (including Phases 10 and 11, which were "later" in the
  Release 1 condition) are pushed. Pushing `test-dev` deploys production. The live site was not checked.
- The plan said: no production outgoing calls until the declined-call problem is solved. It is not solved.
- Rule for both parts: work on a new branch; push only with the owner's approval.

---

# Part A – call state and re-ringing

## A1. What the evidence shows

Local records, 4 December (times UTC, numbers omitted):

| Observation | Source | Meaning |
|---|---|---|
| Unanswered outgoing calls (12:50, 15:42): one `agent` leg, one `customer` leg, ended after 22–23 s as `no-answer` | `calls`, `telnyx_call_legs` | The CRM dialled once and did receive the end. |
| agy S8: one `POST /v2/calls`; mobile abroad declined; far carrier sent SIP `480`; Telnyx rang again inside the same call until the 30 s timeout | agy's report | **Provider / carrier.** Our server gets no event at the moment of the decline. |
| 15:42:59 incoming: browser leg ended after 5 s (declined), the forward mobile kept ringing another 24 s | leg times | **Our logic.** Decline only drops the browser. |
| New incoming call from the same caller 1 s after one ended (12:49) and 2 s after another (15:43) | `calls` | Looks like the carrier offering the call again. **Not proven**: event contents are not stored. |
| No call is left open at the moment | `calls` | Stuck calls were not seen locally; nothing would repair one either. |

## A2. Causes in our code (read on `8bbec72`)

| # | Cause | Where | Effect |
|---|---|---|---|
| C1 | `rejectIncoming` and `ignoreIncoming` do the same thing: hang up the browser leg only. There is no "decline the call". | `web/src/pages/Phone.tsx` | Caller keeps ringing (forward numbers), then gets voicemail. |
| C2 | `cancelOtherLegs` sends `hangup` to **every** leg, including an unanswered incoming caller leg. agy proved (S3) that `hangup` there makes the carrier offer the call again; `reject` does not. Reached from `POST /api/phone/telnyx/hangup`. The voicemail fallback also falls back to `hangup`. | `server/modules/telnyx-voice.ts` | Caller is rung again a few seconds after we end the call. |
| C3 | Telnyx command errors are swallowed (`.catch(() => undefined)`) and the call is then marked ended. | same | CRM says ended while the phone is still live. |
| C4 | A webhook is recorded as handled **before** it is processed; processing runs from an in-memory queue and only logs a warning on error. A retry is then ignored as duplicate. | webhook route, same file | A failed or interrupted `call.hangup` is lost for good. |
| C5 | No watchdog: nothing asks Telnyx whether an old open call is still alive. If the dial request fails, the parked browser call just waits. | same | "System does not recognise the end." |
| C6 | The screen follows only the browser SDK. The server's call state is not read back. | `Phone.tsx` | Screen and call log can disagree. |
| C7 | Only event id and type are stored; no `hangup_cause`, `sip_hangup_cause`, `hangup_source`. | `telnyx_webhook_events` | Neither side can be proven afterwards. |

## A3. Steps

**A-0 Evidence first (small).** Store per event: payload (phone numbers masked in logs), `occurred_at`, `call_session_id`,
causes, `processed_at`, error. Log every command we send with its HTTP result. Add a "call timeline" view or script that
prints one call: events, commands, SDK states (`cause`, `sipCode`, `sipReason`). Keep 30 days.
*Done when:* one call can be explained line by line.

**A-1 One way to end a leg.** A single `endLeg()`: unanswered incoming caller leg → `reject` (`USER_BUSY`); everything
else → `hangup`. Every path uses it (C2). No fallback from `reject` to `hangup`.

**A-2 Decline and Ignore are different buttons.**
Decline → server rejects the caller leg and cancels all ringing legs; final status `declined`.
Ignore → only this browser stops; others keep ringing. (C1)
*Owner decides:* should Decline send "busy" (recommended) or go to voicemail?

**A-3 Never lose an event.** Mark `processed_at` only after success; retry unprocessed events on a timer and after a
restart; steps stay idempotent (`command_id`, state checks). (C4)

**A-4 Commands that fail are visible.** Retry network errors and 5xx three times with backoff, same `command_id`.
"Call already ended" counts as success. Otherwise keep the call in `ending`, show the error, let the watchdog finish. (C3)

**A-5 Watchdog and time limits.** Every 15 s, for open calls older than ring time + 15 s without an answer, or answered
calls silent for too long: ask Telnyx whether each leg is alive (confirm the endpoint first) and finalise. Dial failed →
end the parked leg at once and show the reason. (C5)

**A-6 Screen follows the server.** While a call is shown, the browser reads the server state (by intent id or call id)
or receives it as an event. Server says ended → close the call card and hang up the SDK leg. Show "Ringing", "Declined",
"No answer", "Busy" distinctly. (C6)

**A-7 The provider part (cannot be fixed by our code alone).**
- Owner emails Telnyx support with the call session id from agy's report: stop route failover on `480`.
- Test the same decline to a **US** number (the real market) and to the foreign mobile; compare causes with A-0.
- Keep ring time short (20–25 s). Do **not** add any automatic redial.
- If US numbers behave and the foreign carrier does not, record it as a carrier limitation.

## A4. Tests

Replay tests (fake Telnyx): decline incoming with and without forward numbers; Ignore with two phones; hang up from the
CRM before and after answer; `reject` used on an unanswered caller leg; hang-up command fails then succeeds; processing
throws on `call.hangup` and the retry finalises; missing `call.hangup` repaired by the watchdog; duplicate and
out-of-order events; exactly one `POST /v2/calls` per click.

Live matrix, each with the A-0 timeline saved: outgoing no answer / declined / busy / answered, to a US and a foreign
number; incoming declined / ignored / unanswered / answered; hang up from each side.

**Done when:** a decline ends the call once on a US number, no case leaves the screen or log disagreeing with Telnyx,
and the foreign-number behaviour is explained with its timeline.

---

# Part B – no German anywhere in the interface

## B1. Why German keeps coming back

- `npm run i18n:check` reports "every declared namespace is complete" while German is still visible: it only checks
  files listed as complete. Server texts, long content and stored data are outside it.
- `auto-en.ts` translates on screen only **exact** matches from a hand-built list.
- Rough size (script reading the source, **upper bound**: it includes German sources that already have an English
  version): web about 4,000 distinct German-looking strings outside `t()` (320,000 characters, 423 files, mostly academy
  and handbook content); server about 13,700 (1.1 million characters, 856 files, including templates, demo data, legal
  texts and sources of existing translations). The real visible gap is measured in step B-1.

So the fix is a **loop that finds German by itself and fails until there is none**, not more screenshots.

## B2. Scope

| Included | Needs an owner decision |
|---|---|
| Pages, tabs, menus, dropdowns, tooltips, dialogs, confirm boxes, toasts, validation and empty states | Stored data already in the database (custom fields, workflow and pipeline names, old call messages): rewrite after a backup, or leave |
| Server errors, notifications, activity texts, e-mails, PDFs, exports | Demo data and German templates (website, form, legal): translate, or hide for English sub-accounts |
| Academy, handbook, tours, assistant texts and AI default language, spoken call prompts | German legal texts and German-only features (DATEV, German tax): hide rather than translate |
| Dates, numbers and currency shown in US form for English | |

Text that people typed or imported is never translated automatically.

## B3. Steps

**B-1 Find (no Claude tokens).**
1. *Source scan:* TypeScript-based extraction of every German literal in `web/src` and `server`, minus everything already
   translated (catalogs, `auto-en.dict.ts`, `server/i18n/*-en.ts`) → one de-duplicated list with file locations.
2. *Screen crawl:* Playwright against a **separate copy** with demo data and all sending, calling and paid services off.
   For every route: open every tab, menu, dropdown, dialog and tooltip; submit empty forms to trigger validation;
   never confirm delete / send / buy. Collect visible text, `title`, `placeholder`, `aria-label`, `alert`/`confirm`
   texts, toasts, and API error messages. Detect German with a word list plus a language detector.
3. *Passive collector:* a development switch in `auto-en.ts` records any untranslated German shown during normal use,
   so rare states the crawler misses are caught without screenshots.
Output: a report (string, page, how to reach it, file).

**B-2 Translate in batches (offline).**
Argos Translate / OPUS-MT on this PC (Python 3.12 is installed; model download needs the owner's OK). Protect
placeholders, HTML and brand names; apply a glossary (Kontakt → Contact, Verkaufschance → Opportunity, Unterkonto →
Sub-account, …); translate each unique string once and cache it. Claude only writes the glossary, checks the short,
prominent texts (buttons, menus, errors) and a sample of the long ones. DeepL is the alternative if quality is not good
enough (owner's key; only source texts of this public project are sent, never customer data).

**B-3 Put translations where they belong.**
Generate catalog files (`web/src/i18n/en/*`, `server/i18n/*-en.ts`); `auto-en.dict.ts` only for what cannot be reached
that way. Do not rewrite application logic. Watch for places where code compares German strings (statuses, labels,
tests such as the "widerrufen" case): translate only what is displayed.
Long content (academy, handbook, templates) uses English content files like the existing `*.en.ts`.

**B-4 Close the loop.** Run scan and crawl again → translate the rest → repeat until the report is empty.

**B-5 Keep it fixed.** Extend `i18n:check` so every file is checked (no silent "incomplete" namespaces); add the crawl
as a command; both must pass before a push. After upstream updates, only new strings are translated (cache).

## B4. Order and done-when

1. B-1 on the current code → **the owner sees the real number** and settles the decisions in B2.
2. Core CRM screens (contacts, conversations, opportunities, calls, settings) → B-2 to B-4.
3. Everything else, then long content and templates.
4. B-5.

**Done when:** a full crawl of every reachable route and dialog reports no German outside an agreed exception list
(user-entered data, brand names, items the owner chose to leave), and a week of normal use adds nothing to the passive
collector. A crawler cannot prove that no rare state exists; the collector covers that gap.

---

## Suggested order

1. Owner: email Telnyx; decide whether outgoing calls stay enabled in production meanwhile.
2. A-0, A-1, A-2 (small, directly address the complaints), then A-3 to A-6 and the live matrix.
3. B-1 can run at the same time (it only reads); B-2 onwards after the owner's decisions. Do not let two agents edit
   `Phone.tsx` or `telnyx-voice.ts` at once.

## Needs from the owner

1. Decline = busy, or voicemail?
2. Disable outgoing Telnyx calls in production until A is done?
3. Stored German data and German templates: translate, hide or leave?
4. OK to download a Playwright browser and an offline translation model?
5. Who builds: agy or Claude?
