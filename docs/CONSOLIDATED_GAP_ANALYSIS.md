# GPExts gap analysis

Updated 1 December 2026. What is still missing, what waits on a decision, and what was closed recently. Each open item was checked against the code on that date. Earlier versions of this file (April to November 2026) are in its git history.

## Open gaps

### Evidence and revenue

These matter most to a partner or investor: whether the service works, and how it pays for itself.

| Gap | Where it stands |
|---|---|
| No on-device disease model is installed | `models/manifest.json` lists no model, so every photo diagnosis goes to the cloud model. The low-cost on-device tier in front of the cloud model is not built. The latest retrain (run 46336114506) scored below the 24 November model (top-1 79.3% against 80.0%), and compressing a model to int8 for phones drops its top-3 accuracy from 94.3% to 82.5%. |
| Photo accuracy is not measured on labelled photos | The test set, per-crop runs and the "tested" gate exist, so only crop and problem pairs that pass reach farmers as tested. The labelled-photo evaluation itself has not been run (it is paid). |
| No field evidence yet | Randomised pilots, harvest reports by SMS, advice follow-ups and an evaluator export exist ([GROWTH_AND_EVIDENCE_PLAN.md](GROWTH_AND_EVIDENCE_PLAN.md)). No pilot has run; the production dashboard showed one tracked outcome on 30 November. |
| No revenue path is live | Billing is switched off until a price is set; administrators open paid features per account meanwhile. The split between an on-device tier and a cloud tier is not built. |
| The app does not message farmers on its own | Daily weather texts (`ADVISORY_ENGINE_ENABLED`) and severe-weather alerts (`FARMER_ALERTS_ENABLED`) are off. They need district thresholds from an agronomist, and each SMS is paid for. |

### Product

| Gap | Where it stands |
|---|---|
| "Resolution rate" cannot move | The dashboard counts farmer conversations marked resolved, but nothing in the app marks one resolved, so it stays at 0%. |
| Demo visits show `172.18.0.x`, not a place | The backend now looks past every proxy on a private network (7eff9805). If Traefik itself receives Docker's gateway address (`172.18.0.1`), no visitor address reaches the app and the fix is on the server. Administration → Users → History → Last IP tells which. While the address is wrong, every signed-out visitor shares one rate limit. |
| 11 languages are machine-translated | am, ha, ig, lg, ny, om, rw, so, ug, yo and zu need a native-speaker check, as do the French and Portuguese SMS and USSD texts. |
| SMS carries text only | Photos, audio and video need WhatsApp, Telegram or the voice line. |
| Market prices in four countries | Price collection runs only in Kenya, Uganda, Tanzania and Rwanda. |
| No manual accessibility pass | Automated checks pass (Lighthouse accessibility 100 on the landing page). The keyboard and screen-reader pass in [ACCESSIBILITY.md](ACCESSIBILITY.md) has not been recorded. |

### Engineering

| Gap | Where it stands |
|---|---|
| One server | Everything runs on one host; `k8s/` (a deployment and a namespace) is a starting point, not a deployment. Encrypted off-site backups and a restore drill exist ([SCALING_AND_RESILIENCE.md](SCALING_AND_RESILIENCE.md)). |
| Some write routes are only covered by their own tests | The cross-region access test reads every GET route, and changes every write route on farmers, fields, soil tests, visits and chat threads. Write routes on reports, alerts, farm plans, diagnosis-test images and consents by id rely on their own tests. |
| Inline styles are still allowed | The page policy allows no inline script (`script-src`, `script-src-elem`, `script-src-attr`), but `style-src` keeps `'unsafe-inline'`. |
| The landing page still loads unused code | After the split of the signed-in app, about 420 KB of the 800 KB of script on the landing page goes unused, mostly the shared vendor chunks. |
| TOTP fuzzing not run | [ADR-001](ADR-001-totp-single-implementation.md) records the fuzz harness as not yet run. |
| Backend tests need the Prisma engine | Suites that open a database cannot run where the engine cannot be downloaded; CI runs them all. |

## Decisions waiting

- Add a "Mark resolved" action to farmer chat, or remove the resolution rate.
- Turn on farmer messaging, once an agronomist has set the district thresholds.
- Set a price, so billing can be switched on.
- Whether to train with the `kaggle_crops20k` photos (legal sign-off needed; models trained with them are marked unverified and need `--allow-unverified-data` to install), and whether to install a retrained model.
- Run the paid labelled-photo evaluation.
- Read the Last IP check above, and if it shows `172.18.0.1`, change the server's network setup.

## Closed recently

In pull request #207 (stage → master), open on 1 December 2026:

| Change | Commit |
|---|---|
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
