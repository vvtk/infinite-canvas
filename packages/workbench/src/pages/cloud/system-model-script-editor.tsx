import { javascript } from "@codemirror/lang-javascript";
import CodeMirror from "@uiw/react-codemirror";
import {Button} from "./ui";
import {Sheet,SheetContent,SheetDescription,SheetTitle} from "../../components/ui/sheet";
import {useThemeStore} from "../../stores/use-theme-store";
import {modelCapabilityLabels} from "../../constant/labels";
import {createCallScriptSource} from "@infinite-canvas/model-runtime/call-scripts/template";
import {builtinCallScripts} from "@infinite-canvas/model-runtime/call-scripts/builtin";
import { Copy } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useCopyText } from "../../hooks/use-copy-text";
import { getPluginAuthoringPrompt } from "../../services/api/model-plugin";
import type { ModelCapability } from "@infinite-canvas/shared/models";

function StepHeading({ index, title }: { index: number; title: string }) {
    return (
        <div className="mb-2 flex items-center gap-2">
            <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-medium text-primary-foreground">{index}</span>
            <span className="text-sm font-medium text-foreground">{title}</span>
        </div>
    );
}

function StepBlock({ index, title, children }: { index: number; title: string; children: ReactNode }) {
    return (
        <section className="border-b border-border px-5 py-4">
            <StepHeading index={index} title={title} />
            {children}
        </section>
    );
}

export function AdminModelScriptEditor({ capability, modelName, value, onSave, onClose }: { capability: ModelCapability; modelName: string; value: string; onSave: (script: string) => void; onClose: () => void }) {
    const copyText=useCopyText();
    const theme=useThemeStore(state=>state.theme);
    const [draft,setDraft]=useState(value);
    const templates=builtinCallScripts.filter(script=>script.capability===capability);
    const capabilityLabel=modelCapabilityLabels[capability];
    const hasScript = Boolean(draft.trim());

    return (
        <Sheet open onOpenChange={open=>{if(!open)onClose();}}>
        <SheetContent side="right" className="w-full gap-0 sm:max-w-none" aria-describedby="system-script-description">
            <div className="flex h-dvh max-h-dvh flex-col overflow-hidden">
                <header className="shrink-0 border-b border-border px-6 py-3 pr-12">
                    <SheetTitle>{capabilityLabel}调用脚本
                        {modelName ? ` · ${modelName}` : ""}</SheetTitle>
                    <SheetDescription id="system-script-description">留空使用系统默认调用。脚本随系统渠道配置保存。</SheetDescription>
                </header>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
                    <aside className="flex max-h-44 shrink-0 flex-col border-b border-border bg-muted/40 md:h-full md:max-h-none md:w-[360px] md:border-r md:border-b-0">
                        <div className="flex shrink-0 gap-2 border-b border-border/70 px-5 py-3 text-xs text-muted-foreground dark:text-muted-foreground">
                            <span>1. {"看懂规则"}</span>
                            <span>→</span>
                            <span>2. {"让外部 AI 写"}</span>
                            <span>→</span>
                            <span>3. {"粘贴保存"}</span>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-scroll overscroll-contain p-0">
                            <StepBlock index={1} title={"看懂规则"}>
                                <p className="mt-2 text-xs text-muted-foreground">使用 async function main(params)，由 V1 调用。模板包含参数、辅助方法和返回值说明。</p>
                            </StepBlock>
                            <StepBlock index={2} title={"让外部 AI 写"}>
                                <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-5 text-muted-foreground">
                                    <li>点击下方按钮，复制本页的变量、返回要求和写法说明。</li>
                                    <li>打开 ChatGPT、Claude 或其他 AI，先粘贴说明，再附上你要对接的接口文档。</li>
                                    <li>把 AI 返回的脚本粘贴到右侧编辑器，确认后保存。</li>
                                </ol>
                                <p className="mt-2 text-[11px] leading-5 text-muted-foreground">复制内容包含当前模型、返回要求、全部可用变量和写法约束，不会带上 API Key 原文。</p>
                                <Button
                                    className="mt-3"
                                    onClick={() => copyText(getPluginAuthoringPrompt(capability, modelName, draft), "写脚本说明已复制，请到你的 AI 里粘贴")}
                                >
                                    <Copy/>复制写脚本说明
                                </Button>
                            </StepBlock>
                            <StepBlock index={3} title="粘贴保存">
                                <p className="text-xs text-muted-foreground">可以先插入 V1 模板，或直接粘贴脚本。保存后，回到模型列表提交系统渠道配置。</p>
                            </StepBlock>
                        </div>
                    </aside>
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
                        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2.5">
                            <div>
                                <div className="text-sm font-medium text-foreground">脚本编辑器</div>
                                <div className="text-xs text-muted-foreground">把外部 AI 写好的脚本粘贴到这里，也可以先插入模板再改。</div>
                            </div>
                            <span className="shrink-0 text-[11px] text-muted-foreground">{hasScript ? "已填写自定义脚本" : "当前使用系统默认调用"}</span>
                        </div>
                        <div className="min-h-0 flex-1 overflow-hidden">
                            <CodeMirror
                                value={draft}
                                onChange={setDraft}
                                height="100%"
                                theme={theme}
                                extensions={[javascript()]}
                                placeholder={"// 把外部 AI 写好的脚本粘贴到这里；留空则使用系统默认调用。"}
                                aria-label="调用脚本源码" style={{ height: "100%", fontSize: 13 }}
                                className="h-full [&_.cm-editor]:h-full [&_.cm-gutters]:border-none [&_.cm-scroller]:overflow-auto"
                            />
                        </div>
                    </div>
                </div>
                <footer className="flex max-h-[34vh] shrink-0 flex-wrap items-center justify-between gap-2 overflow-auto border-t border-border px-6 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-muted-foreground">从模板开始</span>
                        <Button size="sm" variant="outline" onClick={()=>setDraft(createCallScriptSource(capability))}>插入空白模板</Button>
                        {templates.map((template) => (
                            <Button key={template.id} size="sm" variant="outline" onClick={() => setDraft(template.source)}>
                                {template.name}
                            </Button>
                        ))}
                        <Button size="sm" variant="ghost" onClick={() => setDraft("")}>
                            {"恢复默认调用"}
                        </Button>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button variant="outline" onClick={onClose}>取消</Button>
                        <Button
                            onClick={() => {
                                onSave(draft.trim());
                                onClose();
                            }}
                        >
                            保存脚本
                        </Button>
                    </div>
                </footer>
            </div>
            </SheetContent>
        </Sheet>
    );
}
