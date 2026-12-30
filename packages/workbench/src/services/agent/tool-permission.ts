import { sketchupReadOnly, type SketchupOperation } from "@infinite-canvas/shared/sketchup";
import type { AgentPermissionMode } from "@infinite-canvas/shared/agent-runtime";

const reads = new Set([
    "canvas_get_state", "canvas_get_nodes", "canvas_list_models", "canvas_list_references", "canvas_view_image",
    "generation_get_status", "assets_list", "artifact_list", "project_assets_search", "project_memory_search", "project_history_search",
    "list_documents", "inspect_document", "read_document", "view_document", "list_session_images", "view_session_image",
    "view_project_image", "send_images", "list_models", "update_plan", "autocad_inspect", "autocad_zoom",
    "cad_get_view", "cad_inspect", "cad_read_dxf", "cad_inspect_model", "cad_list_model_parts",
    "cad_find_model_surfaces", "cad_extract_model_edges", "cad_clip_model_edges", "cad_project_model_edges", "cad_read_geometry",
    "cad_plan", "cad_pause", "sketchup_plan", "sketchup_complete_analysis", "sketchup_pause", "sketchup_inspect_model",
    "sketchup_probe_geometry", "sketchup_inspect_materials", "sketchup_read_dxf", "sketchup_get_view", "sketchup_search_materials",
]);
const edits = new Set([
    "canvas_insert_media", "canvas_create_text_nodes", "artifact_create", "artifact_register", "artifact_package",
    "project_memory_save", "project_memory_update", "prepare_working_file", "autocad_draw", "autocad_layer", "autocad_save",
    "sketchup_create_layer", "sketchup_create_component", "sketchup_transform_component", "sketchup_set_material",
    "sketchup_chamfer_edges", "sketchup_fillet_edges", "sketchup_create_mortise_tenon", "sketchup_save",
    "cad_set_view", "cad_capture_view", "sketchup_capture_view", "cad_finish_plan", "cad_render_png", "sketchup_edit_materials", "sketchup_generate_glb",
    "sketchup_convert_dxf_to_glb", "sketchup_merge_models", "sketchup_import_model", "sketchup_set_view",
    "plugin_call_cadcraft_delegate", "plugin_call_sketchup-viewer_delegate", "plugin_call_autocad_delegate", "plugin_call_sketchup_delegate",
]);
const ordinaryOps = new Set(["add_node", "update_node", "move_nodes", "group_nodes", "ungroup_nodes", "set_group_members", "connect_nodes", "set_viewport", "select_nodes"]);

// 输入已由各工具的 schema 校验。未识别的工具或批量操作一律询问，不采信模型提供的风险等级。
export function needsToolApproval(mode: AgentPermissionMode, name: string, input: unknown, pluginId?: string) {
    if (mode === "full") return false;
    if (pluginId && pluginId !== "cadcraft" && pluginId !== "sketchup-viewer") return true;
    const args = (input ?? {}) as Record<string, unknown>;
    if (reads.has(name) || !pluginId && name.startsWith("plugin_read_")) return false;
    if (name.startsWith("sketchup_") && sketchupReadOnly.has(name.slice(9) as SketchupOperation) && !args.export_name) return false;
    // 卡片、服务端签发的 CAD 单次审批以及带预览的机位审批，继续走原来的专用入口。
    if (!pluginId && ["generate_image", "generate_video", "generate_audio", "autocad_native", "sketchup_confirm_camera"].includes(name)) return false;
    if (name === "autocad_edit") return (args.change as { kind?: string } | undefined)?.kind !== "delete" && mode === "ask";
    if (mode === "ask") return true;
    if (name === "canvas_apply_ops") return !Array.isArray(args.ops) || args.ops.some(op => !ordinaryOps.has(op.type));
    if (name === "canvas_create_generation_flow") return !!args.autoRun;
    if (name === "assets_add" || name === "add_asset") return !!args.imageUrl;
    if (name === "sketchup_boolean_operation") return args.delete_originals !== false;
    if (name === "sketchup_get_viewport_screenshot") return false;
    if (name === "cad_submit_dxf") return args.mode !== "new" && args.mode !== "append";
    return !edits.has(name);
}
