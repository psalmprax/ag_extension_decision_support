-- The saved photo-check report a history entry came from, so the history can open the full
-- result again. Symptom checks save no report, so theirs stays empty.
ALTER TABLE "diagnosis_events" ADD COLUMN "report_id" UUID;

-- Earlier photo checks: link each entry to the report saved by the same account just before it
-- (the report is written first, then the entries) that names the same problem; the nearest wins.
UPDATE "diagnosis_events" AS e
   SET "report_id" = (
       SELECT r."id"
         FROM "reports" AS r
        WHERE r."type" = 'disease_diagnosis'
          AND r."generated_by" = e."user_id"
          AND r."created_at" BETWEEN e."created_at" - INTERVAL '60 seconds' AND e."created_at" + INTERVAL '5 seconds'
          AND position(lower(e."disease_label") IN lower(r."content"::text)) > 0
        ORDER BY abs(extract(epoch FROM (e."created_at" - r."created_at")))
        LIMIT 1)
 WHERE e."source" IN ('ai_vision', 'video_call')
   AND e."user_id" IS NOT NULL;
