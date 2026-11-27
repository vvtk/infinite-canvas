import { useState } from "react";
import { toast as message } from "sonner";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { AdminConfirm, AdminDrawer, AdminTable } from "./admin-controls";
import { Button, Field, fieldClass } from "./ui";
import { createStorageTask, storageBytes, type RestorePreview, type StoragePool } from "../../services/cloud/storage";

export default function RestoreDialog({ preview, pools, defaultPoolId, onClose, onCreated }: { preview: RestorePreview; pools: StoragePool[]; defaultPoolId: string | null; onClose: () => void; onCreated: () => void }) {
    const [confirming,setConfirming]=useState(0);
    const [target, setTarget] = useState(pools.find(pool=>pool.writable&&pool.id===defaultPoolId)?.id??pools.find(pool=>pool.writable)?.id??"");
    const [selected, setSelected] = useState<string[]>(preview.entries.filter(item => item.state === "missing" && item.kind !== "logo").map(item => item.key));
    const [saving, setSaving] = useState(false);
    const restore = async () => {
        if (saving) return;
        if (!target) { message.error("请选择恢复目标池"); return; }
        setSaving(true);
        try {
            await createStorageTask({ kind: "restore", backupId: preview.backupId, previewId: preview.id, targetPoolId: target, selected });
            message.success("恢复任务已创建，请在任务记录中刷新进度"); onCreated(); onClose();
        } catch (error) { message.error(error instanceof Error ? error.message : "创建失败"); }
        finally { setSaving(false); }
    };
    const confirm = () => {
        const conflicts = preview.entries.filter(item => selected.includes(item.key) && item.state === "conflict");
        if (conflicts.length) setConfirming(conflicts.length);
        else void restore();
    };
    return <AdminDrawer title="恢复预览" open wide onClose={()=>{if(!saving)onClose();}}>
        <p className="mb-4 text-sm text-muted-foreground">默认只补缺失记录。勾选冲突项表示覆盖，Logo 需要单独勾选。备份中的媒体会恢复到所选池并保留原始归属，未选择的业务记录保持现状。</p>
        <Field label="恢复目标池"><select className={fieldClass} disabled={saving} value={target} onChange={event=>setTarget(event.target.value)}><option value="" disabled>选择允许写入的池</option>{pools.filter(pool=>pool.writable).map(pool=><option key={pool.id} value={pool.id}>{pool.name}</option>)}</select></Field>
        <AdminTable rowKey={row=>row.key} items={preview.entries} minWidth="min-w-[600px]" columns={[
            {title:"选择",render:(_,row)=><input type="checkbox" aria-label={`恢复 ${row.label}`} disabled={saving} checked={selected.includes(row.key)} onChange={event=>setSelected(keys=>event.target.checked?[...keys,row.key]:keys.filter(key=>key!==row.key))}/>},
            {title:"内容",render:(_,row)=>row.label},
            {title:"类型",render:(_,row)=>({record:"用户记录",library:"公共内容",logo:"站点 Logo"})[row.kind]},
            {title:"账号",render:(_,row)=>row.userId||"—"},
            {title:"当前状态",render:(_,row)=><Badge variant={row.state==="missing"?"secondary":"outline"}>{row.state==="missing"?(row.kind==="logo"?"缺失，需单独选择":"缺失，默认恢复"):"已有内容，默认保留"}</Badge>},
        ]}/>
        {preview.usage.length>0&&<>
            <p className="mb-3 mt-5 text-sm text-muted-foreground">配额预览按全部关联记录恢复的新增占用上界估算。执行时按所选记录检查，备份副本不计入用户配额。</p>
            <AdminTable rowKey={row=>row.userId} items={preview.usage} pagination={false} minWidth="min-w-[560px]" columns={[
                {title:"账号",render:(_,row)=>row.username},{title:"当前占用",render:(_,row)=>storageBytes(row.usedBytes)},
                {title:"额度",render:(_,row)=>storageBytes(row.quotaBytes)},{title:"预计新增上界",render:(_,row)=>storageBytes(row.estimatedAddedBytes)},
            ]}/>
        </>}
        <Button className="mt-4" disabled={saving||!target||!selected.length} onClick={confirm}>创建恢复任务</Button>
        <AdminConfirm title={`确认覆盖 ${confirming} 项现有内容？`} description="包含删除墓碑的记录将按选择恢复，私有记录生成新修订，公共内容恢复为未发布。执行前会检查修订号和配额。" open={!!confirming} busy={saving} onClose={()=>setConfirming(0)} onConfirm={restore}/>
    </AdminDrawer>;
}
