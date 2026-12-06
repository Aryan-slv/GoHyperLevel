# German text left in the UI

## Status 2026-12-05 (branch `feat/english-ui`, not deployed)

The tables below list the 2026-11-30 findings (line counts are from then). Rows ticked on 2026-12-06 showed no German in the screen crawl of 2026-12-05 (107 pages, up to the tabs the crawl opens, local demo data, German content language) and in a word-by-word comparison of that crawl. Pop-ups, dialogs, record pages and editors are not covered by a tick. Every row is ticked as of 2026-12-06.

**Agency and Settings (2026-12-06):** every tab was opened by address with server texts in English, including the dialogs behind the “New / Add / Edit / Set up” buttons (`node scripts/german-crawl.mjs --only …`). Not covered: other dialogs, filled states that need connected services, and record pages.

| Done since then | Commit | How it was checked |
|---|---|---|
| App screens | `8992ef1`, `de0d8ae` | Screen crawl of 107 pages; five more texts found by word comparison fixed afterwards |
| Booking, forms, invoice and quote pages, booking mails, follow-up defaults | `8992ef1` | `tests/public-english.test.ts` |
| Default currency, invoice and quote PDFs | `6706356` | Same test, sample PDFs read |
| Invoice and contract mails, quote signing, preference and unsubscribe pages | `d43e54b` | Same test |
| Surveys, review requests, member portal (sign-in, course, lesson, appointments, files, community profile) | `25d9613` | Same test |
| AI model replies, phone-call speech and voices | `7004cff` | `tests/english-ai.test.ts`; not tried with a live model or call |
| Team notification mails and push | `7b5ff0b` | Sample texts in `tests/english-ai.test.ts`; not every notification is triggered |
| Suggested replies, call entries, system mails | `de0d8ae` | `tests/english-ai.test.ts` |
| Conversations: the app's own saved German messages and list previews | `33af0a8`, `020a1e7` | Same test and a read-only run over local data; not checked on screen |

**Still open:** community groups, quizzes, certificates, helpdesk and project portals; templates, tutorials, help, legal texts, demo data; a new screen and pop-up crawl; a check that stops German returning; records already saved in German in the database (demo campaigns, workflow texts, customer messages and typed replies stay as stored).

Customer pages, mails and calls are English by default; `PGHL_CONTENT_LANG=de` switches back to German.

Checked 2026-11-30 on the local copy (`localhost:4799`, test data, Chrome translate off). Numbers are German lines seen on screen.

**What was checked:** each page as it opens, plus up to 8 tabs on it.
**Not checked:** pop-ups and dialogs, record detail pages, editors/builders, empty-vs-filled states, table and card contents, guided tours, e-mails and public pages. So these numbers are minimums, and "none seen" is not proof a page is fully English.

## Fix list

Tick a row when the page and its tabs are English.

### Daily use
| Done | Page | German lines | Where (tab: lines) |
|---|---|---|---|
| [x] | Calls | 25 | all five tabs now English; dialogs unchecked |
| [x] | Calendar | 2 | Routing forms tab now English |
| [x] | Companies | 2 | opening view now English |
| [x] | Objects | 3 | opening view now English |
| [x] | Sales | 36 | Quotas 4, Access & teams 3, Duplicates (mostly test names) |
| [x] | Project | 8 | page |
| [x] | Boards | 11 | page, Templates 1 |
| [x] | Workspace | 14 | page |
| [x] | Properties (custom fields) | 7 | opening view now English; check Deals tab |

### Service and marketing
| Done | Page | German lines | Where |
|---|---|---|---|
| [x] | Knowledge base | 5 | page |
| [x] | Surveys | 9 | page, NPS 2 |
| [x] | Campaigns | 97 | Deliverability 7; Template gallery is mostly built-in template content |
| [x] | Video studio | 3 | page |
| [x] | AI studio (KI-Studio) | 6 | page, Own providers 3 |
| [x] | Attribution | 32 | Ads CPL & ROAS 3, Tracking & ad accounts 41 |
| [x] | Ads | 24 | Audiences 4, Lead forms 3, Rules 4, Connections 13 |
| [x] | Lead scoring | 2 | page |
| [x] | Webinars | 3 | page |
| [x] | Comment-to-DM | 10 | page |
| [x] | Canvas | 4 | page |
| [x] | Quizzes & certificates | 14 | Tasks 4, Review 2, Certificates 6 |
| [x] | Community | 7 | page, Reports 1, Settings 4 |

### Revenue and back office
| Done | Page | German lines | Where |
|---|---|---|---|
| [x] | Contracts | 4 | page, Templates 2 |
| [x] | Payment plans | 11 | page, Plans 3 |
| [x] | Dunning | 44 | Invoices 8, Subscriptions 3, Settings 31 |
| [x] | SEPA | 41 | Collection 11, Runs 3, Transfers 6, Settings 22 |
| [x] | Affiliates | 6 | Programs, Commissions, Payouts |
| [x] | Reviews | 4 | page |
| [x] | Profit calculator | 60 | Levers 1, Forecast 1, Per customer 7, Taxes 3 |
| [x] | Accounting | 3 | page |
| [x] | Inventory | 15 | Orders, Stock count, Rating, Locations, Settings 8 |
| [x] | People (HR) | 17 | Absences, Working time, Checklists, Holidays 5, Settings 8 |

### AI, apps and system
| Done | Page | German lines | Where |
|---|---|---|---|
| [x] | AI agents | 40 | Templates 6, Models 45 (opening tab is done) |
| [x] | Workshop | 59 | My plugins 10, Policies 45, Features 4 |
| [x] | Apps | 106 | Composio 3, Direct connections 42, Accounting 5, Nango 2, MCP servers 19 |
| [x] | Switch over (moving assistant) | 23 | page |
| [x] | Academy | 5 | page |
| [x] | Trash | 7 | page |
| [x] | Feedback | 6 | page |
| [x] | Wishes | 8 | page, Roadmap 4 |

### Agency
Every Agency tab shows the same German header text and "Fehler & Wünsche".

| Done | Tab | German lines |
|---|---|---|
| [x] | Projects (and Deals, Tasks sub-views) | 4 (more in sub-views) |
| [x] | Customers | 2 |
| [x] | SaaS | 7 |
| [x] | Snapshots | 6 |
| [x] | Domains | 5 |
| [x] | White label | 2 |
| [x] | System | 5 |

### Settings
| Done | Tab | German lines |
|---|---|---|
| [x] | Appearance | 35 |
| [x] | AI providers | 33 |
| [x] | Switch over | 23 |
| [x] | Telephony | 12 |
| [x] | Knowledge memory | 11 |
| [x] | Stripe | 5 |
| [x] | AI assistant | 5 |
| [x] | Invoices | 3 |
| [x] | Consent | 3 |
| [x] | Voice | 2 |
| [x] | Channels, More channels, Reviews, AI tools, Team inbox, API, My account | 1 each |

## None seen on the opening view
Dashboard, Reports, Conversations, Phone, Contacts, Opportunities, Tasks (only test data), Project planning, Time tracking, Wiki, Office, Team chat, Tickets, Workflows, Social, Funnels, AI Studio, Forms, Courses, Invoices, Products, Shop, Gift cards, Profitability, Marketplace, Focus.
Settings: Company, Email & SMS, Email deliverability, Live chat, Helpdesk, Fields & tags, Custom values, Import.

## How to work through it
Follow `docs/translating.md`: add the page's files to a namespace, wrap texts in `t()`, translate, then `npm run i18n:check` until clean.
Known to stay German unless handled separately (see the guide, "Still German"): texts the server stores or sends, starter templates, default names, guided tours, public pages and e-mails.

- [x] API reference (`/api/docs.html`, `/api/openapi.json`): English on an English install (`server/i18n/api-docs-en.ts`, `tests/english-api-docs.test.ts`). It is outside `/app/`, so the screen crawl does not open it.

- [x] Public pages: not-found, payment, subscription, support portal, signing, forms, shop, booking and Android download texts are English on an English install (`server/i18n/public-en.pages.ts`). Legal texts (Impressum, privacy policy, DPA, record of processing, withdrawal notice, the vendor's terms and DPA) are English on an English install – translated drafts of German-law texts, so they need a lawyer for the US. Not covered: the accessibility statement, the vendor sign-up pages (`/cloud`), community and course pages beyond what is listed there.

- [x] Built-in templates, English on an English install (`server/i18n/localize-en.ts`, `templates-en.ts`): email gallery (all categories), email starters, workflow recipes, form templates, board starters, project templates, KPI/chart presets, date ranges, wiki page templates, report dashboard templates, AI provider notes, MCP presets and profit-calculator presets, website and funnel templates (all 23), the HQ template (prices in the install's currency, no German VAT; the cloud → HQ bridge finds the English pipeline and options too). The Academy's practice company is created in English on an English install ("(Practice)", matching the tours). Community and course texts not covered before (automation triggers and actions, member portal, join and import messages, live calls, challenges, notifications, install hints, course AI prompt) are English too; the rest was already translated through the error and public-page dictionaries.
- [x] Tutorials and help: 97% of the tour and handbook texts already had English (checked by script); what is left are search keywords and the practice-company names above.
- [x] Workflow catalogue (`/api/workflow-catalog`): action and trigger names, summaries, docs, field hints, categories and expression-function help are English on an English install (`localize` in `server/modules/wfx-tools.ts`, texts in `templates-en.ts`, `tests/wfx-english.test.ts`). Agent and canvas templates too (`tests/english-boards.test.ts`). The e-invoice check messages are in `server/i18n/einvoice-en.ts`; the Leitweg-ID field and the XRechnung/ZUGFeRD buttons are hidden on English UIs.
