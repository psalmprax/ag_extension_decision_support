import { Router, Request, Response } from 'express';
import { authorize } from '@/middleware/authorize';
import { requireSystemAdmin } from '@/middleware/requireSystemAdmin';
import { selfHealingService } from '@/services/selfHealing';
import { logger } from '@/utils/logger';
import { getPoolStats } from '@/services/databaseService';
import { getEmbeddingCacheStats } from '@/services/embeddingCache';
import { getExternalApiEfficiencyStats } from '@/services/externalApiGuard';
import { credentialVault } from '@/services/security/credentialVault';
import { safeError } from '@/utils/safeResponse';
import { requeueFailedUploads, rescanPendingUploads, uploadScanSummary } from '@/services/uploadRescan';
import { advisoryReviewHealth,requeueAdvisoryReviewDeadLetters } from '@/services/knowledge/advisoryReviewOutbox';

const router = Router();

// Get infrastructure metrics (database pool, embedding cache)
router.get('/metrics', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const dbPool = getPoolStats();
        const embeddingCache = getEmbeddingCacheStats();

        res.json({
            success: true,
            data: {
                database: {
                    connected: dbPool.connected,
                    pool: {
                        total: dbPool.totalCount,
                        idle: dbPool.idleCount,
                        waiting: dbPool.waitingCount,
                        utilization: dbPool.totalCount > 0
                            ? Math.round(((dbPool.totalCount - dbPool.idleCount) / dbPool.totalCount) * 100)
                            : 0
                    }
                },
                externalApiEfficiency: getExternalApiEfficiencyStats(),
                embeddingCache: {
                    ...embeddingCache,
                    utilization: Math.round((embeddingCache.size / embeddingCache.maxSize) * 100)
                }
            }
        });
    } catch (error) {
        logger.error('Failed to get infrastructure metrics:', error);
        safeError(res, 500, 'Failed to get infrastructure metrics');
    }
});

// Get health status of all components
router.get('/components', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const healthChecks = Array.from(selfHealingService.getHealthStatus().values());
        res.json({ success: true, data: healthChecks });
    } catch (error) {
        logger.error('Failed to get health checks:', error);
        safeError(res, 500, 'Failed to get health checks');
    }
});

// Uploads accepted while the virus scanner was down, and any found infected afterwards
router.get('/uploads', authorize(['admin']), async (_req: Request, res: Response) => {
    try {
        res.json({ success: true, data: await uploadScanSummary() });
    } catch (error) {
        logger.error('Failed to get the upload scan summary:', error);
        safeError(res, 500, 'Failed to get the upload scan summary');
    }
});

// Scan the waiting uploads now (after the scanner comes back), instead of at the next 10-minute run
router.post('/uploads/rescan', authorize(['admin']), async (_req: Request, res: Response) => {
    try {
        // Bounded, so the request answers; what is left is scanned by the next run.
        res.json({ success: true, data: await rescanPendingUploads({ budgetMs: 20_000 }) });
    } catch (error) {
        logger.error('Failed to scan the waiting uploads:', error);
        safeError(res, 500, 'Failed to scan the waiting uploads');
    }
});

// Requeue a bounded batch of failed historical scans. Never mark them clean;
// the normal scanner must independently produce that result.
router.post('/uploads/requeue-failed', authorize(['admin']), requireSystemAdmin, async (_req: Request, res: Response) => {
    try {
        res.json({ success: true, data: { requeued: await requeueFailedUploads() } });
    } catch (error) {
        logger.error('Failed to requeue historical failed uploads:', error);
        safeError(res, 500, 'Failed to requeue historical failed uploads');
    }
});

// Review backlog only: no message IDs, candidate text, or private provenance.
router.get('/advisory-reviews',authorize(['admin']),requireSystemAdmin,async(req:Request,res:Response)=>{
    try{
        const data=await advisoryReviewHealth(req.user!.userId);
        if(data===null)return res.status(403).json({success:false,error:'System administrator privileges required'});
        return res.json({success:true,data});
    }catch{
        return safeError(res,500,'Failed to load advisory review backlog');
    }
});
router.post('/advisory-reviews/requeue-failed',authorize(['admin']),requireSystemAdmin,async(req:Request,res:Response)=>{
    try{
        const requeued=await requeueAdvisoryReviewDeadLetters(req.user!.userId);
        if(requeued===null)return res.status(403).json({success:false,error:'System administrator privileges required'});
        return res.json({success:true,data:{requeued}});
    }catch{
        return safeError(res,500,'Failed to requeue advisory reviews');
    }
});

// Get recovery action log
router.get('/recovery-log', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const recoveryLog = selfHealingService.getRecoveryLog();
        res.json({ success: true, data: recoveryLog });
    } catch (error) {
        logger.error('Failed to get recovery log:', error);
        safeError(res, 500, 'Failed to get recovery log');
    }
});

// Trigger a bounded recovery action for a registered component
router.post('/recover/:component', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const result = await selfHealingService.requestRecovery(req.params.component);
        const statusCode = result.status === 'completed'
            ? 200
            : result.status === 'rejected' || result.status === 'not_found'
                ? 400
                : 503;
        return res.status(statusCode).json({
            success: result.success,
            data: result,
            ...(result.success ? {} : { error: result.details }),
        });
    } catch (error) {
        logger.error(`Failed to process recovery request for ${req.params.component}:`, error);
        return safeError(res, 500, 'Failed to process recovery request');
    }
});

// Credential rotation backlog (names + expiry only — never secret material).
router.get('/vault', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const overdue = credentialVault.listOverdueCredentials().map(c => ({
            name: c.name,
            category: c.category,
            expiresAt: c.expiresAt,
            accessCount: c.accessCount,
        }));
        const expiring = credentialVault.getExpiringCredentials(7)
            .filter(c => !overdue.some(o => o.name === c.name && o.category === c.category))
            .map(c => ({ name: c.name, category: c.category, expiresAt: c.expiresAt }));
        res.json({ success: true, data: { overdue, expiringWithin7Days: expiring } });
    } catch (error) {
        logger.error('Failed to get vault rotation status:', error);
        safeError(res, 500, 'Failed to get vault rotation status');
    }
});

export default router;