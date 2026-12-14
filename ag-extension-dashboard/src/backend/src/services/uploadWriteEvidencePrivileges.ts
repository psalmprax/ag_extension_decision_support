import { query } from '@/services/databaseService';

// A conservative catalog-level check, evaluated in the same statement as a
// barrier lookup. Does not establish independence of infrastructure owners,
// SECURITY DEFINER functions or provider access. Those need operator review.
export const WRITE_EVIDENCE_ISOLATED_SQL = `EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class evidence
      JOIN pg_catalog.pg_namespace ns ON ns.oid=evidence.relnamespace
     WHERE evidence.oid=pg_catalog.to_regclass('upload_client_write_barriers')
       AND evidence.relkind='r'
       AND pg_catalog.has_table_privilege(current_user,evidence.oid,'SELECT')
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_roles login_role
         CROSS JOIN pg_catalog.pg_roles reachable
         WHERE login_role.rolname IN (current_user,session_user)
           AND pg_catalog.pg_has_role(login_role.oid,reachable.oid,'MEMBER')
           AND (reachable.rolsuper OR reachable.rolcreaterole
             OR pg_catalog.pg_has_role(reachable.oid,evidence.relowner,'MEMBER')
             OR pg_catalog.has_any_column_privilege(reachable.oid,evidence.oid,'INSERT')
             OR pg_catalog.has_any_column_privilege(reachable.oid,evidence.oid,'UPDATE')
             OR pg_catalog.has_table_privilege(reachable.oid,evidence.oid,'DELETE,TRUNCATE,TRIGGER')
             OR pg_catalog.has_schema_privilege(reachable.oid,ns.oid,'CREATE'))
       )
)`;

// Nonproduction fixtures deliberately use their disposable schema owner.
// Production has no environment override for bypassing this check.
export function trustedWriteEvidenceSql(): string {
    return process.env.NODE_ENV === 'production' ? WRITE_EVIDENCE_ISOLATED_SQL : 'TRUE';
}

export async function assertWriteEvidenceIsolation(): Promise<void> {
    if(process.env.NODE_ENV !== 'production') return;
    const {rows}=await query<{isolated:boolean}>(`SELECT ${WRITE_EVIDENCE_ISOLATED_SQL} AS isolated`,[],{statementTimeoutMs:1500});
    if(rows.length!==1||rows[0].isolated!==true){
        throw new Error('Direct uploads are temporarily unavailable: storage evidence privileges are not isolated.');
    }
}
