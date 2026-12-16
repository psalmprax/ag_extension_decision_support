# Advisory recovery locale review

Source revision: `bc5cfc3c91da038faadaab380673ee33e77f5333`. All 14 source keys are listed below. German strings are implemented in the draft PR; the Luganda candidates below are **unapproved drafts**, not loaded by the application. Do not copy them into lg.json until a native reviewer verifies meaning, terminology and clarity. Other locale fallbacks remain outstanding. The 20-item limit, eligibility, exhaustion, pending status and distinction between requeued and delivered are mandatory semantics. Preserve {date} and {count} exactly.

| Key | English source | Luganda candidate (not approved) |
| --- | --- | --- |
| advisory_recovery_title | Advisory review recovery | Okuzzaawo okuweereza eby'okukebera amagezi |
| advisory_recovery_description | Monitor review delivery. Each recovery request requeues up to 20 eligible failed reviews; exhausted reviews require investigation. | Londoola okutuusibwa kw'ebyo eby'okukebera. Buli kusaba okuzzaawo kuddamu okuteeka mu lukalala eby'okukebera ebiremereddwa era ebikkirizibwa, ebitali bisukka 20; eby'okukebera ebimaliddeyo emikisa gy'okuzzaawo byetaaga okunoonyerezebwako. |
| advisory_recovery_refresh | Refresh review backlog | Tekamu obuggya olukalala lw'ebyo eby'okukebera |
| advisory_recovery_retry | Requeue failed reviews | Ddamu okuteeka eby'okukebera ebiremereddwa mu lukalala |
| advisory_recovery_loading | Loading review backlog… | Olukalala lw'ebyo eby'okukebera lutikkibwa… |
| advisory_recovery_load_error | Review backlog unavailable. Refresh before attempting recovery. | Olukalala lw'ebyo eby'okukebera terufunibwa. Lutemu obuggya nga tonnaddamu kugezaako okuzzaawo. |
| advisory_recovery_pending | Pending reviews | Eby'okukebera ebirindiridde |
| advisory_recovery_due | Due for delivery | Ebiseera by'okutuusa bituuse |
| advisory_recovery_dead | Failed reviews | Eby'okukebera ebiremereddwa |
| advisory_recovery_exhausted | Recovery exhausted | Emikisa gy'okuzzaawo giweddeyo |
| advisory_recovery_oldest | Oldest pending: {date} | Ekisinga okulinda ebbanga eddene: {date} |
| advisory_recovery_no_pending | No pending review delivery. | Tewali by'okukebera birindiridde kutuusibwa. |
| advisory_recovery_requeued | Requeued {count} reviews. Delivery is not yet confirmed. | Eby'okukebera {count} biddiziddwa mu lukalala. Okutuusibwa kwabyo tekunnakakasibwa. |
| advisory_recovery_uncertain | Recovery could not be confirmed. Refresh the backlog before trying again. | Okuzzaawo tekusobodde kukakasibwa. Tekamu obuggya olukalala nga tonnaddamu kugezaako. |

Acceptance: native speaker signs off each string; run locale placeholder and key-parity checks, and exercise the recovery panel in the target language. Record reviewer, revision and any corrections. No language or field efficacy claim.
