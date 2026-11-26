import {useState} from "react";
import {adminRequest,uploadPublicFile,type LibraryItem,type LibraryData,type ResourceKind} from "../../services/cloud/admin";
import {Button,Field,Input,fieldClass,useAction} from "./ui";
import {saveTutorial} from "../../services/cloud/tutorial-workflow-editor";
import {parseWorkflowDocument} from "../../services/cloud/tutorial-workflow-schema";
import {WorkflowDocumentEditor,initialWorkflowText} from "./workflow-document-editor";
export function LibraryEditor({kind,item,initialFormat,onClose,onSaved}:{kind:ResourceKind;item:LibraryItem|null;initialFormat?:LibraryData["format"];onClose:()=>void;onSaved:()=>void}) {
    const [data,setData]=useState<LibraryData>(item?.data||{title:"",description:"",coverUrl:"",tags:[],category:"",format:initialFormat||"markdown",assetKind:"text"});
    const [published,setPublished]=useState(item?.published??false),[position,setPosition]=useState(item?.position??0);
    const {busy,run}=useAction(onSaved);
    const [workflowText,setWorkflowText]=useState(()=>item?.data.workflow?JSON.stringify(item.data.workflow,null,2):initialWorkflowText());
    const [importing,setImporting]=useState(false);
    const set=(key:keyof LibraryData,value:unknown)=>setData(current=>({...current,[key]:value}));
    const text=(key:keyof LibraryData,label:string,required=false,multiline=false)=><Field key={key} label={label}>{multiline?<textarea required={required} className={fieldClass} rows={8} value={String(data[key]||"")} onChange={e=>set(key,e.target.value)}/>:<Input required={required} value={String(data[key]||"")} onChange={e=>set(key,e.target.value)}/>}</Field>;
    const upload=(file:File,cover:boolean)=>run(async()=>{
        const media=await uploadPublicFile(file);
        if(cover)set("coverUrl",media.url);
        else {
            let width=0,height=0;
            if(file.type.startsWith("image/")){const image=await createImageBitmap(file);width=image.width;height=image.height;image.close();}
            if(file.type.startsWith("video/")){
                const url=URL.createObjectURL(file),video=document.createElement("video");
                try{await new Promise<void>((resolve,reject)=>{video.onloadedmetadata=()=>resolve();video.onerror=()=>reject(new Error("无法读取视频尺寸"));video.src=url;});width=video.videoWidth;height=video.videoHeight;}
                finally{video.removeAttribute("src");video.load();URL.revokeObjectURL(url);}
            }
            setData(current=>({...current,mediaId:media.id,width,height,bytes:media.bytes,mimeType:media.mimeType}));
        }
    });
    return <form className="space-y-4 rounded-xl border border-border bg-card p-5" onSubmit={e=>{e.preventDefault();if(importing)return;void run(async()=>{
        if(kind==="tutorials") {
            const values=data.format==="workflow"?{...data,workflow:parseWorkflowDocument(JSON.parse(workflowText))}:data;
            await saveTutorial(values,published,position,item);
        } else await adminRequest(item?`/${kind}/${encodeURIComponent(item.id)}`:`/${kind}`,{data,published,position,...(item?{revision:item.revision}:{})},item?"PATCH":"POST");
        onClose();
    });}}><h2>{item?"编辑":"新增"}公共内容</h2><fieldset disabled={busy||importing} className="space-y-4">
        {text("title","标题",true)}{text("description","说明",kind==="skills")}{text("category","分类")}
        <Field label="标签（逗号分隔）"><Input value={data.tags.join(",")} onChange={e=>set("tags",e.target.value.split(/[,，]/).map(x=>x.trim()).filter(Boolean))}/></Field>
        {text("coverUrl","封面地址")}<Field label="上传封面"><input type="file" accept="image/*" onChange={e=>{if(e.target.files?.[0])void upload(e.target.files[0],true);e.target.value="";}}/></Field>
        {kind==="prompts"?<>{text("prompt","提示词",true,true)}{text("author","作者")}{text("sourceUrl","原文地址")}<Field label="参考图地址（每行一个）"><textarea className={fieldClass} value={data.referenceImageUrls?.join("\n")||""} onChange={e=>set("referenceImageUrls",e.target.value.split("\n").filter(Boolean))}/></Field></>:null}
        {kind==="tutorials"?<>
            <Field label="教程形式"><select className={fieldClass} value={data.format} onChange={e=>set("format",e.target.value)}><option value="markdown">Markdown</option><option value="link">链接</option><option value="workflow">节点流程</option></select></Field>
            {data.format==="workflow"?<WorkflowDocumentEditor value={workflowText} onChange={setWorkflowText} onTitle={title=>setData(current=>current.title?current:{...current,title})} onBusyChange={setImporting}/>:data.format==="link"?text("href","跳转地址",true):text("content","教程正文",true,true)}
        </>:null}
        {kind==="skills"?<>{text("name","技能标识（小写字母、数字、短横线）",true)}{text("instructions","技能正文",true,true)}{text("defaultPrompt","默认提示词")}</>:null}
        {kind==="assets"?<><Field label="素材类型"><select className={fieldClass} disabled={!!item} value={data.assetKind} onChange={e=>set("assetKind",e.target.value)}>{["text","image","video"].map((value,i)=><option key={value} value={value}>{["文本","图片","视频"][i]}</option>)}</select></Field>{data.assetKind==="text"?text("content","文本内容",true,true):<><Field label="上传媒体"><input type="file" accept={`${data.assetKind}/*`} onChange={e=>{if(e.target.files?.[0])void upload(e.target.files[0],false);e.target.value="";}}/></Field><Field label="媒体 ID"><Input required readOnly value={data.mediaId||""}/></Field></>}</>:null}
        <Field label="排序值"><Input type="number" required value={position} onChange={e=>setPosition(Number(e.target.value))}/></Field><label><input type="checkbox" checked={published} onChange={e=>setPublished(e.target.checked)}/> 发布到公共库</label>
        <div className="flex gap-2"><Button type="submit">{published?"保存并发布":"保存草稿"}</Button><Button type="button" variant="outline" onClick={onClose}>取消</Button></div>
    </fieldset></form>;
}
