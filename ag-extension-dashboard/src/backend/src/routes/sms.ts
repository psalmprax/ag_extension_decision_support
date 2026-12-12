import { Router, Request, Response } from 'express';
import { query } from '../services/databaseService';
import { smsService } from '../services/smsService';
import { validate } from '../middleware/validate';
import { z } from 'zod';
import { authorize, AuthRequest } from '@/middleware/authorize';
import { checkUsageLimit } from '@/middleware/usageMiddleware';
import { usageService } from '../services/usageService';

import type { SmsHistoryRow } from '@/types/rowTypes';
import { mapSmsHistoryRows } from '@/types/dtos';
import { AIProviderFactory } from '@/services/aiProvider/aiProvider';
import { safeError } from '@/utils/safeResponse';
import { farmerScopeSql } from '@/services/access/farmerScope';
import { detectLanguage } from '@/utils/languageDetector';
import { onboardingEngine } from '@/services/onboardingEngine';
import { checkMessageAccess, MessageAccessError } from '@/services/messageAccessService';
import { optedOutRecipients } from '@/services/notify/optedOutRecipients';
import { logger } from '@/utils/logger';
import { verifySmsGatewayWebhook } from '@/middleware/webhookSignature';
import { routeSpecialSms } from '@/services/sms/smsInboundRouting';
import { ussdScreen } from '@/services/sms/ussdMenu';
import { ASK_HELP, messagingKnowledgeReply, parseAskCommand } from '@/services/knowledge/messagingHints';
import { linkedDemoSql } from '@/services/demoScope';
import { takeRegisteredFarmerMessage } from '@/services/chat/channelInbound';

const router = Router();

function getInboundEventId(payload: Record<string, unknown>): string | undefined {
    const rawEventId = payload.messageId || payload.MessageSid || payload.SmsMessageSid || payload.id;
    if (typeof rawEventId !== 'string' && typeof rawEventId !== 'number') return undefined;
    return String(rawEventId).trim() || undefined;
}

/**
 * POST /api/sms/inbound — Inbound SMS Webhook for Africa's Talking and Twilio
 * Verifies HMAC when META_APP_SECRET/TWILIO_AUTH_TOKEN is configured; dev allows unsigned for local testing.
 */
router.post('/inbound', verifySmsGatewayWebhook, async (req: Request, res: Response) => {
    try {
        const from = req.body.from || req.body.From || req.body.phoneNumber;
        const text = req.body.text || req.body.Body || req.body.message;
        const eventId = getInboundEventId(req.body);

        if (!from || !text) {
            return res.status(400).json({ success: false, error: 'from and text are required' });
        }

        // MORE, LANG and officers' commands come first.
        if (await routeSpecialSms(String(from), String(text), eventId)) {
            return res.status(200).json({ success: true, handled: true });
        }

        // A registered farmer's message goes into their thread for their officer
        // ("ASK AI <question>" gets an AI answer by SMS).
        if (await takeRegisteredFarmerMessage({ channel: 'sms', identifier: from, text, eventId })) {
            return res.status(200).json({ success: true, handled: true });
        }

        const question = parseAskCommand(text);
        if (question !== null) {
            const sent = await smsService.sendSMS({ to: from, message: await messagingKnowledgeReply(question) });
            if (!sent) return safeError(res, 503, 'Failed to send knowledge hint');
            return res.status(200).json({ success: true, handled: true });
        }

        // Run through auto-onboarding engine
        const onboardingResult = await onboardingEngine.processIncomingMessage({
            channel: 'sms',
            identifier: from,
            message: text,
            eventId,
        });

        if (onboardingResult.isHandled && onboardingResult.responseMessage) {
            const sent = await smsService.sendSMS({
                to: from,
                message: onboardingResult.responseMessage,
                farmerId: onboardingResult.farmerId,
            });
            if (!sent) return safeError(res, 503, 'Failed to send onboarding reply');
        } else if (onboardingResult.isRegistered) {
            const sent = await smsService.sendSMS({ to: from, message: ASK_HELP, farmerId: onboardingResult.farmerId });
            if (!sent) return safeError(res, 503, 'Failed to send instructions');
            return res.status(200).json({ success: true, handled: true });
        }

        return res.status(200).json({ success: true, handled: onboardingResult.isHandled });
    } catch (error) {
        logger.error('Failed to process inbound SMS:', error);
        return safeError(res, 500, 'Failed to process inbound SMS');
    }
});

// Delivery receipt callback (Africa's Talking / Twilio) — provider posts messageId+status
// Gateway-verified (Twilio signature or the Africa's Talking shared secret); no staff login, so it must sit above authorize.
router.post('/delivery', verifySmsGatewayWebhook, async (req: Request, res: Response) => {
    try {
        const status = (req.body.status || req.body.MessageStatus || req.body.messageStatus || '').toString().toLowerCase();
        const phone = (req.body.phoneNumber || req.body.recipient || req.body.to || req.body.To || '').toString();
        const messageId = (req.body.messageId || req.body.MessageSid || req.body.id || '').toString();
        if (status) {
            const normalized = normalizeDeliveryStatus(status);
            if (messageId) {
                await query(`UPDATE sms_history SET status = $1 WHERE id = $2`, [normalized, messageId]);
            } else if (phone) {
                const digits = phone.replace(/\D/g, '');
                await query(`UPDATE sms_history SET status = $1 WHERE regexp_replace(recipient_phone, '\\D', '', 'g') = $2 AND status IN ('sent','queued','pending')`, [normalized, digits]);
            }
        }
        return res.json({ success: true });
    } catch (error) {
        logger.error('SMS delivery callback failed:', error);
        return res.json({ success: false });
    }
});

/**
 * USSD callback (Africa's Talking): sessionId, serviceCode, phoneNumber, and text with every
 * answer so far joined by *. Replies in plain text starting with CON (more to come) or END.
 */
const ussdSchema = z.object({
    sessionId: z.string().min(1).max(100),
    phoneNumber: z.string().min(7).max(25),
    text: z.string().max(500).optional().default(''),
    serviceCode: z.string().max(40).optional(),
});

router.post('/ussd', verifySmsGatewayWebhook, validate({ body: ussdSchema }), async (req: Request, res: Response) => {
    try {
        const { phoneNumber, text } = req.body as z.infer<typeof ussdSchema>;
        res.type('text/plain').send(await ussdScreen(phoneNumber, text));
    } catch (error) {
        logger.error('USSD callback failed:', error);
        res.type('text/plain').send('END Sorry, something went wrong. Please try again.');
    }
});

// Apply authentication to protected SMS management routes
router.use(authorize(['admin', 'regional_manager', 'extension_officer']));

// Phone-string prior to E.164 formatting — allow common user entry, service validates E.164 after formatting
const phoneInput = z.string().regex(/^\+?[0-9\s\-().]{7,22}$/, 'Phone number must be 7–22 digits/space/dash');

// SMS Schema
const sendSMSSchema = z.object({
    to: phoneInput,
    message: z.string().min(1, 'Message is required'),
    farmerId: z.string().uuid().optional(),
});

// Bulk SMS Schema
const bulkSMSSchema = z.object({
    recipients: z.array(phoneInput).min(1, 'At least one recipient required').max(1000),
    message: z.string().min(1, 'Message is required'),
    farmerId: z.string().uuid().optional(),
});

// Translate Schema
const translateSchema = z.object({
    text: z.string().min(1, 'Text is required'),
    targetLanguage: z.string().min(2, 'Target language is required'),
});

// AI Diagnosis Schema
const aiDiagnosisSchema = z.object({
    symptoms: z.string().min(1, 'Symptoms description is required'),
    cropType: z.string().optional(),
    language: z.string().default('en'),
});

// Schedule SMS Schema
const scheduleSMSSchema = z.object({
    to: z.string().min(1, 'Phone number is required'),
    message: z.string().min(1, 'Message is required'),
    scheduledTime: z.string().datetime(),
    farmerId: z.string().uuid().optional(),
});

// Send single SMS
router.post('/send', checkUsageLimit('sms', { meter: false }), validate({ body: sendSMSSchema }), async (req: AuthRequest, res: Response) => {
    try {
        const { to, message, farmerId } = req.body;
        const senderId = req.user!.userId;

        // Write-scope enforcement: an extension officer may only SMS their assigned farmers.
        const resolvedFarmerId = await checkMessageAccess(
            req.user!,
            { farmerId, phone: to }
        );

        const success = await smsService.sendSMS({
            to,
            message,
            farmerId: resolvedFarmerId ?? undefined,
            senderId
        });

        if (success) {
            await usageService.incrementUsage(senderId, 'sms');
            res.json({ success: true, message: 'SMS sent successfully' });
        } else {
            safeError(res, 500, 'Failed to send SMS');
        }
    } catch (error) {
        if (error instanceof MessageAccessError) {
            return safeError(res, error.statusCode, error.message);
        }
        safeError(res, 500, error instanceof Error ? error.message : 'Internal server error');
    }
});

// Send bulk SMS
router.post('/bulk', checkUsageLimit('sms', { meter: false }), validate({ body: bulkSMSSchema }), async (req: AuthRequest, res: Response) => {
    try {
        const { recipients, message, farmerId } = req.body;
        const senderId = req.user!.userId;

        // Write-scope enforcement: every bulk recipient must resolve to an assigned farmer.
        for (const to of recipients) {
            await checkMessageAccess(req.user!, { farmerId, phone: to });
        }

        // A broadcast is a notice: farmers who sent STOP are left out (an officer's one-to-one
        // text still reaches them, as their STOP confirmation says).
        const optedOut = await optedOutRecipients(recipients);
        const reachable = (recipients as string[]).filter(to => !optedOut.has(to));
        const result = reachable.length > 0
            ? await smsService.sendBulkSMS({ recipients: reachable, message, farmerId, senderId })
            : { sent: 0, failed: 0, suppressed: 0, results: [] };

        if (result.sent > 0) {
            await usageService.incrementUsageBy(senderId, 'sms', result.sent);
        }

        res.json({
            success: true,
            sent: result.sent,
            failed: result.failed,
            suppressed: (result.suppressed ?? 0) + optedOut.size,
            optedOut: [...optedOut],
            results: result.results,
        });
    } catch (error) {
        if (error instanceof MessageAccessError) {
            return safeError(res, error.statusCode, error.message);
        }
        safeError(res, 500, error instanceof Error ? error.message : 'Internal server error');
    }
});

// Get SMS history — scoped by role
router.get('/history', async (req: AuthRequest, res: Response) => {
    try {
        const { farmerId } = req.query;
        const user = req.user;
        let sql = `SELECT * FROM sms_history sh WHERE ${linkedDemoSql('sh', user)}`;
        const params: unknown[] = [];
        let paramIdx = 1;

        // Everyone but an administrator sees the history of the farmers they may see, by the one
        // shared rule (role, region, organisation and demo records): a region name alone is not
        // unique to one organisation, and a manager with no region on record sees none.
        if (user?.role !== 'admin') {
            if (!user?.userId || !user.role) return safeError(res, 401, 'Authentication required');
            const scope = await farmerScopeSql({ userId: user.userId, role: user.role, isDemo: user.isDemo }, 'sf', paramIdx);
            sql += ` AND sh.farmer_id IN (SELECT sf.id FROM farmers sf WHERE ${scope.sql})`;
            params.push(...scope.params);
            paramIdx += scope.params.length;
        }

        if (farmerId) {
            sql += ` AND farmer_id = $${paramIdx++}`;
            params.push(farmerId);
        }

        sql += ' ORDER BY created_at DESC LIMIT 100';

        const result = await query<SmsHistoryRow>(sql, params);

        res.json({
            success: true,
            data: mapSmsHistoryRows(result.rows),
        });
    } catch (error) {
        safeError(res, 500, error instanceof Error ? error.message : 'Internal server error');
    }
});

// Translate SMS content
// Translation is an AI call: counted against the AI quota (zero on the free plan).
router.post('/translate', checkUsageLimit('ai_chat'), validate({ body: translateSchema }), async (req: AuthRequest, res: Response) => {
    try {
        const { text, targetLanguage } = req.body;

        // Auto-detect source language
        const sourceLanguage = detectLanguage(text) || 'en';

        const prompt = `Translate this agricultural message from ${sourceLanguage} to ${targetLanguage}. Keep it concise for SMS (max 160 chars if possible). Do not add any preamble or quotes.

        Message: ${text}`;

        const provider = await AIProviderFactory.getProvider();
        const result = await provider.generateText(prompt, { temperature: 0.3, maxTokens: 200 });

        res.json({
            success: true,
            data: {
                translatedText: (result?.text ?? '').toString().trim(),
                targetLanguage,
                sourceLanguage
            }
        });
    } catch (error) {
        safeError(res, 500, error instanceof Error ? error.message : 'Translation failed');
    }
});

// AI-Powered Disease Diagnosis via SMS
router.post('/ai-diagnosis', checkUsageLimit('ai_vision'), validate({ body: aiDiagnosisSchema }), async (req: AuthRequest, res: Response) => {
    try {
        const { symptoms, cropType, language } = req.body;

        if (!symptoms) {
            return res.status(400).json({ success: false, error: 'Symptoms description is required' });
        }

        const provider = await AIProviderFactory.getProvider();
        const prompt = `You are a professional agricultural plant pathologist. Analyze this SMS description and provide a concise disease diagnosis.

        Symptoms: ${symptoms}
        Crop Type: ${cropType || 'Not specified'}

        Provide response in this exact format:
        DISEASE: [Disease Name]
        CONFIDENCE: [0-100]
        SEVERITY: [mild/moderate/severe]
        TREATMENT: [Recommended treatment]
        PREVENTION: [Prevention measures]

        IMPORTANT: Return ONLY the above fields, no conversational text.`;

        const result = await provider.generateText([
            { role: 'system', content: 'You are an agricultural extension assistant.' },
            { role: 'user', content: prompt },
        ]);

        const analysis = result?.text ?? '';
        // Parse the structured response using helper function
        res.json({
            success: true,
            data: {
                rawResponse: analysis,
                disease: parseDiagnosisField(analysis, 'DISEASE'),
                confidence: parseInt(parseDiagnosisField(analysis, 'CONFIDENCE')) || 0,
                severity: parseDiagnosisField(analysis, 'SEVERITY') || 'unknown',
                treatment: parseDiagnosisField(analysis, 'TREATMENT') || 'No specific treatment recommended',
                language: language
            }
        });
    } catch (error) {
        safeError(res, 500, error instanceof Error ? error.message : 'AI diagnosis failed');
    }
});

// Helper function to parse diagnosis fields from AI response
// Previously defined above, now moved after the route handler
/** Map provider-specific delivery statuses onto the app's sms_history states. */
const normalizeDeliveryStatus = (status: string): string =>
    status === 'success' ? 'delivered' : status === 'sent' ? 'sent' : status === 'failed' || status === 'undelivered' ? 'failed' : status;

// Helper function to parse diagnosis fields from AI response
const parseDiagnosisField = (response: string, field: string): string => {
    const lines = response.split('\n');
    const fieldRegex = new RegExp(`^${field}:\\s*(.+)$`, 'i');
    for (const line of lines) {
        const match = line.match(fieldRegex);
        if (match) {
            return match[1].trim();
        }
    }
    return '';
};

// Schedule SMS
router.post('/schedule', validate({ body: scheduleSMSSchema }), async (req: AuthRequest, res: Response) => {
    try {
        const { to, message, scheduledTime, farmerId } = req.body;
        const userId = req.user!.userId;

        // Write-scope enforcement for scheduled deliveries.
        await checkMessageAccess(req.user!, { farmerId, phone: to });

        const success = await smsService.scheduleSMS(
            to,
            message,
            new Date(scheduledTime),
            userId
        );

        if (success) {
            res.json({ success: true, message: 'SMS scheduled successfully' });
        } else {
            safeError(res, 500, 'Failed to schedule SMS');
        }
    } catch (error) {
        if (error instanceof MessageAccessError) {
            return safeError(res, error.statusCode, error.message);
        }
        safeError(res, 500, error instanceof Error ? error.message : 'Internal server error');
    }
});

// SMS Feedback endpoint
router.post('/feedback', validate({
    body: z.object({
        rating: z.number().min(1).max(5),
        feedback: z.string().optional(),
        farmerId: z.string().uuid().optional(),
    })
}), async (req: AuthRequest, res: Response) => {
    try {
        const { rating, feedback, farmerId } = req.body;
        const userId = req.user!.userId;

        // Persist feedback to database
        await query(
            `INSERT INTO sms_feedback (tenant_id, farmer_id, rating, comment, created_at)
             VALUES ($1, $2, $3, $4, NOW())`,
            [userId, farmerId || null, rating, feedback || '']
        );

        // Also track usage
        await usageService.incrementUsage(userId, 'sms_feedback');

        res.json({
            success: true,
            message: `Thank you for your rating ${rating}/5`,
            thanked: true
        });
    } catch (error) {
        safeError(res, 500, error instanceof Error ? error.message : 'Failed to submit feedback');
    }
});

export default router;
