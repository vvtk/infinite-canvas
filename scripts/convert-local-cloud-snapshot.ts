import { execFileSync } from 'node:child_process';
import { archiveResourceId } from '../packages/shared/src/work-archive';
import { portableRecord, recordResources } from '../packages/workbench/src/features/cloud-data/records';

function query(sql: string) {
    return execFileSync('docker', [
        'exec', '-i', 'canvas-v1-migration-pg', 'psql', '-XAt',
        '-v', 'ON_ERROR_STOP=1', '-U', 'canvas', '-d', 'canvas_v1',
    ], { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}

function sqlText(value: string) {
    return `convert_from(decode('${Buffer.from(value).toString('hex')}','hex'),'UTF8')`;
}

try {
    query('BEGIN; LOCK TABLE canvas_records IN SHARE ROW EXCLUSIVE MODE; ROLLBACK;');
    const rows = query(`
        SELECT to_jsonb(record) FROM (
            SELECT r.user_id, r.domain, r.id, r.revision, r.deleted, r.data, r.media,
                ARRAY(SELECT m.storage_key FROM canvas_media m
                      WHERE m.user_id=r.user_id AND m.ready AND r.media ? m.id) AS available
            FROM canvas_records r ORDER BY r.user_id, r.domain, r.id
        ) record;
    `).trim().split('\n').filter(Boolean);

    const statements = ['BEGIN;', 'LOCK TABLE canvas_records IN SHARE ROW EXCLUSIVE MODE;'];
    for (const [index, line] of rows.entries()) {
        const { user_id: userId, available, ...input } = JSON.parse(line);
        const record = portableRecord(input);
        if (record.deleted) continue;
        const keys = new Set<string>(available);
        const unresolved = recordResources(record).some(ref => !keys.has(ref.key) && !keys.has(`v1:${archiveResourceId(ref)}`));
        if (available.length !== record.media.length || keys.size !== available.length || unresolved) {
            throw new Error(`第 ${index + 1} 条记录的媒体引用不完整`);
        }
        const where = `user_id=${sqlText(userId)} AND domain=${sqlText(record.domain)} AND id=${sqlText(record.id)} AND revision=${record.revision} AND NOT deleted`;
        const oldData = `${sqlText(JSON.stringify(input.data))}::jsonb`;
        const newData = `${sqlText(JSON.stringify(record.data))}::jsonb`;
        statements.push(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM canvas_records WHERE ${where} AND data=${oldData})
            THEN RAISE EXCEPTION 'record changed during preflight'; END IF; END $$;`);
        statements.push(`UPDATE canvas_records SET data=${newData} WHERE ${where} AND data IS DISTINCT FROM ${newData};`);
    }
    statements.push('COMMIT;');
    const updated = Array.from(query(statements.join('\n')).matchAll(/^UPDATE (\d+)$/gm))
        .reduce((total, [, count]) => total + Number(count), 0);
    console.log(`validated=${rows.length} updated=${updated}`);
} catch (error) {
    // Keep database values, payload and subprocess output out of terminal logs.
    console.error('本地快照转换失败。', error instanceof Error ? error.name : 'Error');
    process.exitCode = 1;
}
