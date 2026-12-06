import { z } from 'zod';
import { passwordSchema } from './passwordPolicy';
import { LATITUDE_LIMIT, LONGITUDE_LIMIT } from '@/utils/coordinates';
import {
  createVisitSchema as sharedCreateVisitSchema,
  visitTypeSchema as sharedVisitTypeSchema,
  visitStatusSchema as sharedVisitStatusSchema,
} from '@/shared-api/visits';

/** A farm or visit position (utils/coordinates): out-of-range values are refused, not stored. */
const latitudeSchema = z.number().min(-LATITUDE_LIMIT).max(LATITUDE_LIMIT);
const longitudeSchema = z.number().min(-LONGITUDE_LIMIT).max(LONGITUDE_LIMIT);

/**
 * @swagger
 * components:
 *   schemas:
 *     LoginRequest:
 *       type: object
 *       required:
 *         - email
 *         - password
 *       properties:
 *         email:
 *           type: string
 *           format: email
 *         password:
 *           type: string
 *           minLength: 6
 *     RegisterRequest:
 *       type: object
 *       required:
 *         - email
 *         - password
 *         - firstName
 *         - lastName
 *       properties:
 *         email:
 *           type: string
 *           format: email
 *         password:
 *           type: string
 *           minLength: 6
 *         firstName:
 *           type: string
 *         lastName:
 *           type: string
 *         role:
 *           type: string
 *           enum: [extension_officer, farmer]
 *         country:
 *           type: string
 *         region:
 *           type: string
 *         phone:
 *           type: string
 *     AuthResponse:
 *       type: object
 *       properties:
 *         success:
 *           type: boolean
 *         data:
 *           type: object
 *           properties:
 *             token:
 *               type: string
 *             user:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                 email:
 *                   type: string
 *                 firstName:
 *                   type: string
 *                 lastName:
 *                   type: string
 *                 role:
 *                   type: string
 *                 region:
 *                   type: string
 *     Farmer:
 *       type: object
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *         firstName:
 *           type: string
 *         lastName:
 *           type: string
 *         phone:
 *           type: string
 *         region:
 *           type: string
 *         village:
 *           type: string
 *         crops:
 *           type: array
 *           items:
 *             type: string
 *         farmSize:
 *           type: number
 *         vitalScore:
 *           type: number
 *         yieldHistory:
 *           type: object
 *         locationLat:
 *           type: number
 *         locationLng:
 *           type: number
 *         languagePreference:
 *           type: string
 */

// Auth Schemas
export const loginSchema = z.object({
  body: z.object({
    email: z.string().email('Invalid email format'),
    password: z.string().min(6, 'Password must be at least 6 characters'),
  }),
});

/**
 * Public signup roles. Admin and regional manager accounts are created inside
 * the product; letting the form name them was the source of a guaranteed 403.
 */
export const registerSchema = z.object({
  body: z.object({
    email: z.string().email('Invalid email format'),
    password: passwordSchema,
    firstName: z.string().min(2, 'First name is required'),
    lastName: z.string().min(2, 'Last name is required'),
    role: z.enum(['extension_officer', 'farmer']).optional(),
    country: z.string().min(2).max(64).optional(),
    region: z.string().max(100).optional(),
    phone: z.string().max(32).optional(),
    /** Older clients send `phoneNumber`; the handler normalises it to `phone`. */
    phoneNumber: z.string().max(32).optional(),
  }).superRefine((data, ctx) => {
    // The region is what the manager assignment resolves from, so an officer
    // account without one can never be linked to a regional manager.
    if (data.role === 'extension_officer' && !data.region?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['region'],
        message: 'Region is required for extension officer accounts',
      });
    }
  }),
});

export const forgotPasswordSchema = z.object({
  body: z.object({ email: z.string().email('Invalid email format') }),
});

export const resetPasswordSchema = z.object({
  body: z.object({
    token: z.string().min(32, 'Invalid token'),
    password: passwordSchema,
  }),
});

export const verifyEmailSchema = z.object({
  body: z.object({ token: z.string().min(32, 'Invalid token') }),
});

// Farmer Schemas
export const createFarmerSchema = z.object({
  body: z.object({
    firstName: z.string().min(2),
    lastName: z.string().min(2),
    region: z.string(),
    village: z.string(),
    farmSize: z.number().positive(),
    crops: z.array(z.string()).min(1),
    phone: z.string().optional(),
    vitalScore: z.number().min(0).max(100).optional(),
    yieldHistory: z.array(z.object({
      season: z.string().min(4).max(16),
      crop: z.string().min(2),
      yieldTonesPerHa: z.number().min(0).max(50),
    })).max(20).optional(),
    locationLat: latitudeSchema.optional(),
    locationLng: longitudeSchema.optional(),
    languagePreference: z.string().optional(),
    assignedOfficerId: z.string().uuid().optional(),
  }),
});

// Visit Schemas — the body contract is the SHARED schema (ag-extension-shared/src/api/visits.ts,
// vendored to src/shared-api). Legacy snake_case aliases are accepted and normalised so
// older clients keep working, but the canonical field names/enums are enforced.
const legacyVisitAliases = z.object({
  farmer_id: z.string().uuid().optional(),
  visit_type: z.string().optional(),
  type: z.string().optional(),
  scheduled_at: z.string().optional(),
  officerId: z.string().uuid().optional(),
  durationMinutes: z.number().optional(),
  duration: z.number().optional(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
});

const visitInputSchema = z.preprocess((value: unknown) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const body = value as Record<string, unknown>;
  return {
    ...body,
    farmerId: body.farmerId ?? body.farmer_id,
    visitType: body.visitType ?? body.visit_type ?? body.type,
    scheduledAt: body.scheduledAt ?? body.scheduled_at,
    durationMinutes: body.durationMinutes ?? body.duration,
  };
}, legacyVisitAliases.merge(sharedCreateVisitSchema.partial({ farmerId: true, visitType: true, status: true })));

export const createVisitSchema = z.object({
  body: visitInputSchema.pipe(
    z.preprocess(
      (b: z.output<typeof visitInputSchema>) => ({
        ...b,
        farmerId: b.farmerId ?? b.farmer_id,
        visitType: b.visitType ?? b.visit_type ?? b.type ?? 'routine',
        scheduledAt: b.scheduledAt ?? b.scheduled_at,
        status: b.status ?? 'scheduled',
        durationMinutes: b.durationMinutes ?? b.duration,
      }),
      z.object({
        farmerId: z.string().uuid({ message: 'farmerId is required' }),
        visitType: sharedVisitTypeSchema,
        scheduledAt: z.string().datetime({ offset: true, message: 'scheduledAt must be an ISO-8601 datetime' }),
        status: sharedVisitStatusSchema,
        notes: z.string().optional(),
        locationLat: latitudeSchema.nullable().optional(),
        locationLng: longitudeSchema.nullable().optional(),
        locationAccuracy: z.number().min(0).nullable().optional(),
        attachmentIds: z.array(z.string().uuid()).optional(),
        attachmentRefs: z.array(z.string()).optional(),
        officerId: z.string().uuid().optional(),
        durationMinutes: z.number().optional(),
        duration: z.number().optional(),
        startedAt: z.string().datetime({ offset: true }).optional(),
        completedAt: z.string().datetime({ offset: true }).optional(),
      })
    )
  ),
});

export const updateFarmerSchema = z.object({
  body: z.object({
    firstName: z.string().min(2).optional(),
    lastName: z.string().min(2).optional(),
    phone: z.string().optional(),
    region: z.string().optional(),
    village: z.string().optional(),
    farmSize: z.number().positive().optional(),
    crops: z.array(z.string()).min(1).optional(),
    languagePreference: z.string().optional(),
    vitalScore: z.number().min(0).max(100).optional(),
    yieldHistory: z.array(z.object({
      season: z.string().min(4).max(16),
      crop: z.string().min(2),
      yieldTonesPerHa: z.number().min(0).max(50),
    })).max(20).optional(),
    locationLat: latitudeSchema.optional(),
    locationLng: longitudeSchema.optional(),
  }).strict(),
});

export const updateVisitSchema = z.object({
  body: z.object({
    status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled']).optional(),
    notes: z.string().optional(),
    outcomes: z.string().optional(),
    startedAt: z.string().datetime().optional(),
    completedAt: z.string().datetime().optional(),
    duration: z.number().positive().optional(),
    durationMinutes: z.number().positive().optional(),
    // Visit report: whether the farmer needs a follow-up, by when, and photos taken on the farm.
    followUpRequired: z.boolean().optional(),
    followUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'followUpDate must be YYYY-MM-DD').nullable().optional(),
    attachmentIds: z.array(z.string().uuid()).max(4).optional(),
    // Where the officer's device was when they completed the report (null: not shared).
    location: z.object({
      latitude: latitudeSchema,
      longitude: longitudeSchema,
      accuracy: z.number().nonnegative().max(1_000_000),
    }).nullable().optional(),
  }).strict(),
});

// Telemetry Schemas
export const telemetrySummarySchema = z.object({
  query: z.object({
    hours: z.coerce.number().int().min(1).max(720).default(24),
  }),
});

export const telemetryEventsSchema = z.object({
  query: z.object({
    limit: z.coerce.number().int().min(1).max(500).default(50),
  }),
});

// Memory Schemas

// Email Workflow Schemas
export const emailWorkflowListSchema = z.object({
  query: z.object({
    category: z.string().optional(),
    status: z.enum(['active', 'paused', 'draft']).optional(),
  }),
});

export const updateEmailTemplateSchema = z.object({
  body: z.object({
    subject: z.string().min(1, 'Subject cannot be empty').max(500).optional(),
    body: z.string().min(1, 'Body cannot be empty').optional(),
    category: z.string().min(1, 'Category cannot be empty').max(100).optional(),
    variables: z.array(z.string().min(1)).optional(),
  }).strict().refine(
    data => data.subject !== undefined || data.body !== undefined || data.category !== undefined || data.variables !== undefined,
    { message: 'At least one field (subject, body, category, variables) must be provided' }
  ),
});

// External API Schemas


export const soilDataQuerySchema = z.object({
  query: z.object({
    lat: z.coerce.number().min(-LATITUDE_LIMIT).max(LATITUDE_LIMIT),
    lng: z.coerce.number().min(-LONGITUDE_LIMIT).max(LONGITUDE_LIMIT),
  }),
});

// Analytics Schemas

// Alert Schemas

// Disease Schemas

// Knowledge Schemas

// Report Schemas

// Notification Schemas

// Chatbot Schemas

// SMS Schemas
