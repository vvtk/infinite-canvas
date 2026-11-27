import { useId, type ReactNode } from "react";
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from "@infinite-canvas/plugin-sdk/ui/select";
import {Switch} from "@infinite-canvas/plugin-sdk/ui/switch";
import {Textarea} from "@infinite-canvas/plugin-sdk/ui/textarea";
import {Input} from "./ui";
import { audioFormatOptions, audioVoiceOptions } from "../../lib/audio-generation";
import { computeMediaSize, inferMediaRatio, inferMediaScale, mediaScaleOptions } from "../../lib/media-size";
import type { SystemModel, SystemPreferences } from "../../../../../shared/system-channel";

export function SystemPreferencesForm({value,models,onChange}:{
    value:SystemPreferences;
    models:SystemModel[];
    onChange:<K extends keyof SystemPreferences>(key:K,value:SystemPreferences[K])=>void;
}){
    const field=(key:keyof SystemPreferences,label:string,control:ReactNode)=><label key={key} className="block min-w-0 space-y-2 text-sm"><span className="block leading-[22px]">{label}</span>{control}</label>;
    const select = <K extends keyof SystemPreferences>(key:K,options:Option[])=><PreferenceSelect value={String(value[key])} options={options} onChange={next=>onChange(key,next as SystemPreferences[K])}/>;
    const number = (key: "count" | "canvasImageCount" | "videoSeconds" | "audioSpeed", min: number, max: number, step = 1) => <Input type="number" value={value[key]} min={min} max={max} step={step} onChange={event=>onChange(key,event.target.value)} onBlur={event=>{const parsed=event.target.valueAsNumber;const next=Number.isFinite(parsed)?Math.min(max,Math.max(min,parsed)):min;onChange(key,String(next));}}/>;
    return <div className="generation-workspace-controls space-y-8">
        <section><h2 className="mb-2 text-sm font-semibold">默认模型</h2><div className="grid gap-x-4 gap-y-8 md:grid-cols-2">
            {(["image", "video", "text", "audio"] as const).map((capability, index) => {
                const key = `${capability}Model` as const;
                return field(key, ["默认生图模型", "默认视频模型", "默认文本模型", "默认音频模型"][index], <PreferenceSelect value={value[key]} options={[{value:"",label:"请选择模型"},...models.filter(model=>model.capability===capability).map(model=>({label:model.name,value:model.name}))]} onChange={next=>onChange(key,next)}/>);
            })}
        </div></section>
        <section className="space-y-4"><h2 className="text-sm font-semibold">生图</h2><div className="grid gap-4 md:grid-cols-2">
            {field("canvasImageCount", "画布默认生图张数", number("canvasImageCount", 1, 15))}
            {field("count", "工作台默认生图张数", number("count", 1, 15))}
            {field("quality", "图片质量", select("quality", ["auto", "low", "medium", "high", "xhigh", "max"].map((item, index) => ({ value: item, label: ["自动", "低", "中", "高", "极高", "最高"][index] }))))}
            {field("background", "图片背景", select("background", [{ value: "", label: "自动" }, { value: "transparent", label: "透明" }, { value: "opaque", label: "不透明" }]))}
            {field("size", "图片分辨率与比例", <span className="flex gap-2"><PreferenceSelect label="图片分辨率" value={inferMediaScale(value.size)} options={mediaScaleOptions.map(scale => ({ value: scale, label: scale === "auto" ? "自动" : scale.toUpperCase() }))} onChange={scale => onChange("size", computeMediaSize(scale, inferMediaRatio(value.size)))} /><PreferenceSelect label="图片比例" value={inferMediaRatio(value.size)} options={["auto", "1:1", "2:3", "3:2", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21"].map(ratio => ({ value: ratio, label: ratio === "auto" ? "自动比例" : ratio }))} onChange={ratio => onChange("size", computeMediaSize(inferMediaScale(value.size), ratio))} /></span>)}
            {field("returnBase64", "图片返回 Base64", <Switch checked={value.returnBase64} onCheckedChange={next => onChange("returnBase64", next)} />)}
        </div>
        <p className="text-xs text-muted-foreground">Base64 仅用于支持 response_format 的 OpenAI 图片接口；gpt-image 与 Gemini 按其协议处理。</p>
        {field("imageSystemPrompt", "生图系统提示词", <Textarea rows={3} value={value.imageSystemPrompt} onChange={event => onChange("imageSystemPrompt", event.target.value)} placeholder="调用时加入，不改写输入框原文" />)}</section>
        <section className="space-y-4"><h2 className="text-sm font-semibold">视频</h2><div className="grid gap-4 md:grid-cols-2">
            {field("videoSeconds", "视频时长（秒）", number("videoSeconds", 4, 30))}
            {field("vquality", "视频分辨率", select("vquality", ["480", "720", "1080"].map(resolution => ({ value: resolution, label: `${resolution}p` }))))}
            {field("videoMode", "视频生成模式", select("videoMode", [{ value: "frames", label: "首尾帧" }, { value: "reference", label: "全能参考" }]))}
            {field("videoGenerateAudio", "视频音频生成", <Switch checked={value.videoGenerateAudio === "true"} onCheckedChange={next => onChange("videoGenerateAudio", String(next))} />)}
            {field("videoWatermark", "视频水印", <Switch checked={value.videoWatermark === "true"} onCheckedChange={next => onChange("videoWatermark", String(next))} />)}
        </div>
        {field("videoSystemPrompt", "视频系统提示词", <Textarea rows={3} value={value.videoSystemPrompt} onChange={event => onChange("videoSystemPrompt", event.target.value)} placeholder="调用时加入，不改写输入框原文" />)}</section>
        <section className="space-y-4"><h2 className="text-sm font-semibold">文本</h2><div className="grid gap-4 md:grid-cols-2">
            {field("reasoningEffort", "文本推理强度", select("reasoningEffort", ["auto", "low", "medium", "high", "xhigh"].map((effort, index) => ({ value: effort, label: ["自动", "低", "中", "高", "极高"][index] }))))}
            {field("streamText", "文本流式传输", <Switch checked={value.streamText} onCheckedChange={next => onChange("streamText", next)} />)}
        </div>
        {field("textSystemPrompt", "文本 / 问答系统提示词", <Textarea rows={3} value={value.textSystemPrompt} onChange={event => onChange("textSystemPrompt", event.target.value)} placeholder="调用时加入，不改写输入框原文" />)}</section>
        <section className="space-y-4"><h2 className="text-sm font-semibold">音频</h2><div className="grid gap-4 md:grid-cols-2">
            {field("audioVoice", "默认音频声音", <PreferenceSelect value={value.audioVoice} options={audioVoiceOptions.some(option=>option.value===value.audioVoice)?audioVoiceOptions:[{value:value.audioVoice,label:value.audioVoice},...audioVoiceOptions]} onChange={next => onChange("audioVoice", next)} />)}
            {field("audioFormat", "默认音频格式", select("audioFormat", audioFormatOptions))}
            {field("audioSpeed", "默认音频语速", number("audioSpeed", 0.25, 4, 0.05))}
        </div>
        {field("audioInstructions", "默认音频指令", <Textarea rows={2} value={value.audioInstructions} onChange={event => onChange("audioInstructions", event.target.value)} placeholder="例如：自然、温暖、适合旁白" />)}</section>
        {field("nodeRegenerateBehavior", "已有内容的节点再次生成时", select("nodeRegenerateBehavior",[{value:"overwrite",label:"覆盖当前节点"},{value:"new-node",label:"新建衍生节点"}]))}
    </div>;
}

type Option={value:string;label:string};
function PreferenceSelect({value,options,onChange,label}:{value:string;options:Option[];onChange:(value:string)=>void;label?:string}){
    const id = useId();
    return <Select value={value || "preference:empty"} onValueChange={next => onChange(next === "preference:empty" ? "" : next)}><SelectTrigger id={id} aria-label={label} className="w-full min-w-0"><SelectValue placeholder="请选择" /></SelectTrigger><SelectContent>{options.map(option => <SelectItem key={option.value} value={option.value || "preference:empty"}>{option.label}</SelectItem>)}</SelectContent></Select>;
}
