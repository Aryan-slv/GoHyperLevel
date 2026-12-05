# German text left in the UI

## Status 2026-12-05 (branch `feat/english-ui`, not deployed)

**The tables below are the 2026-11-30 check and their ticks have not been updated since.** A row gets ticked only after the page is checked again on screen.

| Done since then | Commit | How it was checked |
|---|---|---|
| App screens | `8992ef1` | Screen crawl showed no German on 107 pages; about 250 texts translated afterwards are not re-crawled |
| Booking, forms, invoice and quote pages, booking mails, follow-up defaults | `8992ef1` | `tests/public-english.test.ts` |
| Default currency, invoice and quote PDFs | `6706356` | Same test, sample PDFs read |
| Invoice and contract mails, quote signing, preference and unsubscribe pages | `d43e54b` | Same test |
| Surveys, review requests, member portal (sign-in, course, lesson, appointments, files, community profile) | `25d9613` | Same test |
| AI model replies, phone-call speech and voices | `7004cff` | `tests/english-ai.test.ts`; not tried with a live model or call |
| Team notification mails and push | `7b5ff0b` | Sample texts in `tests/english-ai.test.ts`; not every notification is triggered |

**Still open:** community groups, quizzes, certificates, helpdesk and project portals; templates, tutorials, help, legal texts, demo data; a new screen and pop-up crawl; a check that stops German returning; records already saved in German in the database.

Customer pages, mails and calls are English only with `PGHL_CONTENT_LANG=en`.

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
| [ ] | Sales | 36 | Quotas 4, Access & teams 3, Duplicates (mostly test names) |
| [ ] | Project | 8 | page |
| [ ] | Boards | 11 | page, Templates 1 |
| [ ] | Workspace | 14 | page |
| [x] | Properties (custom fields) | 7 | opening view now English; check Deals tab |

### Service and marketing
| Done | Page | German lines | Where |
|---|---|---|---|
| [ ] | Knowledge base | 5 | page |
| [ ] | Surveys | 9 | page, NPS 2 |
| [ ] | Campaigns | 97 | Deliverability 7; Template gallery is mostly built-in template content |
| [ ] | Video studio | 3 | page |
| [ ] | AI studio (KI-Studio) | 6 | page, Own providers 3 |
| [ ] | Attribution | 32 | Ads CPL & ROAS 3, Tracking & ad accounts 41 |
| [ ] | Ads | 24 | Audiences 4, Lead forms 3, Rules 4, Connections 13 |
| [ ] | Lead scoring | 2 | page |
| [ ] | Webinars | 3 | page |
| [ ] | Comment-to-DM | 10 | page |
| [ ] | Canvas | 4 | page |
| [ ] | Quizzes & certificates | 14 | Tasks 4, Review 2, Certificates 6 |
| [ ] | Community | 7 | page, Reports 1, Settings 4 |

### Revenue and back office
| Done | Page | German lines | Where |
|---|---|---|---|
| [ ] | Contracts | 4 | page, Templates 2 |
| [ ] | Payment plans | 11 | page, Plans 3 |
| [ ] | Dunning | 44 | Invoices 8, Subscriptions 3, Settings 31 |
| [ ] | SEPA | 41 | Collection 11, Runs 3, Transfers 6, Settings 22 |
| [ ] | Affiliates | 6 | Programs, Commissions, Payouts |
| [ ] | Reviews | 4 | page |
| [ ] | Profit calculator | 60 | Levers 1, Forecast 1, Per customer 7, Taxes 3 |
| [ ] | Accounting | 3 | page |
| [ ] | Inventory | 15 | Orders, Stock count, Rating, Locations, Settings 8 |
| [ ] | People (HR) | 17 | Absences, Working time, Checklists, Holidays 5, Settings 8 |

### AI, apps and system
| Done | Page | German lines | Where |
|---|---|---|---|
| [ ] | AI agents | 40 | Templates 6, Models 45 (opening tab is done) |
| [ ] | Workshop | 59 | My plugins 10, Policies 45, Features 4 |
| [ ] | Apps | 106 | Composio 3, Direct connections 42, Accounting 5, Nango 2, MCP servers 19 |
| [ ] | Switch over (moving assistant) | 23 | page |
| [ ] | Academy | 5 | page |
| [ ] | Trash | 7 | page |
| [ ] | Feedback | 6 | page |
| [ ] | Wishes | 8 | page, Roadmap 4 |

### Agency
Every Agency tab shows the same German header text and "Fehler & Wünsche".

| Done | Tab | German lines |
|---|---|---|
| [ ] | Projects (and Deals, Tasks sub-views) | 4 (more in sub-views) |
| [ ] | Customers | 2 |
| [ ] | SaaS | 7 |
| [ ] | Snapshots | 6 |
| [ ] | Domains | 5 |
| [ ] | White label | 2 |
| [ ] | System | 5 |

### Settings
| Done | Tab | German lines |
|---|---|---|
| [ ] | Appearance | 35 |
| [ ] | AI providers | 33 |
| [ ] | Switch over | 23 |
| [ ] | Telephony | 12 |
| [ ] | Knowledge memory | 11 |
| [ ] | Stripe | 5 |
| [ ] | AI assistant | 5 |
| [ ] | Invoices | 3 |
| [ ] | Consent | 3 |
| [ ] | Voice | 2 |
| [ ] | Channels, More channels, Reviews, AI tools, Team inbox, API, My account | 1 each |

## None seen on the opening view
Dashboard, Reports, Conversations, Phone, Contacts, Opportunities, Tasks (only test data), Project planning, Time tracking, Wiki, Office, Team chat, Tickets, Workflows, Social, Funnels, AI Studio, Forms, Courses, Invoices, Products, Shop, Gift cards, Profitability, Marketplace, Focus.
Settings: Company, Email & SMS, Email deliverability, Live chat, Helpdesk, Fields & tags, Custom values, Import.

## How to work through it
Follow `docs/translating.md`: add the page's files to a namespace, wrap texts in `t()`, translate, then `npm run i18n:check` until clean.
Known to stay German unless handled separately (see the guide, "Still German"): texts the server stores or sends, starter templates, default names, guided tours, public pages and e-mails.
