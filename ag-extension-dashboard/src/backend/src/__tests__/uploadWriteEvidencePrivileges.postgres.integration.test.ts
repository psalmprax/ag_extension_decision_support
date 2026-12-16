import { Client } from 'pg';
import { WRITE_EVIDENCE_ISOLATED_SQL } from '@/services/uploadWriteEvidencePrivileges';

const url=process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema=`write_evidence_priv_test_${process.pid}`;
const reader=`write_evidence_reader_${process.pid}`;
const writer=`write_evidence_writer_${process.pid}`;

(url?describe:describe.skip)('storage evidence runtime privilege isolation on PostgreSQL',()=>{
    let client:Client;
    async function isolated(){
        return (await client.query(`SELECT ${WRITE_EVIDENCE_ISOLATED_SQL} AS isolated`)).rows[0].isolated;
    }
    async function asReader(){
        await client.query(`SET SESSION AUTHORIZATION ${reader}`);
        await client.query(`SET search_path TO ${schema},pg_catalog`);
    }
    async function reset(){
        await client.query('RESET SESSION AUTHORIZATION');
        await client.query(`SET search_path TO ${schema},pg_catalog`);
    }
    beforeAll(async()=>{
        client=new Client({connectionString:url});await client.connect();
        await client.query(`CREATE ROLE ${reader} NOLOGIN NOINHERIT`);
        await client.query(`CREATE ROLE ${writer} NOLOGIN`);
        await client.query(`CREATE SCHEMA ${schema}`);
        await client.query(`CREATE TABLE ${schema}.upload_client_write_barriers(storage_key text PRIMARY KEY, evidence_reference text)`);
        await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ${reader},${writer}`);
        await client.query(`GRANT SELECT ON ${schema}.upload_client_write_barriers TO ${reader}`);
        await client.query(`GRANT INSERT(evidence_reference) ON ${schema}.upload_client_write_barriers TO ${writer}`);
        await reset();
    });
    afterAll(async()=>{
        if(!client)return;
        try{
            await reset();
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await client.query(`DROP ROLE IF EXISTS ${reader}`);
            await client.query(`DROP ROLE IF EXISTS ${writer}`);
        }finally{await client.end();}
    });
    it('rejects the evidence owner and permits a restricted reader',async()=>{
        expect(await isolated()).toBe(false);
        try{await asReader();expect(await isolated()).toBe(true);}finally{await reset();}
    });
    it('rejects a reachable writer role even with NOINHERIT',async()=>{
        await client.query(`GRANT ${writer} TO ${reader}`);
        try{await asReader();expect(await isolated()).toBe(false);}
        finally{await reset();await client.query(`REVOKE ${writer} FROM ${reader}`);}
    });
    it('rejects a reader with direct column write privileges or schema creation',async()=>{
        await client.query(`GRANT UPDATE(evidence_reference) ON ${schema}.upload_client_write_barriers TO ${reader}`);
        try{await asReader();expect(await isolated()).toBe(false);}
        finally{await reset();await client.query(`REVOKE UPDATE(evidence_reference) ON ${schema}.upload_client_write_barriers FROM ${reader}`);}
        await client.query(`GRANT CREATE ON SCHEMA ${schema} TO ${reader}`);
        try{await asReader();expect(await isolated()).toBe(false);}
        finally{await reset();await client.query(`REVOKE CREATE ON SCHEMA ${schema} FROM ${reader}`);}
    });
});
