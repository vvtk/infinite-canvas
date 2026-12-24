import { z } from "zod";

export const sketchupOrigin = z.object({ canvasId: z.string().min(1), nodeId: z.string().min(1) }).strict();
export type SketchupOrigin = z.infer<typeof sketchupOrigin>;
export type SketchupModel = { id: string; name: string; origin?: SketchupOrigin };
export type SketchupState = { name?: string; connected?: boolean; status?: string; saved?: boolean };
const vector = z.array(z.number().finite()).length(3);
const id = z.union([z.string().min(1), z.number().int()]);
const name = z.string().trim().min(1);
const size = z.number().finite().positive();
const page = { limit: z.number().int().positive().optional(), offset: z.number().int().nonnegative().optional() };
// Use upstream wire names. File lifecycle and instance selection are host-only.
export const sketchupInputs = {
    list_scenes: z.object({}).strict(),
    preview_camera: z.object({
        scene_name: name, update_scene: z.boolean().optional(), eye: vector, target: vector, up: vector.optional(),
        eye_height_mm: z.number().finite().optional(), level: z.boolean().optional(), aspect_ratio: size.optional(),
        perspective: z.boolean().optional(), horizontal_fov: size.lt(180).optional(), focal_length_mm: size.optional(), height_mm: size.optional(),
    }).strict(),
    confirm_camera: z.object({ candidate_id: z.string().uuid() }).strict(),
    get_model_info: z.object({}).strict(),
    list_components: z.object({ recursive: z.boolean().optional(), ...page }).strict(),
    get_component_info: z.object({ id }).strict(),
    find_components: z.object({ name: name.optional(), layer: name.optional(), type: z.enum(["group", "component"]).optional(), ...page }).strict(),
    get_selection: z.object({}).strict(),
    list_layers: z.object({}).strict(),
    create_layer: z.object({ name }).strict(),
    create_component: z.object({ type: z.enum(["cube", "cylinder", "cone", "sphere"]), position: vector, dimensions: vector, name: name.optional() }).strict(),
    transform_component: z.object({ id, position: vector.optional(), rotation: vector.optional(), scale: vector.optional() }).strict(),
    delete_component: z.object({ id }).strict(),
    set_material: z.object({ id, material: name }).strict(),
    boolean_operation: z.object({ target_id: id, tool_id: id, operation: z.enum(["union", "difference", "intersection"]), delete_originals: z.boolean() }).strict(),
    chamfer_edges: z.object({ entity_id: id, distance: size }).strict(),
    fillet_edges: z.object({ entity_id: id, radius: size, segments: z.number().int().positive().optional() }).strict(),
    create_mortise_tenon: z.object({ mortise_id: id, tenon_id: id, width: size, height: size, depth: size }).strict(),
    get_viewport_screenshot: z.object({ scene_name: name.optional(), max_size: z.number().int().min(64).max(4096).optional(), view_preset: z.enum(["current", "front", "back", "left", "right", "top", "bottom", "iso"]).optional(), zoom_extents: z.boolean().optional() }).strict(),
    eval_ruby: z.object({ code: z.string().min(1) }).strict(),
    save: z.object({}).strict(),
};
export type SketchupOperation = keyof typeof sketchupInputs;
export const sketchupReadOnly = new Set<SketchupOperation>(["list_scenes", "preview_camera", "get_model_info", "list_components", "get_component_info", "find_components", "get_selection", "list_layers", "get_viewport_screenshot"]);
