import { Client } from 'pg';

// The intentionally Prisma-unmanaged tables must not disappear or lose their
// migration-defined contracts. Read the actual PostgreSQL catalog, not a mock.
const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;

interface TableContract {
    columns: string[];
    primary: string[];
    unique?: string[][];
    foreign?: [string, string, string][];
}

const columns = (value: string): string[] => value.trim().split(/\s*\|\s*/);

// Format: column:type followed by ! for NOT NULL. Exact PostgreSQL type names
// include the declared length/precision; no inferred type equivalence.
const contracts: Record<string, TableContract> = {
    agent_tasks: {
        columns: columns('id:character varying(100)!|agent_id:character varying(100)!|task_type:character varying(120)!|payload:jsonb!|priority:character varying(20)!|status:character varying(30)!|created_at:timestamp(6) without time zone!|started_at:timestamp(6) without time zone|completed_at:timestamp(6) without time zone|result:text|error:text|handed_off_to:character varying(100)|handoff_reason:text|retry_count:integer!|max_retries:integer!|updated_at:timestamp(6) without time zone!|locked_by:character varying(160)|lease_expires_at:timestamp(6) without time zone'),
        primary: ['id'],
    },
    tenant_channel_configs: {
        columns: columns('id:uuid!|tenant_id:uuid!|channel:character varying(30)!|provider:character varying(50)!|is_enabled:boolean!|config:jsonb!|auto_onboarding:boolean!|welcome_template:text|created_at:timestamp(6) without time zone!|updated_at:timestamp(6) without time zone!'),
        primary: ['id'], unique: [['tenant_id', 'channel']], foreign: [['tenant_id', 'tenants', 'c']],
    },
    telegram_messages: {
        columns: columns('id:uuid!|tenant_id:uuid|chat_id:character varying(64)!|username:character varying(100)|first_name:character varying(100)|message:text!|direction:character varying(10)!|status:character varying(20)!|farmer_id:uuid|sender_id:uuid|created_at:timestamp(6) without time zone!'),
        primary: ['id'], foreign: [['tenant_id', 'tenants', 'n'], ['farmer_id', 'farmers', 'n'], ['sender_id', 'users', 'n']],
    },
    farmer_onboarding_sessions: {
        columns: columns('id:uuid!|tenant_id:uuid|channel:character varying(30)!|external_identifier:character varying(64)!|step:character varying(40)!|collected_data:jsonb!|created_farmer_id:uuid|created_at:timestamp(6) without time zone!|updated_at:timestamp(6) without time zone!'),
        primary: ['id'], unique: [['channel', 'external_identifier']], foreign: [['tenant_id', 'tenants', 'n'], ['created_farmer_id', 'farmers', 'n']],
    },
    messaging_inbound_events: {
        columns: columns('channel:character varying(30)!|external_identifier:character varying(128)!|event_id:character varying(255)!|response_message:text|farmer_id:uuid|created_at:timestamp(6) without time zone!'),
        primary: ['channel', 'external_identifier', 'event_id'], foreign: [['farmer_id', 'farmers', 'n']],
    },
    autonomous_campaign_runs: {
        columns: columns('id:uuid!|tenant_id:uuid|created_by:uuid|goal_prompt:text!|target_region:character varying(100)|target_crop:character varying(100)|status:character varying(30)!|affected_farmers_count:integer!|dispatched_messages_count:integer!|scheduled_visits_count:integer!|execution_trace:jsonb!|advisory_summary:text|created_at:timestamp(6) without time zone!|updated_at:timestamp(6) without time zone!'),
        primary: ['id'], foreign: [['tenant_id', 'tenants', 'c'], ['created_by', 'users', 'n']],
    },
    regional_agronomy_skills: {
        columns: columns('id:uuid!|tenant_id:uuid|region:character varying(100)!|crop:character varying(100)!|topic:character varying(120)!|title:character varying(200)!|skill_markdown:text!|source_type:character varying(40)!|source_visit_id:uuid|created_by:uuid|confidence_score:numeric(5,2)|usage_count:integer!|created_at:timestamp(6) without time zone!|updated_at:timestamp(6) without time zone!'),
        primary: ['id'], foreign: [['tenant_id', 'tenants', 'n'], ['source_visit_id', 'visits', 'n'], ['created_by', 'users', 'n']],
    },
    email_templates: {
        columns: columns('id:uuid!|name:character varying(255)!|subject:text!|body:text!|category:character varying(100)|variables:text[]|created_by:character varying(255)|created_at:timestamp without time zone'),
        primary: ['id'], unique: [['name']],
    },
    email_approvals: {
        columns: columns('id:uuid!|email_data:jsonb!|requested_by:character varying(255)!|status:character varying(20)|reviewed_by:character varying(255)|reviewed_at:timestamp without time zone|review_comment:text|created_at:timestamp without time zone'),
        primary: ['id'],
    },
    agent_memories: {
        columns: columns('id:uuid!|user_id:character varying(255)!|category:character varying(100)!|key:character varying(255)!|value:text!|embedding:double precision[]|created_at:timestamp without time zone|last_accessed_at:timestamp without time zone|access_count:integer|importance:double precision'),
        primary: ['id'], unique: [['user_id', 'category', 'key']],
    },
    agent_telemetry: {
        columns: columns('id:uuid!|event_type:character varying(50)!|agent_id:character varying(100)|tool_name:character varying(100)|user_id:character varying(100)|duration_ms:integer|tokens_used:integer|cost_usd:double precision|status:character varying(20)!|metadata:jsonb|correlation_id:character varying(128)|timestamp:timestamp without time zone'),
        primary: ['id'],
    },
    farmer_tenant_backfill: {
        columns: columns('farmer_id:uuid!|tenant_id:uuid!|source:character varying(40)!|filled_at:timestamp(6) without time zone!'),
        primary: ['farmer_id'],
    },
};


/** Exact migrated defaults, permitting only the equivalent spelling of now()
 * and PostgreSQL's explicit literal casts. Column types are checked separately.
 */
const clock = 'now()';
const uuid = 'gen_random_uuid()';
const defaultsByTable: Record<string, Record<string, string>> = {
    agent_tasks: { payload: "'{}'", retry_count: '0', max_retries: '3', updated_at: clock },
    tenant_channel_configs: { id: uuid, is_enabled: 'false', config: "'{}'", auto_onboarding: 'true', created_at: clock, updated_at: clock },
    telegram_messages: { id: uuid, direction: "'inbound'", status: "'received'", created_at: clock },
    farmer_onboarding_sessions: { id: uuid, step: "'awaiting_name'", collected_data: "'{}'", created_at: clock, updated_at: clock },
    messaging_inbound_events: { created_at: clock },
    autonomous_campaign_runs: {
        id: uuid, status: "'completed'", affected_farmers_count: '0', dispatched_messages_count: '0',
        scheduled_visits_count: '0', execution_trace: "'[]'", created_at: clock, updated_at: clock,
    },
    regional_agronomy_skills: { id: uuid, source_type: "'field_visit'", confidence_score: '0.90', usage_count: '0', created_at: clock, updated_at: clock },
    email_templates: { id: uuid, category: "'general'", variables: "'{}'", created_at: clock },
    email_approvals: { id: uuid, status: "'pending'", created_at: clock },
    agent_memories: { id: uuid, category: "'general'", created_at: clock, last_accessed_at: clock, access_count: '0', importance: '0.5' },
    agent_telemetry: { id: uuid, status: "'success'", timestamp: clock },
    farmer_tenant_backfill: { filled_at: clock },
};

function normalizeDefault(value: string): string {
    if (value === 'CURRENT_TIMESTAMP') return clock;
    const literalCast = value.match(/^('(?:[^']|'')*')::(?:character varying|text\[\]|jsonb|double precision|numeric)$/);
    if (!literalCast) return value;
    if (/::(?:double precision|numeric)$/.test(value)) return literalCast[1].slice(1, -1);
    return literalCast[1];
}

// Ordinary indexes declared by the owning migrations. Preserve direction,
// column order, validity, readiness and the absence of partial predicates.
const lookupIndexes: Record<string, Record<string, string[]>> = {
    agent_tasks: { agent_tasks_status_updated_idx: ['status', 'updated_at'] },
    tenant_channel_configs: { tenant_channel_configs_tenant_channel_idx: ['tenant_id', 'channel'] },
    telegram_messages: { telegram_messages_chat_id_idx: ['chat_id'], telegram_messages_farmer_id_idx: ['farmer_id'] },
    farmer_onboarding_sessions: { farmer_onboarding_channel_identifier_idx: ['channel', 'external_identifier'] },
    autonomous_campaign_runs: { autonomous_campaign_runs_tenant_idx: ['tenant_id', 'created_at DESC'] },
    regional_agronomy_skills: { regional_agronomy_skills_region_crop_idx: ['region', 'crop'] },
    agent_memories: { idx_agent_memories_user_category: ['user_id', 'category'] },
    agent_telemetry: { idx_telemetry_type: ['event_type'], idx_telemetry_timestamp: ['timestamp DESC'] },
};

interface ConstraintRow {
    kind: string;
    columns: string[];
    target: string | null;
    target_schema: string | null;
    target_columns: string[];
    delete_action: string;
    update_action: string;
    match_type: string;
    validated: boolean;
    deferrable: boolean;
}

(url ? describe : describe.skip)('migration-owned raw SQL schema contracts', () => {
    let client: Client;
    beforeAll(async () => {
        client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, query_timeout: 5000, statement_timeout: 4000 });
        await client.connect();
    });
    afterAll(async () => {
        if (client) await client.end();
    });

    it.each(Object.entries(contracts))('%s has the expected columns and integrity constraints', async (table, contract) => {
        const actual = await client.query<{ signature: string }>(
            `SELECT a.attname || ':' || format_type(a.atttypid, a.atttypmod) ||
                     CASE WHEN a.attnotnull THEN '!' ELSE '' END AS signature
                FROM pg_attribute a
                JOIN pg_class t ON t.oid = a.attrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
               WHERE n.nspname = 'public' AND t.relname = $1 AND t.relkind = 'r'
                 AND a.attnum > 0 AND NOT a.attisdropped`, [table],
        );
        expect(actual.rows.map(row => row.signature).sort()).toEqual([...contract.columns].sort());
        const keys = await client.query<ConstraintRow>(
            `SELECT c.contype AS kind,
                     ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(num, ord)
                           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num
                           ORDER BY k.ord) AS columns,
                     target.relname AS target, target_ns.nspname AS target_schema,
                     ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(num, ord)
                           JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.num
                           ORDER BY k.ord) AS target_columns,
                     c.confdeltype AS delete_action, c.confupdtype AS update_action,
                     c.confmatchtype AS match_type, c.convalidated AS validated, c.condeferrable AS deferrable
                FROM pg_constraint c
                JOIN pg_class t ON t.oid = c.conrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                LEFT JOIN pg_class target ON target.oid = c.confrelid
                LEFT JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
               WHERE n.nspname = 'public' AND t.relname = $1 AND c.contype IN ('p', 'u', 'f')`, [table],
        );
        expect(keys.rows.filter(key => key.kind === 'p').map(key => key.columns)).toEqual([contract.primary]);
        // The email name has two historical identical unique constraints.
        // Compare distinct column sets, not duplicate names.
        const actualUnique = [...new Set(keys.rows.filter(key => key.kind === 'u').map(key => JSON.stringify(key.columns)))].sort();
        expect(actualUnique).toEqual((contract.unique ?? []).map(key => JSON.stringify(key)).sort());
        const foreign = keys.rows.filter(key => key.kind === 'f');
        expect(foreign.map(key => JSON.stringify([key.columns[0], key.target, key.delete_action])).sort())
            .toEqual((contract.foreign ?? []).map(key => JSON.stringify(key)).sort());
        for (const key of foreign) {
            expect(key).toMatchObject({
                target_schema: 'public', target_columns: ['id'], update_action: 'a', match_type: 's',
                validated: true, deferrable: false,
            });
            expect(key.columns).toHaveLength(1);
        }
        expect(keys.rows.every(key => key.validated && !key.deferrable)).toBe(true);
    });

    it.each(Object.entries(defaultsByTable))('%s preserves the migrated defaults', async (table, expected) => {
        const result = await client.query<{ column_name: string; expression: string }>(
            `SELECT a.attname AS column_name, pg_get_expr(d.adbin, d.adrelid) AS expression
                FROM pg_attrdef d
                JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                JOIN pg_class t ON t.oid = d.adrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
               WHERE n.nspname = 'public' AND t.relname = $1 AND NOT a.attisdropped`, [table],
        );
        const actual = Object.fromEntries(result.rows.map(row => [row.column_name, normalizeDefault(row.expression)]));
        expect(actual).toEqual(expected);
    });

    it.each(Object.entries(lookupIndexes))('%s retains its migration-owned lookup indexes', async (table, expected) => {
        const result = await client.query<{
            name: string; columns: string[]; valid: boolean; ready: boolean;
            is_unique: boolean; is_partial: boolean; method: string;
        }>(
            `SELECT idx.relname AS name,
                     ARRAY(SELECT a.attname::text ||
                                  CASE WHEN (i.indoption[k - 1] & 1) = 1 THEN ' DESC' ELSE '' END
                             FROM generate_series(1, i.indnkeyatts::integer) AS k
                             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[k - 1]
                             ORDER BY k) AS columns,
                     i.indisvalid AS valid, i.indisready AS ready, i.indisunique AS is_unique,
                     i.indpred IS NOT NULL AS is_partial, am.amname AS method
                FROM pg_index i
                JOIN pg_class t ON t.oid = i.indrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                JOIN pg_class idx ON idx.oid = i.indexrelid
                JOIN pg_am am ON am.oid = idx.relam
               WHERE n.nspname = 'public' AND t.relname = $1`, [table],
        );
        for (const [name, keys] of Object.entries(expected)) {
            expect(result.rows.find(row => row.name === name)).toMatchObject({
                columns: keys, valid: true, ready: true, is_unique: false, is_partial: false, method: 'btree',
            });
        }
    });

    it.each([
        { label: 'identical', a: '{1,2}', b: '{1,2}', expected: 1 },
        { label: 'opposite', a: '{1,2}', b: '{-1,-2}', expected: -1 },
        { label: 'orthogonal', a: '{1,0}', b: '{0,1}', expected: 0 },
        { label: 'nontrivial', a: '{1,0}', b: '{1,1}', expected: Math.SQRT1_2 },
        { label: 'null array', a: null, b: '{1}', expected: 0 },
        { label: 'empty array', a: '{}', b: '{}', expected: 0 },
        { label: 'different lengths', a: '{1,2}', b: '{1}', expected: 0 },
        { label: 'zero magnitude', a: '{0,0}', b: '{1,2}', expected: 0 },
        { label: 'null component', a: '{1,NULL}', b: '{1,2}', expected: 0 },
        { label: 'NaN component', a: '{NaN,1}', b: '{1,2}', expected: 0 },
        { label: 'infinite component', a: '{Infinity,1}', b: '{1,2}', expected: 0 },
        { label: 'negative infinity', a: '{1,2}', b: '{-Infinity,1}', expected: 0 },
        { label: 'multidimensional array', a: '{{1,2},{3,4}}', b: '{{1,2},{3,4}}', expected: 0 },
        { label: 'nonstandard array bounds', a: '[0:1]={1,2}', b: '{1,2}', expected: 0 },
        { label: 'large magnitude', a: '{1e300,1e300}', b: '{1e300,1e300}', expected: 1 },
        { label: 'small magnitude', a: '{1e-300,1e-300}', b: '{1e-300,1e-300}', expected: 1 },
    ])('legacy cosine routine handles $label', async ({ a, b, expected }) => {
        const result = await client.query<{ score: number }>(
            'SELECT public.cosine_similarity($1::float8[], $2::float8[]) AS score', [a, b],
        );
        expect(Number.isFinite(result.rows[0].score)).toBe(true);
        expect(result.rows[0].score).toBeCloseTo(expected, 12);
    });

});
