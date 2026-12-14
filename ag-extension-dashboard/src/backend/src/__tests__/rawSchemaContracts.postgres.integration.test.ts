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
        for (const unique of contract.unique ?? []) {
            expect(keys.rows.some(key => key.kind === 'u' && JSON.stringify(key.columns) === JSON.stringify(unique))).toBe(true);
        }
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
});
