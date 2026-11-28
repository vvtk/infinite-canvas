import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {toast as message} from "sonner";
import {Tabs,TabsContent,TabsList,TabsTrigger} from "@infinite-canvas/plugin-sdk/ui/tabs";
import {Badge} from "@infinite-canvas/plugin-sdk/ui/badge";
import {Switch} from "@infinite-canvas/plugin-sdk/ui/switch";
import {AdminConfirm,AdminDrawer,AdminTable} from "./admin-controls";
import {Button,Field,Status,fieldClass} from "./ui";
import { ArrowRightLeft, Database, HardDrive, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import {cloudSessionKey} from "../../services/cloud/runtime";
import { continueStorageTask, createStorageTask, deleteStorageBackup, deleteStoragePool, fetchStorageBackups, fetchStoragePools, fetchStorageTaskItems, fetchStorageTasks, previewStorageRestore, saveStoragePolicy, saveStoragePool, storageBytes, storagePoolInput, testStoragePool, type RestorePreview, type StoragePool, type StorageTask, type StorageTaskInput } from "../../services/cloud/storage";
import PoolEditor from "./pool-editor";
import RestoreDialog from "./restore-dialog";

const taskLabels = { migration: "迁移", backup: "备份", restore: "恢复", cleanup: "清理源副本", "delete-backup": "删除备份" };
const taskStates = { pending: "待执行", running: "执行中", failed: "已暂停", completed: "已完成" };
const backupStates = { building: "备份中", ready: "可恢复", deleting: "删除中", deleted: "已删除" };
const date = (value: string) => new Date(value).toLocaleString("zh-CN");

export function StoragePage() {
    const accountId=cloudSessionKey();
    const [confirmation,setConfirmation]=useState<{title:string;description:string;submit:()=>Promise<boolean>}|null>(null);
    const poolsQuery = useQuery({ queryKey: ["admin", "storage", "pools", accountId], queryFn: fetchStoragePools });
    const backupsQuery = useQuery({ queryKey: ["admin", "storage", "backups", accountId], queryFn: fetchStorageBackups });
    const tasksQuery = useQuery({ queryKey: ["admin", "storage", "tasks", accountId], queryFn: fetchStorageTasks });
    const [tab, setTab] = useState("pools"), [busy, setBusy] = useState(false);
    const [editor, setEditor] = useState<{ pool?: StoragePool } | null>(null);
    const [operation, setOperation] = useState<"migration" | "backup" | null>(null);
    const [preview, setPreview] = useState<RestorePreview | null>(null);
    const [detail, setDetail] = useState<StorageTask | null>(null);
    const detailQuery = useQuery({ queryKey: ["admin", "storage", "task", accountId, detail?.id], queryFn: () => fetchStorageTaskItems(detail!.id), enabled: !!detail });
    const pools = poolsQuery.data?.items || [], policy = poolsQuery.data?.policy;
    const poolName = (id: string | null) => pools.find(pool => pool.id === id)?.name || id || "—";
    const refresh = async () => { await Promise.all([poolsQuery.refetch(), backupsQuery.refetch(), tasksQuery.refetch()]); };
    const perform = async (action: () => Promise<unknown>, success: string) => {
        setBusy(true);
        try { await action(); message.success(success); await refresh(); return true; }
        catch (error) { message.error(error instanceof Error ? error.message : "操作失败"); return false; }
        finally { setBusy(false); }
    };
    const launch = async (input: StorageTaskInput) => {
        const ok = await perform(() => createStorageTask(input), "维护任务已创建，请刷新查看进度");
        if (ok) { setOperation(null); setTab("tasks"); }
    };
    const openOperation=setOperation;
    const previewBackup = async (id: string) => {
        setBusy(true);
        try { setPreview(await previewStorageRestore(id)); }
        catch (error) { message.error(error instanceof Error ? error.message : "读取预览失败"); }
        finally { setBusy(false); }
    };
    const submitOperation=async(form:HTMLFormElement)=>{
        const values=new FormData(form),sourcePoolId=String(values.get("sourcePoolId")),targetPoolId=String(values.get("targetPoolId"));
        if(sourcePoolId===targetPoolId){message.error("源池和目标池不能相同");return;}
        if(operation)await launch({kind:operation,sourcePoolId,targetPoolId});
    };
    const changeDefault = (id: string) => policy && perform(() => saveStoragePolicy({ ...policy, defaultPoolId: id }), "默认写入池已更新");
    const tasks = tasksQuery.data?.items || [], active = tasks.some(task => task.status === "pending" || task.status === "running");
    const errors = [poolsQuery.error, backupsQuery.error, tasksQuery.error].filter(Boolean);
    return <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
            <div><h1 className="flex items-center gap-2 text-lg font-semibold"><HardDrive className="size-5" />存储管理</h1><p className="mt-1 text-sm text-muted-foreground">管理云端媒体、存储池和恢复副本。所有用量仅统计本项目登记数据。</p></div>
            <Button variant="outline" disabled={poolsQuery.isFetching || backupsQuery.isFetching || tasksQuery.isFetching} onClick={() => void refresh()}><RefreshCw/>刷新</Button>
        </div>
        {errors.length ? <Status loading={false} error={errors.map(error => error?.message).join("；")}/> : null}
        <section className="rounded-2xl bg-card p-5 sm:p-6">
            <Tabs value={tab} onValueChange={setTab}>
                <TabsList className="mb-4"><TabsTrigger value="pools"><Database/>OSS 池</TabsTrigger><TabsTrigger value="backups"><ShieldCheck/>备份</TabsTrigger><TabsTrigger value="tasks">任务记录</TabsTrigger></TabsList>
                <TabsContent value="pools" className="space-y-5">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                        <div className="flex flex-wrap gap-4">
                            <Field label="新上传分配"><select className={fieldClass} value={policy?.mode??"single"} disabled={busy||!policy?.defaultPoolId} onChange={event=>{const mode=event.target.value==="round-robin"?"round-robin":"single";if(policy)void perform(()=>saveStoragePolicy({...policy,mode}),"写入分配策略已更新");}}><option value="single">指定默认池</option><option value="round-robin">等权轮询</option></select></Field>
                            <Field label="默认写入池"><select className={fieldClass} value={policy?.defaultPoolId??""} disabled={busy||!policy} onChange={event=>void changeDefault(event.target.value)}><option value="" disabled>添加可写存储池后设置</option>{pools.filter(pool=>pool.writable).map(pool=><option key={pool.id} value={pool.id}>{pool.name}</option>)}</select></Field>
                        </div>
                        <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy||active||pools.length<2} onClick={()=>openOperation("migration")}><ArrowRightLeft/>迁移</Button><Button variant="outline" disabled={busy||active||pools.length<2} onClick={()=>openOperation("backup")}><ShieldCheck/>备份</Button><Button disabled={busy} onClick={()=>setEditor({})}><Plus/>添加存储池</Button></div>
                    </div>
                    <p className="text-sm text-muted-foreground">只向允许新上传的池分配文件；切换策略不搬动历史文件，单次上传选定后不自动切池。停止写入不影响已有文件读取。</p>
                    <Status loading={poolsQuery.isPending}/>
                    {!poolsQuery.isPending&&!pools.length&&<p className="text-sm text-muted-foreground">尚未配置云端存储池</p>}
                    <AdminTable rowKey={pool=>pool.id} items={pools} minWidth="min-w-[1320px]" columns={[
                        { title: "存储池", render: (_, pool) => <div><div className="font-medium">{pool.name} {policy?.defaultPoolId === pool.id ? <Badge>默认</Badge> : null}</div><div className="mt-1 text-xs text-muted-foreground">{pool.provider === "oss" ? "阿里云 OSS" : "S3 兼容"} · {pool.region}</div></div> },
                        { title: "Bucket / 前缀", render: (_, pool) => <div className="max-w-52"><div className="truncate">{pool.bucket}{pool.prefix ? ` / ${pool.prefix}` : ""}</div><div className="mt-1 truncate text-xs text-muted-foreground">{pool.publicEndpoint}</div></div> },
                        { title: "允许新上传", render: (_, pool) => <Switch checked={pool.writable} disabled={busy || pool.id === policy?.defaultPoolId} aria-label={`允许 ${pool.name} 新上传`} onCheckedChange={writable => void perform(() => saveStoragePool({ ...storagePoolInput(pool), writable }, pool.id), writable ? "已允许新上传" : "已停止新上传")} /> },
                        { title: "媒体数", render: (_, pool) => pool.mediaCount }, { title: "业务占用", render: (_, pool) => storageBytes(pool.usedBytes) }, { title: "备份占用", render: (_, pool) => storageBytes(pool.backupBytes) },
                        { title: "容量概览", render: (_, pool) => {
                            const used = pool.usedBytes + pool.backupBytes;
                            return <div className="space-y-1"><div>总容量 {pool.capacityBytes === null ? "未设置" : `${(pool.capacityBytes / 1_000_000_000).toLocaleString("zh-CN", { maximumFractionDigits: 9 })} GB`}</div><div className="text-xs text-muted-foreground">已用 {storageBytes(used)}</div><div className="text-xs text-muted-foreground">估算剩余 {pool.capacityBytes === null ? "—" : storageBytes(Math.max(0, pool.capacityBytes - used))}{pool.capacityBytes !== null && used > pool.capacityBytes ? ` · 超出 ${storageBytes(used - pool.capacityBytes)}` : ""}</div></div>;
                        } },
                        { title: "操作", render: (_, pool) => <div className="flex flex-wrap gap-1"><Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditor({ pool })}>编辑</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => void perform(async () => { const result = await testStoragePool(pool.id); message.info(result.message); }, "连接测试完成")}>测试</Button>{pool.writable && policy?.defaultPoolId !== pool.id ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => void changeDefault(pool.id)}>设为默认</Button> : null}<Button variant="destructive" size="sm" disabled={busy} onClick={()=>setConfirmation({title:"删除存储池配置？",description:"有媒体、备份或任务引用时不能删除。删除默认池后需重新指定默认池，Bucket 保留。",submit:()=>perform(()=>deleteStoragePool(pool.id),"存储池配置已删除")})}>删除</Button></div> },
                    ]} />
                    <p className="text-xs text-muted-foreground">有效上传预留计入业务占用。剩余容量按手动配置的总容量减去业务及备份占用估算，仅供参考；总容量为本池独立预算，共享 Bucket 或套餐时请分别分配预算。迁移遗留副本、未完成恢复副本和桶内未登记对象不包含在这里；源副本仅通过已完成迁移任务单独清理。</p>
                </TabsContent>
                <TabsContent value="backups" className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-muted-foreground">备份媒体、关联业务记录和跨池依赖；不包含 OAuth 凭据或整站数据库。</p><Button disabled={busy || active || pools.length < 2} onClick={() => openOperation("backup")}>创建备份</Button></div>
                    <Status loading={backupsQuery.isPending}/>
                    <AdminTable rowKey={row=>row.id} items={backupsQuery.data?.items??[]} minWidth="min-w-[900px]" columns={[
                        { title: "备份", render: (_, row) => row.id }, { title: "源池", render: (_, row) => poolName(row.sourcePoolId) }, { title: "备份池", render: (_, row) => poolName(row.targetPoolId) },
                        { title: "状态", render: (_, row) => <Badge variant={row.status==="ready"?"secondary":"outline"}>{backupStates[row.status]}</Badge> },
                        { title: "媒体 / 记录", render: (_, row) => `${row.mediaCount} / ${row.recordCount}` }, { title: "占用", render: (_, row) => storageBytes(row.bytes) }, { title: "创建时间", render: (_, row) => date(row.createdAt) },
                        { title: "操作", render: (_, row) => <div className="flex flex-wrap gap-1"><Button size="sm" variant="ghost" disabled={busy || active || row.status !== "ready"} onClick={() => void previewBackup(row.id)}>恢复预览</Button><Button size="sm" variant="destructive" disabled={busy||active||row.status!=="ready"} onClick={()=>setConfirmation({title:"永久删除此备份？",description:"仅删除该备份专属对象和清单，在线文件保留。",submit:()=>perform(async()=>{await deleteStorageBackup(row.id);setTab("tasks");},"备份删除任务已创建")})}>删除</Button></div> },
                    ]} />
                </TabsContent>
                <TabsContent value="tasks" className="space-y-4">
                    <p className="text-sm text-muted-foreground">全站同时执行一个维护任务。失败或重启后保留进度，可手动继续。恢复冲突变化时需重新预览。</p>
                    <Status loading={tasksQuery.isPending}/>
                    <AdminTable rowKey={task=>task.id} items={tasks} minWidth="min-w-[1080px]" columns={[
                        { title: "任务", render: (_, task) => <div><span className="font-medium">{taskLabels[task.kind]}</span><div className="mt-1 max-w-28 truncate text-xs text-muted-foreground" title={task.id}>{task.id}</div></div> },
                        { title: "源池 → 目标池", render: (_, task) => <span>{poolName(task.sourcePoolId)} → {poolName(task.targetPoolId)}</span> },
                        { title: "状态", render: (_, task) => <Badge variant={task.status==="failed"?"destructive":"secondary"}>{taskStates[task.status]}</Badge> },
                        { title: "进度", render: (_, task) => <div><progress className="w-full accent-primary" aria-label="任务进度" max={100} value={task.total ? Math.round(task.completed / task.total * 100) : task.status === "completed" ? 100 : 0}/><div className="text-xs text-muted-foreground">{task.completed} / {task.total} · {storageBytes(task.completedBytes)} / {storageBytes(task.bytes)}</div></div> },
                        { title: "说明", render: (_, task) => task.error || "—" }, { title: "更新时间", render: (_, task) => date(task.updatedAt) },
                        { title: "操作", render: (_, task) => <div className="flex flex-wrap gap-1"><Button size="sm" variant="ghost" onClick={() => setDetail(task)}>明细</Button>{task.status === "failed" ? <Button size="sm" variant="ghost" disabled={busy || active} onClick={() => void perform(() => continueStorageTask(task.id), "任务已继续，请刷新查看进度")}>继续</Button> : null}{task.kind === "migration" && task.status === "completed" ? <Button size="sm" variant="ghost" disabled={busy||active} onClick={()=>setConfirmation({title:"清理此迁移任务的源副本？",description:"仅清理已完成迁移且无在线引用的源对象，已有签名失效后才允许删除。",submit:async()=>{const ok=await perform(()=>createStorageTask({kind:"cleanup",migrationTaskId:task.id}),"清理任务已创建");if(ok)setTab("tasks");return ok;}})}>清理源副本</Button> : null}</div> },
                    ]} />
                </TabsContent>
            </Tabs>
        </section>
        {editor&&<PoolEditor open pool={editor.pool} onClose={()=>setEditor(null)} onSaved={()=>void refresh()}/>}
        <AdminDrawer open={!!operation} title={operation==="migration"?"迁移媒体到其他池":"创建媒体及关联数据备份"} onClose={()=>{if(!busy)setOperation(null);}}>
            {operation&&<form className="space-y-4" onSubmit={event=>{event.preventDefault();void submitOperation(event.currentTarget);}}>
                <p className="text-sm text-muted-foreground">{operation==="migration"?"源池停止新上传，校验成功后逐个切换索引，保留源文件。迁移前请切换默认写入池。":"媒体及快照复制到独立备份目录，在线引用保持不变。跨池依赖自动纳入备份。"}</p>
                <fieldset className="space-y-4" disabled={busy}>
                    <Field label="源池"><select className={fieldClass} name="sourcePoolId" required defaultValue={pools.find(pool=>pool.id!==policy?.defaultPoolId)?.id??""}><option value="" disabled>选择源池</option>{pools.map(pool=><option key={pool.id} value={pool.id}>{pool.name}</option>)}</select></Field>
                    <Field label={operation==="migration"?"迁移目标池":"备份目标池"}><select className={fieldClass} name="targetPoolId" required defaultValue={policy?.defaultPoolId??""}><option value="" disabled>选择目标池</option>{pools.filter(pool=>operation==="backup"||pool.writable).map(pool=><option key={pool.id} value={pool.id}>{pool.name}</option>)}</select></Field>
                    <Button>创建任务</Button>
                </fieldset>
            </form>}
        </AdminDrawer>
        {preview ? <RestoreDialog key={preview.id} preview={preview} pools={pools} defaultPoolId={policy?.defaultPoolId || null} onClose={() => setPreview(null)} onCreated={() => { setTab("tasks"); void refresh(); }} /> : null}
        <AdminDrawer open={!!detail} title="任务对象明细" wide onClose={()=>setDetail(null)}>
            <div className="mb-4 flex items-center justify-between gap-3"><span className="truncate text-sm text-muted-foreground">{detail?.id}</span><Button size="sm" variant="outline" disabled={detailQuery.isFetching} onClick={()=>void detailQuery.refetch()}>刷新明细</Button></div>
            <Status loading={detailQuery.isFetching} error={detailQuery.error?.message}/>
            <AdminTable rowKey={row=>row.id} items={detailQuery.data?.items??[]} minWidth="min-w-[640px]" columns={[
                {title:"类型",render:(_,row)=>({private:"用户媒体",public:"公共媒体",manifest:"备份清单"} as Record<string,string>)[row.kind]??row.kind},
                {title:"媒体 ID",render:(_,row)=>row.mediaId},{title:"大小",render:(_,row)=>storageBytes(row.bytes)},
                {title:"状态",render:(_,row)=>({pending:"待处理",completed:"已复制并校验",cleaned:"已清理"} as Record<string,string>)[row.status]??row.status},
                {title:"源副本最早清理时间",render:(_,row)=>row.retireAfter?date(row.retireAfter):"—"},
            ]}/>
        </AdminDrawer>
        <AdminConfirm title={confirmation?.title??"确认操作"} description={confirmation?.description??""} open={!!confirmation} busy={busy} onClose={()=>setConfirmation(null)} onConfirm={async()=>{if(confirmation&&await confirmation.submit())setConfirmation(null);}}/>

    </div>;
}
