import { query } from '@/services/databaseService';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { UUID_REGEX } from '@/utils/uuid';
import { isWebUrl } from '@/utils/webUrl';
import { SHARED_GUIDE_SUMMARY_MAX, type SharedGuideCard } from '@/shared-api/chatShare';
import { ShareError } from './shareError';
import { toPlainText } from './plainText';

interface GuideRow {
  title: string;
  summary: string | null;
  content: string;
  content_type: string | null;
  category: string | null;
  crops: string[] | null;
  regions: string[] | null;
  source: string | null;
  source_url: string | null;
}

const GUIDE_COLUMNS = 'a.title, a.summary, a.content, a.content_type, a.category, a.crops, a.regions, a.source, a.source_url';

/** A guide by its own id, or by the id of one of its passages (answers cite passages). */
async function guideRow(id: string): Promise<GuideRow | null> {
  if (UUID_REGEX.test(id)) {
    const { rows: [guide] } = await query<GuideRow>(`SELECT ${GUIDE_COLUMNS} FROM knowledge_articles a WHERE a.id = $1`, [id]);
    if (guide) return guide;
  }
  const { rows: [byPassage] } = await query<GuideRow>(
    `SELECT ${GUIDE_COLUMNS} FROM knowledge_chunks c JOIN knowledge_articles a ON a.id = c.article_id WHERE c.id = $1`,
    [id],
  );
  return byPassage ?? null;
}

/** Plain text, cut at a word near `max` characters. */
function opening(text: string, max: number): string {
  const plain = text.replace(/\s+/g, ' ').trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40)).trimEnd()}…`;
}

function plainContent(row: GuideRow): string {
  const raw = row.summary?.trim() || row.content;
  return row.content_type === 'html' && !row.summary?.trim() ? raw.replace(/<[^>]+>/g, ' ') : toPlainText(raw);
}

/**
 * A Knowledge guide as a card: its title, summary (or opening), crops, the places it was
 * written for and its publisher. A summary the safety check flags is left off; the reader
 * still gets the title and the publisher's page.
 */
export async function sharedGuide(id: string): Promise<SharedGuideCard> {
  const row = await guideRow(id);
  if (!row) throw new ShareError('This guide could not be found', 404);
  const summary = opening(plainContent(row), SHARED_GUIDE_SUMMARY_MAX);
  const flagged = agronomicSafetyGuard.scanGeneratedAdvice(summary).violations.length > 0;
  return {
    kind: 'guide',
    title: opening(row.title, 200),
    summary: flagged ? '' : summary,
    category: row.category,
    crops: (row.crops ?? []).slice(0, 8),
    regions: (row.regions ?? []).slice(0, 8),
    source: row.source ? opening(row.source, 120) : null,
    sourceUrl: row.source_url && isWebUrl(row.source_url) ? row.source_url : null,
  };
}
