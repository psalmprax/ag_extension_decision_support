-- Who holds the rights to an article's text, set only by the app's own writers:
--   organisation       written in the knowledge editor, uploaded by staff, or advice two staff approved
--   partner_recording  a partner's recording, approved under the partner's licence
-- NULL is a third party's text (crawled, synced, seeded or curated from the web): it grounds
-- answers only once its publisher's rights are recorded in data_source_policies.
ALTER TABLE knowledge_articles
    ADD COLUMN content_origin VARCHAR(30);

ALTER TABLE knowledge_articles
    ADD CONSTRAINT knowledge_articles_content_origin_check
    CHECK (content_origin IS NULL OR content_origin IN ('organisation', 'partner_recording'));

-- Documents staff uploaded: only the upload route stores the app's own relative /uploads/ address.
UPDATE knowledge_articles SET content_origin = 'organisation'
 WHERE content_origin IS NULL AND source_url ~ '^/uploads/[^/]+$';

-- Reviewed advice saved to the knowledge base (still held from answers until a manager approves it).
UPDATE knowledge_articles a SET content_origin = 'organisation'
  FROM recommendation_reviews rr
 WHERE rr.knowledge_article_id = a.id AND a.content_origin IS NULL;

-- Recordings a reviewer approved; whether their licence still holds is checked when they are found. Articles written in the knowledge editor before this migration
-- cannot be told apart from third-party ones, so they stay without an origin (fail closed).
UPDATE knowledge_articles a SET content_origin = 'partner_recording'
  FROM partner_recordings r
 WHERE r.knowledge_article_id = a.id AND r.review_status = 'approved';
