// SQL fragments for internal static aliases and positional parameters only.
// Tenant membership is checked from the current user row, not request claims.
export function reviewFarmerAccessSql(f:string,u:string,allowFarmer=false):string {
    return `${f}.is_active IS TRUE AND ${f}.is_demo IS NOT TRUE AND ${u}.is_active IS TRUE AND ${u}.is_demo IS NOT TRUE
     AND ((${u}.role='admin' AND ${u}.is_system_admin IS TRUE)
       OR (${f}.tenant_id IS NOT NULL AND ${u}.tenant_id=${f}.tenant_id AND
          (${u}.role='admin' OR (${u}.role='extension_officer' AND ${f}.assigned_officer_id=${u}.id)
           OR (${u}.role='regional_manager' AND ${f}.region=${u}.region)
           ${allowFarmer?`OR (${u}.role='farmer' AND ${f}.user_id=${u}.id)`:''})))`;
}
export function reviewAccessSql(r:string,userParam:string):string {
    return `EXISTS (SELECT 1 FROM users reviewer
      WHERE reviewer.id=${userParam} AND reviewer.is_active IS TRUE AND reviewer.is_demo IS NOT TRUE
      AND reviewer.role IN ('admin','regional_manager','extension_officer')
      AND ((${r}.farmer_id IS NOT NULL AND EXISTS (SELECT 1 FROM farmers f
        WHERE f.id=${r}.farmer_id AND f.tenant_id IS NOT DISTINCT FROM ${r}.tenant_id
          AND ${reviewFarmerAccessSql('f','reviewer')}))
       OR (${r}.farmer_id IS NULL AND reviewer.role='admin' AND
         (reviewer.is_system_admin IS TRUE OR (reviewer.tenant_id IS NOT NULL AND reviewer.tenant_id=${r}.tenant_id)))))`;
}
