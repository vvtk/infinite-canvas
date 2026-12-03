export type Vector = [number, number, number];
export type Axis = "x" | "y" | "z";
export type CameraState = {
    projection: "perspective" | "orthographic";
    position: Vector;
    target: Vector;
    height: number;
    zoom: number;
};
export type DisplayState = {
    wireframe: boolean;
    materials: boolean;
    background: boolean;
    shadows: boolean;
    section: { axis: Axis; offset: number; reversed: boolean } | null;
};
export type SavedView = { slot: string; name: string; camera: CameraState; display: DisplayState };
export type LoadedView = { view: SavedView | null; file: Blob | null };
export type ViewerAction =
    | { action: "load" }
    | { action: "save"; view: SavedView; file?: Blob }
    | { action: "capture"; image: Blob; name: string }
    | { action: "close" };
export type HostMessage =
    | { type: "response"; id: number; ok: true; value?: LoadedView }
    | { type: "response"; id: number; ok: false; error: string }
    | { type: "theme"; dark: boolean; variables: Record<string, string> };
export const viewerHandshake = "sketchup-viewer:open";
