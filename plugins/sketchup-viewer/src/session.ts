export type Vector = [number, number, number];
export type Axis = "x" | "y" | "z";
export type CameraState = {
    projection: "perspective" | "orthographic";
    position: Vector;
    target: Vector;
    height: number;
    zoom: number;
};
export type ShadowTime = { month: number; minutes: number };
export type DisplayState = {
    wireframe: boolean;
    materials: boolean;
    background: boolean;
    shadows: boolean;
    shadowTime?: ShadowTime;
    section: { axis: Axis; offset: number; reversed: boolean } | null;
};
export type SavedView = { slot: string; name: string; camera: CameraState; display: DisplayState };
export type LoadedView = { view: SavedView | null; file: Blob | null; hasThumbnail: boolean; importFile?: File };
export type ViewerAction =
    | { action: "load" }
    | { action: "save"; view: SavedView; image: Blob; file?: Blob }
    | { action: "capture"; image: Blob; name: string }
    | { action: "close" };
