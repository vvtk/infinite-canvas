import {useState} from "react";
import {saveAs} from "file-saver";
import type {WorkArchive} from "@infinite-canvas/shared/work-archive";
import {assertCloudSession} from "../../services/cloud/runtime";
import {parseWorkflowDocument} from "../../services/cloud/tutorial-workflow-schema";
import {readTutorialArchive, workflowFromArchive} from "../../services/cloud/tutorial-workflow-editor";
import type {WorkflowDocument} from "../../services/cloud/tutorial-workflow-types";
import {WorkflowDocumentPreview} from "./workflow-document-preview";
import {Button,Field,fieldClass} from "./ui";

export function initialWorkflowText() {
    return JSON.stringify({version: 1, nodes: [{id: crypto.randomUUID(), type: "text", title: "文本节点", position: {x: 0, y: 0}, width: 320, height: 180, metadata: {content: "", status: "idle"}}], connections: [], models: {}, media: []}, null, 2);
}

/** 文档编辑单元独立于画布 bridge，不把管理保存责任交给画布代理。 */
export function WorkflowDocumentEditor({value,onChange,onTitle,onBusyChange}:{value:string;onChange:(value:string)=>void;onTitle:(title:string)=>void;onBusyChange:(busy:boolean)=>void}) {
    const [archive,setArchive]=useState<WorkArchive|null>(null);
    const [documentId,setDocumentId]=useState("");
    const [error,setError]=useState("");
    let workflow: WorkflowDocument | undefined, validation = "";
    try {workflow = parseWorkflowDocument(JSON.parse(value));}
    catch(error) {validation = error instanceof Error ? error.message : "流程 JSON 无效";}
    const read=async(file:File)=>{
        const session=assertCloudSession(undefined,true);
        onBusyChange(true);setError("");
        try {
            if(file.name.toLowerCase().endsWith(".json")) {
                const document=parseWorkflowDocument(JSON.parse(await file.text()));
                assertCloudSession(session,true);
                onChange(JSON.stringify(document,null,2));setArchive(null);
            } else {
                const result=await readTutorialArchive(file);
                assertCloudSession(session,true);
                setArchive(result);
                const entry=result.entries.find(entry=>entry.kind==="canvas");
                setDocumentId(entry?.kind==="canvas"?entry.document.id:"");
            }
        } catch(error) {setError(error instanceof Error?error.message:"读取失败");}
        finally {onBusyChange(false);}
    };
    const convert=async()=>{
        if(!archive||!confirm("将选中的画布转换为公共教程流程？引用的媒体会上传到公共存储；聊天记录不包含在教程中。"))return;
        onBusyChange(true);setError("");
        try {
            const result=await workflowFromArchive(archive,documentId);
            onChange(JSON.stringify(result.workflow,null,2));onTitle(result.title);setArchive(null);
        } catch(error) {setError(error instanceof Error?error.message:"转换失败");}
        finally {onBusyChange(false);}
    };
    const download=()=>{
        if(!workflow)return;
        saveAs(new Blob([JSON.stringify(workflow,null,2)],{type:"application/json"}),"tutorial-workflow.json");
    };
    return <section className="space-y-3">
        <h3 className="font-medium">节点流程文档</h3>
        <p className="text-sm text-muted-foreground">可编辑旧教程流程 JSON，或导入画布「导出当前画布」得到的 v1 ZIP。转换只支持内置文本、图片、视频、音频与分组；不包含聊天记录和私人渠道配置。媒体上传不会自动发布教程，保存时仍由服务端校验。</p>
        <Field label="导入流程 JSON 或 v1 画布 ZIP"><input type="file" accept=".json,.zip,application/json,application/zip" onChange={event=>{const file=event.target.files?.[0];event.target.value="";if(file)void read(file);}}/></Field>
        {archive?<div className="space-y-2 rounded-lg border border-border p-3"><Field label="选择画布"><select className={fieldClass} value={documentId} onChange={event=>setDocumentId(event.target.value)}>{archive.entries.flatMap(entry=>entry.kind==="canvas"?[<option key={entry.document.id} value={entry.document.id}>{entry.document.title||entry.document.id}</option>]:[])}</select></Field><Button type="button" onClick={()=>void convert()}>转换并上传公共媒体</Button><Button type="button" variant="outline" onClick={()=>setArchive(null)}>取消导入</Button></div>:null}
        <Field label="流程 JSON"><textarea spellCheck={false} className={`${fieldClass} font-mono`} rows={20} value={value} onChange={event=>onChange(event.target.value)}/></Field>
        {error?<p role="alert" className="text-destructive">{error}</p>:null}
        {validation?<p role="alert" className="text-destructive">{validation}</p>:<p role="status">文档有效：{workflow?.nodes.length} 个节点，{workflow?.connections.length} 条连接，{workflow?.media.length} 个公共媒体。</p>}
        <Button type="button" variant="outline" disabled={!workflow} onClick={download}>导出流程 JSON</Button>
        {workflow?<details><summary className="cursor-pointer text-sm">预览节点和连接</summary><WorkflowDocumentPreview workflow={workflow}/></details>:null}
    </section>;
}
