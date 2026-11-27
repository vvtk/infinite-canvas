import {toast as message} from "sonner";
import {Tabs,TabsList,TabsTrigger} from "@infinite-canvas/plugin-sdk/ui/tabs";
import {AdminDrawer} from "./admin-controls";
import {Button,Input} from "./ui";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";


import {channels} from "../../services/channels/runtime";
import type {ModelChannel} from "@infinite-canvas/shared/channels";

// Channel model selector: fetch upstream models or add them manually, then include checked models in the channel list.
export function AdminModelSelect({ channel, selectedNames, onConfirm, onClose, catalog }: { catalog?: string[]; channel: ModelChannel | null; selectedNames: string[]; onConfirm: (names: string[]) => void; onClose: () => void }) {
    const [existing] = useState(catalog ?? selectedNames);
    const [fetched, setFetched] = useState<string[]>([]);
    const [selected, setSelected] = useState(()=>new Set(selectedNames));
    const [activeTab, setActiveTab] = useState(selectedNames.length?"existing":"new");
    const [search, setSearch] = useState("");
    const [manual, setManual] = useState("");
    const [loading, setLoading] = useState(false);

    const pending=useRef<AbortController|null>(null);
    useEffect(()=>()=>pending.current?.abort(),[]);

    const currentList = catalog ?? (activeTab === "new" ? fetched : existing);
    const visibleList = useMemo(() => {
        const keyword = search.trim().toLowerCase();
        return keyword ? currentList.filter((name) => name.toLowerCase().includes(keyword)) : currentList;
    }, [currentList, search]);
    const visibleSelectedCount = visibleList.filter((name) => selected.has(name)).length;

    const toggle = (name: string, checked: boolean) =>
        setSelected((current) => {
            const next = new Set(current);
            if (checked) next.add(name);
            else next.delete(name);
            return next;
        });

    const selectVisible = (checked: boolean) =>
        setSelected((current) => {
            const next = new Set(current);
            visibleList.forEach((name) => (checked ? next.add(name) : next.delete(name)));
            return next;
        });

    const addManual = () => {
        const name = manual.trim();
        if (!name) return;
        if (!fetched.includes(name) && !existing.includes(name)) setFetched((current) => [name, ...current]);
        setSelected((current) => new Set(current).add(name));
        setManual("");
        setActiveTab(existing.includes(name)?"existing":"new");
    };

    const fetchModels = async () => {
        const group=channel?.groups[0];
        if(!channel||!group||pending.current)return;
        const controller=new AbortController();
        pending.current=controller;
        setLoading(true);
        try{
            const models=await channels.listModels(channel,group,"openai",controller.signal);
            if(controller.signal.aborted)return;
            setFetched(current=>[...new Set([...current,...models])]);
            setActiveTab("new");
            message.success(`已拉取 ${models.length} 个模型`);
        }catch(error){if(!controller.signal.aborted)message.error(error instanceof Error?error.message:"拉取模型失败");}
        finally{pending.current=null;if(!controller.signal.aborted)setLoading(false);}
    };

    const confirm = () => {
        const ordered = [...existing, ...fetched].filter((name, index, list) => list.indexOf(name) === index).filter((name) => selected.has(name));
        onConfirm(ordered);
        onClose();
    };

    return (
        <AdminDrawer title={catalog ? "管理系统可用模型" : "选择渠道模型"} open wide onClose={onClose}>
            <div className="flex flex-wrap items-center gap-3">
                <Input className="w-auto min-w-40 flex-1" aria-label="搜索模型" value={search} onChange={event=>setSearch(event.target.value)} placeholder="搜索模型"/>
                {!catalog && <><Input className="w-auto min-w-40 flex-1" aria-label="输入模型名称" value={manual} onChange={event=>setManual(event.target.value)} onKeyDown={event=>{if(event.key==="Enter")addManual();}} placeholder="输入模型名称"/>
                <Button onClick={addManual}>增加模型</Button>
                <Button variant="outline" disabled={loading||!channel?.groups.length} onClick={() => void fetchModels()}><RefreshCw/>
                    {loading?"正在拉取…":"拉取模型列表"}
                </Button></>}
            </div>
            {!catalog && <><div className="mt-2 text-xs text-muted-foreground">{channel?"如果上游不提供模型列表，可以手动增加模型名称。":"当前账号暂无登录渠道，可以手动增加模型名称。"}</div>

            <Tabs className="my-3" value={activeTab} onValueChange={setActiveTab}>
                <TabsList><TabsTrigger value="new">新获取的模型 ({fetched.length})</TabsTrigger><TabsTrigger value="existing">已有的模型 ({existing.length})</TabsTrigger></TabsList>
            </Tabs></>}

            <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">当前列表已选择 {visibleSelectedCount} / {visibleList.length}</span>
                <div className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={!visibleList.length} onClick={() => selectVisible(true)}>
                        全选当前列表
                    </Button>
                    <Button size="sm" variant="outline" disabled={!visibleSelectedCount} onClick={() => selectVisible(false)}>
                        取消当前列表
                    </Button>
                </div>
            </div>

            {visibleList.length ? (
                <div className="grid grid-cols-1 gap-x-8 gap-y-3 md:grid-cols-2">
                    {visibleList.map((name) => (
                        <label key={name} className="flex items-center gap-2"><input type="checkbox" checked={selected.has(name)} onChange={event=>toggle(name,event.target.checked)}/>
                            <span className="truncate" title={name}>
                                {name}
                            </span>
                        </label>
                    ))}
                </div>
            ) : (
                <div className="py-8 text-center text-sm text-muted-foreground">{catalog ? "没有匹配的目录模型。" : activeTab==="new"?"拉取模型列表或手动增加模型名称。":"暂无已选择的模型。"}</div>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                <p className="text-xs text-muted-foreground">已选择 {selected.size} / {new Set([...existing,...fetched]).size}</p>
                <div className="flex gap-2"><Button variant="outline" onClick={onClose}>取消</Button><Button onClick={confirm}>确定</Button></div>
            </div>
        </AdminDrawer>
    );
}
