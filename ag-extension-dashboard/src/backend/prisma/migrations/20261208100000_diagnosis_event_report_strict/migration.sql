-- Re-link the history entries that 20261208090000 linked to saved reports. That backfill searched
-- each report's whole text for the problem's name, so it could pick another check's report: a name
-- inside a longer one ("rust" in "leaf rust"), a name in a description, or two checks a minute
-- apart. (It has run on stage, and an applied migration is not edited, so the fix is this one.)
--
-- An entry from before that migration now keeps a link only when exactly one report by the same
-- account, saved within a minute before it, lists the same problem among its possible causes
-- (content -> diseases -> disease); otherwise it has no saved result, so the history never opens
-- another check's analysis. Entries the app linked itself, after that migration, are left as they are.
WITH cutoff AS (
    SELECT COALESCE(
        (SELECT "finished_at" FROM "_prisma_migrations"
          WHERE "migration_name" = '20261208090000_diagnosis_event_report' AND "finished_at" IS NOT NULL
          ORDER BY "finished_at" DESC
          LIMIT 1),
        now()) AS at
),
candidates AS (
    SELECT e."id" AS event_id, r."id" AS report_id
      FROM "diagnosis_events" AS e
      JOIN "reports" AS r
        ON r."type" = 'disease_diagnosis'
       AND r."generated_by" = e."user_id"
       AND r."created_at" BETWEEN e."created_at" - INTERVAL '60 seconds' AND e."created_at" + INTERVAL '5 seconds'
       AND EXISTS (
           SELECT 1
             FROM jsonb_array_elements(
                      CASE WHEN jsonb_typeof(r."content" -> 'diseases') = 'array'
                           THEN r."content" -> 'diseases' ELSE '[]'::jsonb END) AS d(item)
            WHERE lower(btrim(d.item ->> 'disease')) = lower(btrim(e."disease_label")))
     WHERE e."source" IN ('ai_vision', 'video_call')
       AND e."user_id" IS NOT NULL
       AND e."created_at" < (SELECT at FROM cutoff)
),
unique_match AS (
    SELECT event_id, (array_agg(report_id))[1] AS report_id
      FROM candidates
     GROUP BY event_id
    HAVING count(DISTINCT report_id) = 1
)
UPDATE "diagnosis_events" AS e
   SET "report_id" = (SELECT u.report_id FROM unique_match AS u WHERE u.event_id = e."id")
 WHERE e."created_at" < (SELECT at FROM cutoff)
   AND e."report_id" IS DISTINCT FROM (SELECT u.report_id FROM unique_match AS u WHERE u.event_id = e."id");
