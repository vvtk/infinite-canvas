import { defaultComponents, defaultRemarkPlugins, type Components } from "streamdown";
import type { ArtifactScope } from "@infinite-canvas/shared/agent-artifact";
import { ArtifactContext, LinkedFile } from "@workbench/components/agent/agent-files";
import { MessageResponse } from "@workbench/components/ai-elements/message";

import { bundledLanguages, type BundledLanguage } from "shiki";
import type { CodeHighlighterPlugin } from "streamdown";
import { highlightCode } from "@workbench/components/ai-elements/code-block";

const code: CodeHighlighterPlugin = {
    name: "shiki", type: "code-highlighter",
    getSupportedLanguages: () => Object.keys(bundledLanguages),
    supportsLanguage: lang => Object.hasOwn(bundledLanguages, lang),
    getThemes: () => ["github-light", "github-dark"],
    highlight: ({ code, language }, callback) => highlightCode(code, language as BundledLanguage, callback),
};

type MarkdownNode = { type: string; url?: string; children?: MarkdownNode[] };
function localFileRemark() {
    function visit(node: MarkdownNode) {
        const url = node.url;
        if (url && ["link", "image", "definition"].includes(node.type) && !/^(?:#|\/\/)/.test(url)) {
            const local = /^(?:[a-z]:[\\/]|file:|data:image\/|blob:)/i.test(url) || !/^[a-z][\w+.-]*:/i.test(url);
            if (local) {
                let source = url;
                if (!/^(?:data:|file:|blob:)/i.test(url)) {
                    try { source = decodeURIComponent(url); } catch { /* 文件名可以包含百分号 */ }
                }
                node.url = `streamdown:artifact/${encodeURIComponent(source)}`;
            }
        }
        node.children?.forEach(visit);
    }
    return visit;
}
const remarkPlugins = [...Object.values(defaultRemarkPlugins), localFileRemark];

function sourceFromUrl(value: unknown) {
    if (typeof value !== "string" || !value.startsWith("streamdown:artifact/")) return;
    try { return decodeURIComponent(value.slice("streamdown:artifact/".length)); } catch { return; }
}

const components: Components = {
    a: (props) => {
        const source = sourceFromUrl(props.href);
        return source ? <LinkedFile key={source} source={source} /> : <defaultComponents.a {...props} />;
    },
    img: (props) => {
        const source = sourceFromUrl(props.src);
        return source ? <LinkedFile key={source} source={source} /> : <defaultComponents.img {...props} />;
    },
};

export function AgentMarkdown({ text, running, scope }: { text: string; running?: boolean; scope?: ArtifactScope }) {
    const content = <MessageResponse className="agent-streamdown min-w-0 wrap-anywhere whitespace-normal" isAnimating={running} lineNumbers={false}
        remarkPlugins={remarkPlugins} plugins={{ code }} parseIncompleteMarkdown={false} skipHtml
        components={components}
        controls={{ code: { copy: true, download: true }, table: { copy: true, download: true, fullscreen: true } }}
        translations={{ copyCode: "复制代码", copied: "已复制", copyLink: "复制链接", downloadFile: "下载代码", downloadTable: "下载表格", copyTable: "复制表格" }}>{text}</MessageResponse>;
    return scope ? <ArtifactContext.Provider value={scope}>{content}</ArtifactContext.Provider> : content;
}
