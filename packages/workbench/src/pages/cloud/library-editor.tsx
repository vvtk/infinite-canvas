import {useRef,useState,type ComponentProps} from "react";
import {useNavigate} from "react-router-dom";
import {Dialog,DialogContent,DialogTitle} from "@infinite-canvas/plugin-sdk/ui/dialog";
import {tutorialSettings} from "../canvas/workflow-draft";
import {Streamdown} from "streamdown";
import {Switch} from "@infinite-canvas/plugin-sdk/ui/switch";
import {Textarea} from "@infinite-canvas/plugin-sdk/ui/textarea";
import {adminRequest,uploadPublicFile,type LibraryItem,type LibraryData,type ResourceKind} from "../../services/cloud/admin";
import {saveTutorial} from "../../services/cloud/tutorial-workflow-editor";
import {AdminDrawer} from "./admin-controls";
import {Button,Field,Input,fieldClass,useAction} from "./ui";

const names:Record<ResourceKind,string>={prompts:"提示词",tutorials:"教程",skills:"Skill",assets:"素材"};
export function ContentEditor({kind,item,onClose,onSaved}:{kind:ResourceKind;item:LibraryItem|null;onClose:()=>void;onSaved:()=>void}) {
    const [data,setData]=useState<LibraryData>(item?.data||{title:"",description:"",coverUrl:"",tags:[],category:"",format:"markdown",assetKind:"text"});
    const [published,setPublished]=useState(item?.published??false),[position,setPosition]=useState(item?.position??0);
    const {busy,run}=useAction(onSaved);
    const navigate=useNavigate();
    const opener=useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const [tags,setTags]=useState(data.tags.join("，"));
    const [preview,setPreview]=useState(false);
    const set=(key:keyof LibraryData,value:unknown)=>setData(current=>({...current,[key]:value}));
    const text=(key:keyof LibraryData,label:string,required=false,rows=0,attributes:ComponentProps<typeof Input>={})=><Field key={key} label={label}>{rows?<Textarea required={required} maxLength={attributes.maxLength} rows={rows} value={String(data[key]||"")} onChange={e=>set(key,e.target.value)}/>:<Input {...attributes} required={required} value={String(data[key]||"")} onChange={e=>set(key,e.target.value)}/>}</Field>;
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
    },false);
    const title=`${item?"编辑":"新增"}${names[kind]}`;
    const form=<form onSubmit={event=>{
            event.preventDefault();
            const values={...data,tags:tags.split(/[,，\n]/).map(value=>value.trim()).filter(Boolean),title:data.title.trim(),referenceImageUrls:data.referenceImageUrls?.map(url=>url.trim()).filter(Boolean)};
            if(kind==="tutorials"&&values.format==="workflow"){
                void navigate(`/canvas/workflow/${item?encodeURIComponent(item.id):"new"}`,{state:{workflow:{data:tutorialSettings(values),published,position}}});
                return;
            }
            void run(async()=>{
            if(!values.title)throw new Error("请输入标题");
            if(kind==="skills"&&(!values.description.trim()||/[<>]/.test(values.description)))throw new Error("技能说明不能为空或包含尖括号");
            if(kind==="assets"&&values.assetKind!=="text"&&!values.mediaId)throw new Error("请先上传媒体文件");
            if(kind==="tutorials"){
                await saveTutorial(values,published,position,item);
            }else{
                await adminRequest(item?`/${kind}/${encodeURIComponent(item.id)}`:`/${kind}`,{data:values,published,position,...(item?{revision:item.revision}:{})},item?"PATCH":"POST");
            }
            onClose();
        },false).then(saved=>{if(saved)onSaved();});}}>
            <fieldset disabled={busy} className="space-y-4">
                {text("title","标题",true,0,{maxLength:kind==="skills"?64:undefined})}
                {text("description","说明",kind==="skills",2,{maxLength:kind==="skills"?1024:undefined})}
                <div className="grid gap-4 sm:grid-cols-2">{text("category","分类")}<Field label="标签"><Input value={tags} placeholder="以逗号分隔" onChange={event=>setTags(event.target.value)}/></Field></div>
                {text("coverUrl","封面地址",false,0,{placeholder:"HTTP(S) 地址或上传封面"})}
                <div className="flex items-end gap-3"><Field label="上传封面"><Input type="file" accept={"image/*"} onChange={event=>{if(event.target.files?.[0])void upload(event.target.files[0],true);event.target.value="";}}/></Field>{data.coverUrl?<img src={data.coverUrl} alt="封面预览" className="size-14 rounded-lg object-cover"/>:null}</div>
                {kind==="prompts"&&<>
                    {text("prompt","提示词正文",true,8)}
                    <Field label="参考图地址"><Textarea rows={3} placeholder="每行一个 HTTP(S) 地址" value={data.referenceImageUrls?.join("\n")??""} onChange={event=>set("referenceImageUrls",event.target.value.split("\n"))}/></Field>
                    {text("author","作者")}{text("sourceUrl","原文地址")}
                </>}
                {kind==="tutorials"&&<>
                    <Field label="教程形式"><select className={fieldClass} value={data.format??"markdown"} onChange={event=>set("format",event.target.value)}><option value="markdown">Markdown 正文</option><option value="link">教程链接</option><option value="workflow">节点流程</option></select></Field>
                    {data.format==="workflow"?<p className="text-sm text-muted-foreground">在画布编辑节点、连线和示例媒体，保存后返回教程管理。</p>:data.format==="link"?text("href","跳转地址",true,0,{placeholder:"站内路径或 HTTP(S) 地址"}):<>
                        {text("content","Markdown 正文",true,12)}<Button type="button" variant="ghost" onClick={()=>setPreview(!preview)}>{preview?"收起预览":"预览正文"}</Button>
                        {preview&&<div className="rounded-xl border border-border p-4"><Streamdown>{data.content??""}</Streamdown></div>}
                    </>}
                </>}
                {kind==="skills"&&<>
                    {text("name","技能标识",true,0,{maxLength:64,pattern:"[a-z0-9]+(?:-[a-z0-9]+)*"})}
                    <p className="text-xs text-muted-foreground">小写字母、数字和短横线。用于本地 Agent 的技能目录名。</p>
                    {text("instructions","技能正文",true,12)}{text("defaultPrompt","默认提示词",false,3,{maxLength:1024})}
                    <p className="text-xs text-muted-foreground">非空时需包含 $技能标识，例如 $my-skill。</p>
                </>}
                {kind==="assets"&&<>
                    <Field label="素材类型"><select className={fieldClass} disabled={!!item} value={data.assetKind??"text"} onChange={event=>set("assetKind",event.target.value)}><option value="text">文本</option><option value="image">图片</option><option value="video">视频</option></select></Field>
                    {!data.assetKind||data.assetKind==="text"?text("content","文本内容",true,8):<>
                        <Field label="媒体文件"><Input readOnly value={data.mediaId??""} placeholder="上传后自动填写"/></Field>
                        <Field label="上传媒体"><Input type="file" accept={`${data.assetKind}/*`} onChange={event=>{if(event.target.files?.[0])void upload(event.target.files[0],false);event.target.value="";}}/></Field>
                    </>}
                </>}
                <div className="grid items-center gap-4 sm:grid-cols-2">
                    <Field label="排序"><Input type="number" required value={position} onChange={event=>setPosition(event.target.valueAsNumber)}/></Field>
                    <label className="flex items-center gap-2"><Switch checked={published} onCheckedChange={setPublished}/>发布到公共库</label>
                </div>
                <div className="flex justify-end gap-2">{kind==="tutorials"&&<Button type="button" variant="outline" onClick={onClose}>取消</Button>}<Button>{kind==="tutorials"&&data.format==="workflow"?"编辑节点流程":"保存"}</Button></div>
            </fieldset>
        </form>;
    if(kind!=="tutorials")return <AdminDrawer title={title} open wide onClose={onClose}>{form}</AdminDrawer>;
    return <Dialog open onOpenChange={open=>{if(!open&&!busy)onClose();}}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl" aria-describedby={undefined} onCloseAutoFocus={event=>{
            event.preventDefault();opener.current?.focus();
        }}>
            <DialogTitle className="pr-8">{title}</DialogTitle>
            {form}
        </DialogContent>
    </Dialog>;
}
