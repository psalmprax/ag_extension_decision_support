# GPExts gap analysis

Updated 6 December 2026. The feature branch `feat/ag-data-foundry-decision-cases` adds a governed agricultural data-source registry and point-ingestion path, decision-case APIs, and consent/licence-gated diagnosis dataset evaluation. These changes are not deployed until merged and released. What is still missing, what waits on a decision, and what was closed recently. Each open item was checked against the code on that date. Earlier versions of this file (April to November 2026) are in its git history.

## Open gaps

### Evidence and revenue

These matter most to a partner or investor: whether the service works, and how it pays for itself.

| Gap | Where it stands |
|---|---|
| No on-device disease model is installed | `models/manifest.json` lists no model, so every photo diagnosis goes to the cloud model. The low-cost on-device tier in front of the cloud model is not built. The latest retrain (run 46336114506) scored below the 24 November model (top-1 79.3% against 80.0%), and compressing a model to int8 for phones drops its top-3 accuracy from 94.3% to 82.5%. |
| Photo accuracy is not measured on an approved, independent field set | The feature branch now requires licence/consent provenance, an independent accepted annotation, a farmer-level test split and exact-model evaluation. Default release gate: 300 test images, at least 30 independent units and Wilson 95% lower bound ≥85%. No qualifying field dataset has yet been confirmed, and no new field evaluation result is claimed. |
| No field-impact evidence yet | Pilot assignment, harvest reports, advice follow-ups and evaluator export exist. Decision-case linking is being added on the feature branch, but no partner pilot or independent evaluation has yet established that the advisory service improves yield, income or loss outcomes. |
| No revenue path is live | Billing is switched off until a price is set; administrators open paid features per account meanwhile. The split between an on-device tier and a cloud tier is not built. |
| The app does not message farmers on its own | Daily weather texts (`ADVISORY_ENGINE_ENABLED`) and severe-weather alerts (`FARMER_ALERTS_ENABLED`) are off. They need district thresholds from an agronomist, and each SMS is paid for. |

### Product

| Gap | Where it stands |
|---|---|
| 11 languages are machine-translated | am, ha, ig, lg, ny, om, rw, so, ug, yo and zu need a native-speaker check, as do the French and Portuguese SMS and USSD texts and the Kiswahili, French and Portuguese text that shared items are sent as by SMS, WhatsApp and Telegram (`services/chat/sharedCardText.ts`). |
| SMS carries text only | Photos, audio and video need WhatsApp, Telegram or the voice line. Items shared into a farmer's chat reach SMS farmers as text (a check, an alert, field conditions, a visit, a guide, a map link). |
| Market prices in four countries | Price collection runs only in Kenya, Uganda, Tanzania and Rwanda. More countries need a real price source for each. |
| No screen-reader pass | Automated checks pass (Lighthouse accessibility 100 on the landing page), and `tests-e2e/keyboard` checks the landing page, sign-in, the skip link, the menu and opening a menu item with the keyboard alone. The screen-reader pass in [ACCESSIBILITY.md](ACCESSIBILITY.md) still needs a person. |

### Engineering

| Gap | Where it stands |
|---|---|
| One server | Everything runs on one host; `k8s/` (a deployment and a namespace) is a starting point, not a deployment. Encrypted off-site backups and a restore drill exist ([SCALING_AND_RESILIENCE.md](SCALING_AND_RESILIENCE.md)). |
| Alerts can be resolved by any of the organisation's staff | The cross-region write test now covers every write route on a farmer's own records (farmer, fields, soil tests, crop cycles and farm plans, visits, chat threads, consents). Alerts, reports and labelled test photos belong to the organisation, so its staff in any region may act on them, and their own tests cover who may. Whether resolving an alert should be limited to the officers of the farmers it names is a decision (below). |
| The landing page still loads unused code | Script on the landing page is down from 801 KB to 680 KB, with 343 KB of it unused (was 418 KB). What is left is mostly React DOM, the animation library the landing sections use, and the HTTP client the sign-in check loads. |
| Backend tests need the Prisma engine | Suites that open a database cannot run where the engine cannot be downloaded; CI runs them all. |

## Decisions waiting

- Turn on farmer messaging, once an agronomist has set the district thresholds.
- Set a price, so billing can be switched on.
- Whether to train with the `kaggle_crops20k` photos (legal sign-off needed; models trained with them are marked unverified and need `--allow-unverified-data` to install), and whether to install a retrained model.
- Whether only the officers of the farmers an alert names may resolve it.

## Closed recently

On 1 December 2026, in pull request #207:

| Change | Where |
|---|---|
| Shared items reach farmers who chat by SMS, WhatsApp or Telegram as text in their language (English, Kiswahili, French or Portuguese), instead of only the message words | `services/chat/sharedCardText.ts` |
| Knowledge guides can be shared into a chat and by SMS from the guides an answer used | `CitationList`, `sharedGuideCard.ts` |
| Officers can share where they are into a farmer's chat | `OfficerChatComposer` |
| "Resolution rate" can move: officers mark a farmer chat resolved or reopen it, and the farmer writing again reopens it. Resolving records when, for the time to resolution | `PUT /chatbot/conversations/:id/status`, `ConversationActions` |
| Demo visits show real places: the owner confirmed Last IP shows real, shortened addresses | checked in production |
| The cross-region write test covers crop cycles, farm plans and consents as well | `no-cross-region-writes.spec.ts` |
| No inline styles: an inline style element applies only with the page load's nonce (toasts and theme colours carry it), and style attributes in markup are refused. Map pins get their colour through the element, and the map's styles are a stylesheet. Checked in Chromium against a production build behind this nginx config: no style violations on the landing, sign-in, sign-up, privacy and demo pages. Inline styles inside the email previews of email workflow approvals are no longer applied | `security-headers.conf`, `lib/cspNonce.ts` |
| The landing page no longer loads the API schemas (zod) with its first script: 120 KB less | `@ag-extension/shared/ErrorBoundary` |
| Login-code checks fuzzed (about 416,000 inputs over four seeds). It found that a secret with characters that upper-case into Base32 letters ('ﬀ', 'ß') was accepted; such secrets are now refused | `totpFuzz.test.ts`, [ADR-001](ADR-001-totp-single-implementation.md) |
| Keyboard checks of the main flows | `tests-e2e/keyboard` |
| Sending a reviewed alert to farmers answered 500 on every try (on master since 28 November), and Mark resolved did too before it shipped: each used one SQL parameter as two types, which Postgres refuses. Both are fixed, a message over 255 characters no longer overflows the alert title, and farmers get the whole message. The SQL check run in E2E now fails on this kind of error | `alertReview.ts`, `threadStatus.ts`, `check-sql-against-schema.ts` |

Earlier in pull request #207 (stage → master):

| Change | Commit |
|---|---|
| Share to chat and SMS: photo and symptom checks, Knowledge and AI agronomist answers, alerts, field conditions, visits and a farmer's location | 78d5b928, d96f3542 |
| Farmers can rate and rename their own chat threads (the routes compared the farmer record with the account id); rating someone else's thread answers 404, not success | review fixes on #207 |
| Session errors surface: a failed device list or sign-out shows an error instead of "no other devices" or success; devices show when they signed in | review fixes on #207 |
| Public pages no longer download or run the signed-in app: entry script 454 KB → 241 KB, and the landing page no longer asks for the visitor's location | 6aadb1df |
| Page security policy allows no inline script; an injected script and `onclick` ran before and are blocked now | 6eb0e875 |
| Cross-region access test covers write routes on farmers, fields, soil tests, visits and chat threads | ae9bde4e |
| Dictation prompts and labels translated; conversation dates with a written month; live-updates state while the banner is hidden | 02a8b1d4 |
| Signed-in devices in Profile → Security, with sign-out; the sessions routes accept the web app's sign-in cookie | 7451dff6 |

Merged to master (pull requests #204 to #206):

- The backend looks past every proxy on a private network for the visitor's address.
- Map buttons stay under the header's menus; the farm map shows the farms, not the officer's street.
- Follow-ups shows a percentage only from five outcomes.
- The farmer chat thread keeps room on phones and short windows.
- The plot panel labels soil temperature as soil temperature, and says "Unavailable" rather than "No farm location" for a farm that has a location.
- Photo diagnosis history can be searched, paged and reopened; past checks are linked to their saved report.
- The satellite tab reads WorldCereal's labels again.
- Landing page speed, accessibility and search fixes; a real `robots.txt`; staging marked `noindex`; COOP header.
- The landing menu reaches every section, and paid checks are no longer called free.

## November 2026 review: worldwide use, scale and usability

What was found and what changed. Server-side steps are in [SCALING_AND_RESILIENCE.md](SCALING_AND_RESILIENCE.md).

| Gap | Change |
|-----|--------|
| Kenya was assumed in phone numbers, prices, currency, dates and the weather fallback | One country list (53 countries, shared by app and API). Phone numbers are read in the person's country; prices are shown only where they are collected for that country, never another country's; currency, land and temperature units follow the country; time zones are stored per user and organisation and used for SMS dates and working hours. `GET /api/v1/countries` says what each country gets. |
| Officers and managers could see farmers outside their caseload or region on some pages | One access rule (`services/access/farmerScope.ts`) for every farmer list and farmer page. An end-to-end test calls every GET route as an officer, a manager and a farmer from another region and fails on any leak. |
| SMS above the provider rate limit were dropped | Queued and sent when the limit allows. |
| SMS and USSD only in English and Kiswahili | French and Portuguese added (translations need a native-speaker check). |
| 23 app languages | 36: Hausa, Yoruba, Igbo, Amharic, Afaan Oromo, Chichewa, Luganda, Kinyarwanda, Somali, Bengali, Indonesian, Vietnamese and Urdu added; the translate workflow fills them. Arabic and Urdu lay out right to left. |
| Backups only on the same server; never test-restored | Encrypted off-site copies and a restore drill. |
| One backend; uploads on its disk | Optional second backend and object storage, with start-up checks. |
| No outage alert | Uptime workflow. |
| Knowledge guides from one country used as advice in another; officers' uploads used before review | Guides carry their country; an officer's upload waits for a manager or administrator before it grounds answers. |
| Prototype services with invented buyers, dealers and phone numbers | Removed (see [PILLAR_SERVICES_DECISION.md](PILLAR_SERVICES_DECISION.md)). |
| First load fetched the charts bundle | Initial JavaScript cut from about 374 KB to 260 KB gzipped. |
| No proof the service works | Pilots with random assignment, harvests by SMS, advice follow-ups and an export for an evaluator ([GROWTH_AND_EVIDENCE_PLAN.md](GROWTH_AND_EVIDENCE_PLAN.md)). |
| Photo diagnosis never tested | Labelled test set, test runs per crop and problem; only passing pairs reach farmers as "tested". |
| Voice only in English | Recordings per language for the voice line, and voice advisories to a pilot's farmers. |
| Unknown which guides are missing | Content-gap report of questions answered without a vetted guide. |
