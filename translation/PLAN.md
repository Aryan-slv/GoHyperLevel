# Plan: the whole UI in English

## Files
| File | What it holds |
|---|---|
| `german-pages.csv` | one row per menu page: German lines before (first check) and after (2026-11-30, now), status, phase |
| `german-strings.csv` | one row per UI text: German (before), English (after); empty = still to do |

Open them in Excel or Google Sheets.

## Where it stands
- 63 pages: 27 show no German, 6 are partly done, 29 are to do, 1 (Tasks) only shows German test data.
- Texts in the source: about 11,000 have English, about 6,500 do not. Not all of the 6,500 reach the screen.
- Checked per page: opening view and up to 8 tabs. **Not checked: pop-ups, dialogs, detail pages, editors, guided tours.** "No German seen" is not a guarantee.

## Phases
| # | Pages | German lines on screen | Texts to do |
|---|---|---|---|
| 1 | Settings tabs | 21 on the sampled tabs (see `GERMAN-AUDIT.md` for the rest) | ~700 |
| 2 | Boards, Workspace, Project, Sales, Canvas, Custom fields | ~60 | ~550 |
| 3 | Knowledge base, Surveys, Campaigns, Video/AI studio, Attribution, Ads, Lead scoring, Webinars, Comment to DM | ~190 | ~1,300 |
| 4 | Quizzes, Community, Contracts, Payment plans, Dunning, SEPA, Affiliates, Profit calculator, Reviews | ~150 | ~1,600 |
| 5 | Accounting, Inventory, People, AI agents, Workshop, Apps, Switch over, Academy, Trash | ~275 | ~1,650 |
| 6 | Pop-ups, detail pages and editors of every page, including those marked "none seen" | unknown | rest |
| 7 | Server texts (activity lines, errors, default and template names), guided tours | unknown | unknown |

## Per phase
1. Follow `docs/translating.md`: wrap texts in `t()`, add English to the catalog.
2. Rewrite by hand the sentences split around names or links (the automatic rewrite skips them).
3. `npm run typecheck`, `npm run i18n:check`, `npm run build`, related tests (the first download is at its size limit, so no new namespaces).
4. Open every page, tab and pop-up of the phase in Chrome; update both CSV files.
5. Commit. Push only after the deployment problem is solved.

## Done means
No German on the page, its tabs, pop-ups and detail views; no "to do" rows for its files in `german-strings.csv`; `npm run i18n:check` clean for the namespace.
