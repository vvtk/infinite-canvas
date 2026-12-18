import { MessageResponse } from "@workbench/components/ai-elements/message";

export function AgentMarkdown({ text, running }: { text: string; running?: boolean }) {
    return <MessageResponse className="agent-streamdown min-w-0 wrap-anywhere whitespace-normal" isAnimating={running} lineNumbers={false}
        controls={{ code: { copy: true, download: true }, table: { copy: true, download: true, fullscreen: true } }}
        translations={{ copyCode: "复制代码", copied: "已复制", copyLink: "复制链接", downloadFile: "下载代码", downloadTable: "下载表格", copyTable: "复制表格" }}>{text}</MessageResponse>;
}
