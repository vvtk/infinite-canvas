import {workflowGraphError,type WorkflowDocument} from "../../services/cloud/tutorial-workflow-types";
import {Json} from "./ui";

/** 公开文档的只读预览，不连接画布、不调用 bridge、不创建私人数据。 */
export function WorkflowDocumentPreview({workflow}:{workflow:WorkflowDocument}) {
    const error=workflowGraphError(workflow);
    if(error)return <p role="alert" className="text-destructive">{error}</p>;
    const nodeNames=new Map(workflow.nodes.map(node=>[node.id,node.title||node.id]));
    return <section className="space-y-4">
        <h3 className="font-medium">节点清单（{workflow.nodes.length}）</h3>
        <ol className="space-y-3">{workflow.nodes.map(node=><li key={node.id} className="space-y-2 rounded-lg border border-border p-3">
            <h4 className="font-medium">{node.title||node.id} · {node.type}</h4>
            <p className="break-all text-xs text-muted-foreground">ID：{node.id} · 位置 {node.position.x}, {node.position.y} · 尺寸 {node.width} × {node.height}</p>
            {workflow.models[node.id]?<p className="text-sm">模型：{workflow.models[node.id].name} · {workflow.models[node.id].capability}</p>:null}
            {node.metadata?<details><summary className="cursor-pointer text-sm">查看节点内容与参数</summary><Json value={node.metadata}/></details>:null}
        </li>)}</ol>
        <h3 className="font-medium">连接清单（{workflow.connections.length}）</h3>
        {workflow.connections.length?<ul className="space-y-2">{workflow.connections.map(edge=><li key={edge.id} className="break-words rounded-lg border border-border p-3 text-sm">{nodeNames.get(edge.fromNodeId)} → {nodeNames.get(edge.toNodeId)}<p className="break-all text-xs text-muted-foreground">{edge.id} · {edge.fromNodeId} → {edge.toNodeId}</p></li>)}</ul>:<p className="text-sm text-muted-foreground">暂无连接</p>}
        <p className="text-sm text-muted-foreground">此预览只展示公开节点和连接，不会创建或修改画布。</p>
    </section>;
}
