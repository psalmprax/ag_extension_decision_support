import { config } from '../config';
import { logger } from '../utils/logger';
import { StealthScraperService, type ScrapedDocument } from '../services/stealthScraperService';
import { VectorService } from '../services/vectorService';
import { runIfLeader } from '../services/leaderElection';
import { assessSourceUse } from '../services/agroDecisionIntelligence';

interface ScrapeTask {
    niche: string;
    platform: string;
    crop: string;
    category: string;
}

const INGESTION_TASKS: ScrapeTask[] = [
    // CABI Plantwise (Pest & Disease)
    { niche: 'maize fall armyworm', platform: 'cabi_plantwise', crop: 'maize', category: 'pest_and_disease' },
    { niche: 'maize stalk borer', platform: 'cabi_plantwise', crop: 'maize', category: 'pest_and_disease' },
    { niche: 'cassava mosaic disease', platform: 'cabi_plantwise', crop: 'cassava', category: 'pest_and_disease' },
    { niche: 'cassava brown streak', platform: 'cabi_plantwise', crop: 'cassava', category: 'pest_and_disease' },
    { niche: 'banana bunchy top', platform: 'cabi_plantwise', crop: 'banana', category: 'pest_and_disease' },
    { niche: 'rice blast disease', platform: 'cabi_plantwise', crop: 'rice', category: 'pest_and_disease' },
    { niche: 'beans anthracnose', platform: 'cabi_plantwise', crop: 'beans', category: 'pest_and_disease' },

    // FAO Crop Guides (Agronomy & Yield)
    { niche: 'maize planting guide', platform: 'fao_crop_guides', crop: 'maize', category: 'agronomy_and_yield' },
    { niche: 'maize fertilizer management', platform: 'fao_crop_guides', crop: 'maize', category: 'agronomy_and_yield' },
    { niche: 'cassava spacing and planting', platform: 'fao_crop_guides', crop: 'cassava', category: 'agronomy_and_yield' },
    { niche: 'rice water management', platform: 'fao_crop_guides', crop: 'rice', category: 'agronomy_and_yield' },
    { niche: 'cocoa tree pruning shade control', platform: 'fao_crop_guides', crop: 'cocoa', category: 'agronomy_and_yield' },

    // IITA (Cassava & Yam)
    { niche: 'cassava seed systems', platform: 'iita_agronomy', crop: 'cassava', category: 'agronomy_and_yield' },
    { niche: 'yam production guidance', platform: 'iita_agronomy', crop: 'yam', category: 'agronomy_and_yield' },

    // FEWS NET (Climate & Outlook)
    { niche: 'East Africa weather drought', platform: 'fews_net', crop: 'All', category: 'climate_and_weather' },
    { niche: 'Southern Africa agricultural outlook', platform: 'fews_net', crop: 'All', category: 'climate_and_weather' },

    // AfricaRice
    { niche: 'rice agronomy Africa', platform: 'africarice', crop: 'rice', category: 'agronomy_and_yield' }
];

let ingestionTimer: NodeJS.Timeout | null = null;
let initialRun: NodeJS.Timeout | null = null;
let isIngesting = false;

/**
 * Normalizes a string to be URL/database ID safe
 */
function slugify(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '');
}

/**
 * Runs the batch ingestion process
 */
export async function runBatchIngestion(): Promise<void> {
    if (process.env.INGESTION_ENABLED === 'false') {
        logger.info('Batch Ingestion is disabled via INGESTION_ENABLED=false.');
        return;
    }

    if (isIngesting) {
        logger.warn('Batch Ingestion is already running. Skipping trigger.');
        return;
    }

    isIngesting = true;
    logger.info(`Starting Batch Ingestion crawl for ${INGESTION_TASKS.length} tasks...`);

    try {
        let ingested = 0;
        for (let i = 0; i < INGESTION_TASKS.length; i++) {
            const task = INGESTION_TASKS[i];
            const licenceDecision = assessSourceUse(task.platform, 'persistent_storage');
            if (!licenceDecision.allowed) {
                logger.warn(
                    `Ingestion skipped for ${task.platform} / "${task.niche}": ${licenceDecision.reason}`
                );
                continue;
            }
            logger.info(`[Ingestion ${i + 1}/${INGESTION_TASKS.length}] Crawling "${task.niche}" on "${task.platform}"...`);

            const result = await processIngestionTask(task, (shouldAbort: boolean) => {
                if (shouldAbort) {
                    consecutiveTransportFailures++;
                    if (consecutiveTransportFailures >= 2) {
                        logger.error('Batch Ingestion aborted: Agent Zero / discovery-scraper unreachable or rejecting auth. Check AGENT_ZERO_URL, JWT_SECRET parity with the agent, and that discovery-scraper is deployed.');
                        throw new Error('Batch ingestion aborted due to transport failure');
                    }
                }
            });
            ingested += result;

            // Introduce a short delay between platform requests to avoid rate limits
            if (i < INGESTION_TASKS.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 5000));
            }
        }
        logger.info(`Batch Ingestion crawl finished: ${ingested} document(s) upserted.`);
    } catch (error) {
        logger.error('Critical failure in Batch Ingestion process:', error);
    } finally {
        isIngesting = false;
    }
}

/**
 * Initializes and schedules the Ingestion Worker
 */
function startIngestionWorker(): void {
    if (process.env.INGESTION_ENABLED === 'false') {
        logger.info('Ingestion worker is disabled via INGESTION_ENABLED=false.');
        return;
    }

    const intervalMs = config.ingestion.schedule === 'daily'
        ? 24 * 60 * 60 * 1000 // 1 day
        : 7 * 24 * 60 * 60 * 1000; // 7 days

    logger.info(`Starting Ingestion Worker. Schedule: ${config.ingestion.schedule.toUpperCase()} (${intervalMs}ms)`);

    // Leader-gated initial crawl: only the lease holder runs it, so N replicas
    // don't fire N concurrent crawls at the same sources.
    initialRun = setTimeout(() => {
        runIfLeader('ingestion-worker', async () => {
            logger.info('Triggering initial Ingestion crawl...');
            await runBatchIngestion();
        }).catch((err: unknown) => logger.error('Initial ingestion failed:', err));
    }, 30000);
    initialRun.unref?.();

    // Recurring timer: tick on every replica, crawl only on the leader.
    if (ingestionTimer) {
        clearInterval(ingestionTimer);
    }
    ingestionTimer = setInterval(() => {
        runIfLeader('ingestion-worker', async () => {
            logger.info(`Recurring Ingestion trigger started (${config.ingestion.schedule})...`);
            await runBatchIngestion();
        }).catch((err: unknown) => logger.error('Recurring ingestion failed:', err));
    }, intervalMs);
    ingestionTimer.unref?.();
}

/** Stop ingestion timers (leadership release is handled by stopAll). */
export function stopIngestionWorker(): void {
    if (ingestionTimer) {
        clearInterval(ingestionTimer);
        ingestionTimer = null;
    }
    if (initialRun) {
        clearTimeout(initialRun);
        initialRun = null;
    }
}

// Auto-start the ingestion worker
let ingestionStart: NodeJS.Timeout | null;
if (process.env.NODE_ENV !== 'test') {
    ingestionStart = setTimeout(() => {
        startIngestionWorker();
    }, 15000); // Wait 15 seconds for database to initialize
    ingestionStart.unref?.();
}

let consecutiveTransportFailures = 0;

async function processIngestionTask(task: ScrapeTask, onTransportFailure: (shouldAbort: boolean) => void): Promise<number> {
    try {
        const results = await StealthScraperService.scrapeKnowledge(task.niche, task.platform, 'Global Tropics');
        consecutiveTransportFailures = 0;
        logger.info(`Fetched ${results.length} documents for "${task.niche}"`);

        let count = 0;
        for (const item of results) {
            await upsertIngestedDocument(task, item);
            count++;
        }
        return count;
    } catch (taskErr) {
        const message = taskErr instanceof Error ? taskErr.message : String(taskErr);
        logger.error(`Error processing ingestion task "${task.niche}" on "${task.platform}": ${message}`);
        if (/ECONNREFUSED|ENOTFOUND|timeout|401|403|unavailable/i.test(message)) {
            onTransportFailure(true);
        } else {
            onTransportFailure(false);
        }
        return 0;
    }
}

async function upsertIngestedDocument(task: ScrapeTask, item: ScrapedDocument): Promise<void> {
    const docId = `ingested-${task.platform}-${slugify(item.title)}`;

    const content = buildDocumentContent(item, task);
    const metadata = buildDocumentMetadata(task, item);

    await VectorService.upsertDocument(docId, content, metadata);
}

function buildDocumentContent(item: ScrapedDocument, task: ScrapeTask): string {
    return `Topic: ${item.title}\n` +
        `Source platform: ${task.platform}\n` +
        `Crop Focus: ${task.crop}\n` +
        `Category: ${task.category}\n` +
        `Summary: ${item.summary || 'No summary available.'}\n` +
        (item.keywords.length ? `Keywords: ${item.keywords.join(', ')}` : '');
}

function buildDocumentMetadata(task: ScrapeTask, item: ScrapedDocument): Record<string, unknown> {
    // Scraped material is NOT validated by anyone. It enters quarantine:
    // excluded from RAG grounding (see groundingPolicy) until human review
    // clears it. The flags below are the enforcement mechanism, not a label.
    return {
        title: `Web extract (unverified): ${item.title}`,
        category: task.category,
        tags: [...item.keywords, 'unverified_scrape'],
        crops: [task.crop],
        regions: ['Global Tropics'],
        source: `${task.platform} via stealth scrape`,
        sourceUrl: item.url,        contentType: 'text',
        dataStatus: item.dataStatus,
        quarantine: true,
        groundingAllowed: false,
        ingestedAt: new Date().toISOString(),
    };
}
