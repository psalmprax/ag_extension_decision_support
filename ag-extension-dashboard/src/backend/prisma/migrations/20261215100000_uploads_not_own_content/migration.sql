-- The first text of 20261214100000_knowledge_content_origin labelled staff uploads (the upload route's
-- relative /uploads/<file> address; the editor accepts only http(s) addresses) as the organisation's
-- own. That backfill was later removed from the migration, so only databases that ran the first text
-- (stage) carry the label, and uploads are not counted as the organisation's own. Clear it there;
-- elsewhere this changes nothing. Reviewed advice, the other writer of 'organisation', is left alone.
UPDATE knowledge_articles a SET content_origin = NULL
 WHERE a.content_origin = 'organisation'
   AND a.source_url ~ '^/uploads/[^/]+$'
   AND NOT EXISTS (SELECT 1 FROM recommendation_reviews rr WHERE rr.knowledge_article_id = a.id);
