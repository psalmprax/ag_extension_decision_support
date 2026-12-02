/**
 * Shared API contract — farmers (`/api/v1/farmers`).
 * The desktop list/create/update payload shape (the backend's `farmerData`
 * mapping). The `farmerDetailSchema` extends it with detail-only fields.
 */
import { z } from 'zod';

// Optional fields are intentionally NOT nullable: the dashboard's de-facto
// contract treats absent values as `undefined`, and all existing UI code
// (forms, lists, charts) is typed against that. Backend nulls are tolerated
// at runtime by the same optionality.
export const farmerSchema = z.object({
  id: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  phone: z.string().optional(),
  region: z.string().optional(),
  village: z.string().optional(),
  crops: z.array(z.string()).optional(),
  farmSize: z.number().optional(),
  vitalScore: z.number().optional(),
  yieldHistory: z
    .array(z.object({ month: z.string(), yield: z.number(), crop: z.string().optional() }))
    .optional(),
  locationLat: z.number().optional(),
  locationLng: z.number().optional(),
  languagePreference: z.string().optional(),
  assignedOfficerId: z.string().optional(),
});

export const farmerDetailSchema = farmerSchema.extend({
  email: z.string().nullable().optional(),
  district: z.string().nullable().optional(),
  createdAt: z.string().nullable().optional(),
  lastVisit: z.string().nullable().optional(),
});

export const farmerListResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    farmers: z.array(farmerSchema),
    total: z.number(),
  }),
});

export type Farmer = z.infer<typeof farmerSchema>;
export type FarmerDetail = z.infer<typeof farmerDetailSchema>;
export type FarmerListResponse = z.infer<typeof farmerListResponseSchema>;

/** One recorded harvest as the farmer API returns it: when (a month or a season), tonnes per hectare, and the crop if known. */
export type HarvestRecord = { month: string; yield: number; crop?: string };

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const tonnes = (value: unknown): number | undefined => {
  const figure = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof figure === 'number' && Number.isFinite(figure) && figure >= 0 ? figure : undefined;
};

/**
 * A farmer's stored yield history in the shape every reader uses. Harvests are stored in two
 * shapes, and both stay as stored: the farmer API writes { season, crop, yieldTonesPerHa }
 * (createFarmerSchema), and the seed data writes { month, yield }. Order is kept, oldest first;
 * a record with no usable figure or date is dropped.
 */
export function harvestRecords(stored: unknown): HarvestRecord[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((record: unknown) => {
    if (!record || typeof record !== 'object') return [];
    const fields = record as Record<string, unknown>;
    const month = text(fields.month) ?? text(fields.season);
    const figure = tonnes(fields.yield) ?? tonnes(fields.yieldTonesPerHa);
    if (month === undefined || figure === undefined) return [];
    const crop = text(fields.crop);
    return [crop ? { month, yield: figure, crop } : { month, yield: figure }];
  });
}
