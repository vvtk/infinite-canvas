import { useState } from "react";
import { toast as message } from "sonner";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { AdminDrawer } from "./admin-controls";
import { Button, Field, Input, fieldClass } from "./ui";
import { saveStoragePool, storagePoolInput, type StoragePool, type StoragePoolInput } from "../../services/cloud/storage";

const validateEndpoint = (value: string) => {
    if (!value) return;
    try {
        const url = new URL(String(value));
        if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    } catch { throw new Error("请填写不带路径的 HTTP(S) 服务地址"); }
};

export default function PoolEditor({ open, pool, onClose, onSaved }: { open: boolean; pool?: StoragePool; onClose: () => void; onSaved: () => void }) {
    const [saving, setSaving] = useState(false);
    const initial = pool ? storagePoolInput(pool) : undefined;
    const [provider,setProvider]=useState(initial?.provider??"s3");
    const save = async (form:HTMLFormElement) => {
        if(saving)return;
        const fields=new FormData(form);
        const text=(key:string)=>String(fields.get(key)??"").trim();
        const capacity=text("capacity");
        const values:StoragePoolInput={provider,name:text("name"),endpoint:text("endpoint"),publicEndpoint:text("publicEndpoint"),region:text("region"),bucket:text("bucket"),prefix:text("prefix"),accessKey:String(fields.get("accessKey")??""),secretKey:String(fields.get("secretKey")??""),capacityBytes:capacity?Math.round(Number(capacity)*1_000_000_000):null,pathStyle:provider!=="s3"||fields.has("pathStyle"),writable:fields.has("writable")};
        setSaving(true);
        try {
            validateEndpoint(values.endpoint);
            validateEndpoint(values.publicEndpoint);
            await saveStoragePool({ ...values, prefix: values.prefix || "", accessKey: values.accessKey || "", secretKey: values.secretKey || "", pathStyle: values.pathStyle ?? true, revision: pool?.revision }, pool?.id);
            message.success("存储池已保存"); onSaved(); onClose();
        } catch (error) { message.error(error instanceof Error ? error.message : "保存失败"); }
        finally { setSaving(false); }
    };
    return <AdminDrawer title={pool?"编辑存储池":"添加存储池"} open={open} wide onClose={()=>{if(!saving)onClose();}}>
        <p className="mb-4 text-sm text-muted-foreground">凭据只保存在服务端，保存后不会回显。{pool?"凭据留空表示保留，轮换时需同时填写两项。已有媒体、备份或任务引用时，修改存储位置请新建池并迁移。":"请预先创建私有 Bucket，并允许本站来源通过 GET、POST、HEAD 跨域访问。连接测试只检查 Bucket 连接。"}</p>
        <form onSubmit={event=>{event.preventDefault();void save(event.currentTarget);}}><fieldset disabled={saving} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="名称"><Input name="name" required defaultValue={initial?.name} placeholder="例如：主存储、异地备份"/></Field>
                <Field label="协议"><select className={fieldClass} value={provider} onChange={event=>setProvider(event.target.value as StoragePoolInput["provider"])}><option value="s3">S3 兼容</option><option value="oss">阿里云 OSS 原生</option></select></Field>
            </div>
            <Field label="服务端 Endpoint"><Input name="endpoint" required type="url" defaultValue={initial?.endpoint} placeholder="https://…"/></Field>
            <p className="text-xs text-muted-foreground">{provider==="oss"?"填写区域 Endpoint，不含 Bucket 前缀。":"后端可访问的 HTTP(S) 服务地址，不带对象路径。"}</p>
            <Field label="浏览器访问 Endpoint"><Input name="publicEndpoint" required type="url" defaultValue={initial?.publicEndpoint} placeholder="https://…"/></Field>
            <p className="text-xs text-muted-foreground">HTTPS 站点请填写指向同一存储服务的 HTTPS 地址，不含 Bucket 或路径。仅更换为 HTTPS 入口无需迁移。</p>
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Region"><Input name="region" required defaultValue={initial?.region} placeholder={provider==="oss"?"oss-cn-hangzhou":"us-east-1"}/></Field>
                <Field label="Bucket"><Input name="bucket" required defaultValue={initial?.bucket}/></Field>
            </div>
            <Field label="对象前缀"><Input name="prefix" defaultValue={initial?.prefix} placeholder="例如 infinite-canvas"/></Field>
            <p className="text-xs text-muted-foreground">可留空，不要以 / 开头，不支持 . 或 .. 路径段。</p>
            <Field label="总容量（GB，可选）"><Input name="capacity" type="number" step="any" min={1/1_000_000_000} defaultValue={initial?.capacityBytes==null?"":initial.capacityBytes/1_000_000_000} placeholder="例如：200"/></Field>
            <p className="text-xs text-muted-foreground">1 GB = 10 亿字节。仅用于估算本池剩余容量，留空不估算。</p>
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Access Key ID"><Input name="accessKey" required={!pool} type="password" autoComplete="new-password" placeholder={pool?"留空保留":"请输入"}/></Field>
                <Field label="Secret Key"><Input name="secretKey" required={!pool} type="password" autoComplete="new-password" placeholder={pool?"留空保留":"请输入"}/></Field>
            </div>
            <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2"><Switch name="writable" defaultChecked={initial?.writable??true}/>允许新上传</label>
                {provider==="s3"&&<label className="flex items-center gap-2"><Switch name="pathStyle" defaultChecked={initial?.pathStyle??true}/>Path-style 寻址</label>}
            </div>
            <Button>保存</Button>
        </fieldset></form>
    </AdminDrawer>;
}
