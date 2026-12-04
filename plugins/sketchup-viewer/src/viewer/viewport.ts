import {
    BackSide, Box3, BoxHelper, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, LineBasicMaterial,
    LineSegments, Material, Mesh, MeshBasicMaterial, MeshStandardMaterial, MOUSE, Object3D,
    OrthographicCamera, PerspectiveCamera, Plane, PlaneGeometry, Raycaster, Scene, ShadowMaterial, Sphere,
    SphereGeometry, Texture, TOUCH, Vector2, Vector3,
} from "three";
import { ClippingGroup } from "three/webgpu";
import { setKeyLightDirectionOverride, useViewer } from "@pascal-app/viewer";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { CameraState, DisplayState, Vector } from "../session";
import { defaultShadowTime, shadowDirection } from "./shadow-time";
import { prepareSketchUp } from "./sketchup-export";

export class ExternalModelResourceError extends Error {
    constructor() {
        super("此 GLB 依赖外部资源，请从 SketchUp 导出包含贴图的单个 GLB 文件");
    }
}

export type Tool = "select" | "orbit" | "pan";
export const views = {
    front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0],
} satisfies Record<string, Vector>;

function disposeModel(root: Object3D) {
    const geometry = new Set<Mesh["geometry"]>();
    const materials = new Set<Material>();
    const textures = new Set<Texture>();
    const images = new Set<ImageBitmap>();
    root.traverse(object => {
        if (!(object instanceof Mesh)) return;
        geometry.add(object.geometry);
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    });
    for (const material of materials) {
        for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
        material.dispose();
    }
    for (const texture of textures) {
        if (typeof ImageBitmap !== "undefined" && texture.source.data instanceof ImageBitmap) images.add(texture.source.data);
        texture.dispose();
    }
    for (const image of images) image.close();
    for (const item of geometry) item.dispose();
}

type Camera = PerspectiveCamera | OrthographicCamera;

export function createViewport(canvas: HTMLCanvasElement, scene: Scene, activateCamera: (camera: Camera) => void,
    changeCamera: () => void, select: (name: string | null) => void) {
    canvas.setAttribute("aria-label", "模型视窗");
    // A scene background color would also clear Pascal's overlay pass, erasing the model.
    const sky = new Mesh(new SphereGeometry(1, 16, 8), new MeshBasicMaterial({
        color: 0xbbf0ff, side: BackSide, depthWrite: false, toneMapped: false,
    }));
    sky.renderOrder = -2;
    const floorGeometry = new PlaneGeometry(1, 1);
    // The gray floor is a backdrop. Only the model writes depth before the shadow overlay.
    const ground = new Mesh(floorGeometry, new MeshBasicMaterial({ color: 0xd0d1d0, toneMapped: false, depthWrite: false }));
    ground.renderOrder = -1;
    const shadowFloor = new Mesh(floorGeometry, new ShadowMaterial({
        opacity: 0.23, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    }));
    ground.rotation.x = shadowFloor.rotation.x = -Math.PI / 2;
    shadowFloor.receiveShadow = true;
    shadowFloor.visible = false;
    const axesGeometry = new BufferGeometry();
    const axisColors = [0xca5d58, 0x529861, 0x588ec9].map(color => new Color(color).toArray());
    axesGeometry.setAttribute("position", new Float32BufferAttribute([
        -1, 0, 0, 1, 0, 0,
        0, 0, 1, 0, 0, -1,
        0, 0, 0, 0, 1, 0,
    ], 3));
    axesGeometry.setAttribute("color", new Float32BufferAttribute(axisColors.flatMap(color => [...color, ...color]), 3));
    const axes = new LineSegments(axesGeometry, new LineBasicMaterial({ vertexColors: true, toneMapped: false }));
    axes.visible = false;
    const modelRoot = new ClippingGroup();
    const clip = new Plane();
    modelRoot.clippingPlanes = [clip];
    modelRoot.enabled = false;
    scene.add(sky, ground, shadowFloor, axes, modelRoot);
    const previousShadows = useViewer.getState().shadows;
    useViewer.getState().setShadows(false);
    const clay = new MeshStandardMaterial({ color: 0xc7c4bd, side: DoubleSide });
    const bounds = new Box3();
    const center = new Vector3();
    const halfSize = new Vector3();
    const cameraForward = new Vector3();
    const cameraToCenter = new Vector3();
    const raycaster = new Raycaster();
    let model: Object3D | undefined;
    let names = new Map<Object3D, string>();
    let meshes = new Map<Mesh, Material | Material[]>();
    let materials = new Set<Material>();
    let selection: BoxHelper | undefined;
    let tool: Tool = "orbit";
    let display: DisplayState | undefined;
    let camera: PerspectiveCamera | OrthographicCamera = new PerspectiveCamera(42, 1, 0.1, 100);
    let controls: OrbitControls | undefined;
    const activePointers = new Set<number>();
    let height = 1;
    let radius = 1;
    let width = 1;
    let viewportHeight = 1;
    let screenshot: { resolve: (frame: { image: Blob; camera: CameraState }) => void; reject: (error: Error) => void } | undefined;

    function updateProjection() {
        const aspect = width / viewportHeight;
        if (camera instanceof PerspectiveCamera) {
            camera.aspect = aspect;
            if (model) camera.near = fitNearPlane(camera);
        } else {
            camera.left = -height * aspect / 2;
            camera.right = height * aspect / 2;
            camera.top = height / 2;
            camera.bottom = -height / 2;
        }
        camera.updateProjectionMatrix();
    }

    function resize() {
        width = Math.max(canvas.clientWidth, 1);
        viewportHeight = Math.max(canvas.clientHeight, 1);
        updateProjection();
    }

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    function cancelDrag() {
        if (!controls || activePointers.size === 0) return;
        controls.disconnect();
        for (const pointerId of activePointers) {
            if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
        }
        activePointers.clear();
        controls.connect(canvas);
        controls.cursorStyle = tool === "select" ? "auto" : "grab";
    }

    function onPointerDown(event: PointerEvent) {
        if (controls) activePointers.add(event.pointerId);
    }

    function onPointerEnd(event: PointerEvent) {
        if (!activePointers.has(event.pointerId)) return;
        if (activePointers.size === 1) cancelDrag();
        else activePointers.delete(event.pointerId);
    }

    function onMouseMove(event: PointerEvent) {
        if (event.pointerType === "mouse" && event.buttons === 0) onPointerEnd(event);
    }

    const doc = canvas.ownerDocument;
    canvas.addEventListener("pointerdown", onPointerDown, true);
    // The node panel stops pointerup before OrbitControls' document bubble listener.
    doc.addEventListener("pointerup", onPointerEnd, true);
    doc.addEventListener("pointercancel", onPointerEnd, true);
    doc.addEventListener("pointermove", onMouseMove, true);
    doc.defaultView?.addEventListener("blur", cancelDrag);
    canvas.addEventListener("lostpointercapture", onPointerEnd);

    function setTool(next: Tool) {
        if (next !== tool) cancelDrag();
        tool = next;
        if (!controls) return;
        const selecting = next === "select";
        const panning = next === "pan";
        const dragAction = panning ? MOUSE.PAN : MOUSE.ROTATE;
        controls.cursorStyle = selecting ? "auto" : "grab";
        controls.enableRotate = !panning;
        controls.enablePan = selecting || panning;
        controls.mouseButtons = { LEFT: selecting ? null : dragAction, MIDDLE: MOUSE.DOLLY, RIGHT: dragAction };
        controls.touches.ONE = selecting ? null : TOUCH.ROTATE;
    }

    function setCamera(state: CameraState) {
        cancelDrag();
        controls?.dispose();
        const near = radius / 10000;
        const far = radius * 1000;
        camera = state.projection === "orthographic"
            ? new OrthographicCamera(-1, 1, 1, -1, near, far)
            : new PerspectiveCamera(42, 1, near, far);
        height = state.height;
        camera.position.fromArray(state.position);
        camera.zoom = state.zoom;
        updateProjection();
        Object.assign(camera, { manual: true });
        activateCamera(camera);
        controls = new OrbitControls(camera, canvas);
        controls.target.fromArray(state.target);
        controls.update();
        controls.addEventListener("change", () => {
            updateProjection();
            positionGround();
            changeCamera();
        });
        setTool(tool);
        updateProjection();
        positionGround();
    }

    function fit(view?: keyof typeof views) {
        const direction = new Vector3().fromArray(view ? views[view] : [1, 0.28, 1]).normalize();
        const aspect = width / viewportHeight;
        const height = radius * 2.2 / Math.min(aspect, 1);
        const distance = view ? radius * 3 : height / (2 * Math.tan(42 * Math.PI / 360)) + radius;
        setCamera({
            projection: view ? "orthographic" : "perspective",
            position: direction.multiplyScalar(distance).add(center).toArray(), target: center.toArray(), height, zoom: 1,
        });
    }

    function fitNearPlane(camera: PerspectiveCamera) {
        cameraForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
        const centerDepth = cameraToCenter.subVectors(center, camera.position).dot(cameraForward);
        const extent = Math.abs(cameraForward.x) * halfSize.x + Math.abs(cameraForward.y) * halfSize.y
            + Math.abs(cameraForward.z) * halfSize.z;
        const modelNear = (centerDepth - extent) / 2;
        // Leave room for the visible ground even when the model is far from the camera.
        const halfFov = camera.getEffectiveFOV() * Math.PI / 360;
        const maxRayScale = Math.hypot(1, Math.tan(halfFov) * Math.hypot(1, camera.aspect));
        const groundNear = Math.max(0, camera.position.y - ground.position.y) / maxRayScale;
        return Math.max(radius / 10000, Math.min(modelNear, groundNear, camera.far / 2));
    }

    function positionGround() {
        sky.position.copy(camera.position);
        sky.scale.setScalar(camera.far / 2);
        ground.position.x = camera.position.x;
        ground.position.z = camera.position.z;
        ground.scale.setScalar(camera.far * 4);
    }

    function setDisplay(next: DisplayState) {
        display = next;
        sky.visible = next.background;
        ground.visible = next.background;
        shadowFloor.visible = next.shadows && !!model;
        setKeyLightDirectionOverride(next.shadows ? shadowDirection(next.shadowTime ?? defaultShadowTime) : null);
        useViewer.getState().setShadows(next.shadows);
        modelRoot.enabled = Boolean(next.section);
        modelRoot.clipShadows = Boolean(next.section);
        if (next.section) {
            const { axis, offset, reversed } = next.section;
            const direction = reversed ? -1 : 1;
            clip.normal.set(0, 0, 0)[axis] = direction;
            clip.constant = -(bounds.min[axis] + (bounds.max[axis] - bounds.min[axis]) * offset) * direction;
        }
        for (const material of materials) {
            if (material instanceof MeshStandardMaterial && material.wireframe !== next.wireframe) {
                material.wireframe = next.wireframe;
                material.needsUpdate = true;
            }
        }
        for (const [mesh, original] of meshes) mesh.material = next.materials ? original : clay;
    }

    function clearSelection() {
        if (selection) {
            modelRoot.remove(selection);
            selection.dispose();
            selection = undefined;
        }
        select(null);
    }

    function pick(event: MouseEvent) {
        if (!model || tool !== "select" || event.button !== 0) return;
        const rect = canvas.getBoundingClientRect();
        const pointer = new Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObject(model).find(item => item.object instanceof Mesh && (!display?.section || clip.distanceToPoint(item.point) >= 0));
        clearSelection();
        if (!hit) return;
        let object = hit.object;
        while (object.parent && object.parent !== model && !names.has(object)) object = object.parent;
        if (object === model) object = hit.object;
        selection = new BoxHelper(object, 0x418cce);
        modelRoot.add(selection);
        select(names.get(object) ?? "未命名对象");
    }
    canvas.addEventListener("click", pick);

    function releaseModel() {
        if (!model) return;
        for (const [mesh, original] of meshes) mesh.material = original;
        modelRoot.remove(model);
        disposeModel(model);
    }

    function restoreScreenshotScene() {
        axes.visible = Boolean(model);
        if (selection) selection.visible = true;
    }

    function failCapture(message: string) {
        if (!screenshot) return;
        screenshot.reject(new Error(message));
        screenshot = undefined;
        restoreScreenshotScene();
    }

    return {
        async load(glb: ArrayBuffer, signal: AbortSignal) {
            const loader = new GLTFLoader().register(({ json }) => ({
                name: "InfiniteCanvasLocalModel",
                beforeRoot: async () => {
                    const resources: { uri?: string }[] = [...(json.buffers ?? []), ...(json.images ?? [])];
                    if (resources.some(({ uri }) => uri !== undefined && !uri.startsWith("data:"))) {
                        throw new ExternalModelResourceError();
                    }
                },
            }));
            const gltf = await loader.parseAsync(glb, "");
            const next = gltf.scene;
            const box = new Box3().setFromObject(next);
            const size = box.getBoundingSphere(new Sphere());
            if (signal.aborted || box.isEmpty() || !Number.isFinite(size.radius) || size.radius <= 0) {
                disposeModel(next);
                signal.throwIfAborted();
                throw new Error("这个模型没有可显示的几何内容");
            }
            releaseModel();
            clearSelection();
            model = next;
            bounds.copy(box);
            center.copy(size.center);
            box.getSize(halfSize).multiplyScalar(0.5);
            radius = size.radius;
            names = new Map();
            meshes = new Map();
            materials = new Set([clay]);
            for (const [object, association] of gltf.parser.associations) {
                if (object instanceof Object3D && association.nodes !== undefined) {
                    const name = gltf.parser.json.nodes[association.nodes]?.name;
                    if (typeof name === "string" && name) names.set(object, name);
                }
            }
            model.traverse(object => {
                if (!(object instanceof Mesh)) return;
                object.castShadow = object.receiveShadow = true;
                meshes.set(object, object.material);
                for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
            });
            modelRoot.add(model);
            axes.visible = true;
            axes.scale.setScalar(radius * 12);
            shadowFloor.scale.setScalar(radius * 5);
            ground.position.y = Math.min(bounds.min.y, 0) - radius / 1000;
            shadowFloor.position.set(center.x, ground.position.y, center.z);
        },
        prepareSketchUp(signal: AbortSignal) {
            model?.updateMatrixWorld(true);
            return prepareSketchUp(meshes, doc, signal);
        },
        setCamera,
        fit, setTool, setDisplay, clearSelection, failCapture,
        capture() {
            return new Promise<{ image: Blob; camera: CameraState }>((resolve, reject) => {
                screenshot = { resolve, reject };
            });
        },
        beforeFrame() {
            if (!screenshot) return;
            axes.visible = false;
            if (selection) selection.visible = false;
        },
        afterFrame() {
            if (!screenshot) return;
            const pending = screenshot;
            screenshot = undefined;
            try {
                const frameCamera: CameraState = {
                    projection: camera instanceof PerspectiveCamera ? "perspective" : "orthographic",
                    position: camera.position.toArray(), target: controls!.target.toArray(), zoom: camera.zoom, height,
                };
                canvas.toBlob(blob => {
                    if (blob) pending.resolve({ image: blob, camera: frameCamera });
                    else pending.reject(new Error("无法读取视窗截图"));
                }, "image/png");
            } catch {
                pending.reject(new Error("无法读取视窗截图"));
            } finally {
                restoreScreenshotScene();
            }
        },
        dispose() {
            observer.disconnect();
            canvas.removeEventListener("pointerdown", onPointerDown, true);
            doc.removeEventListener("pointerup", onPointerEnd, true);
            doc.removeEventListener("pointercancel", onPointerEnd, true);
            doc.removeEventListener("pointermove", onMouseMove, true);
            doc.defaultView?.removeEventListener("blur", cancelDrag);
            canvas.removeEventListener("lostpointercapture", onPointerEnd);
            controls?.dispose();
            canvas.removeEventListener("click", pick);
            clearSelection();
            releaseModel();
            failCapture("模型视窗已关闭");
            scene.remove(sky, ground, shadowFloor, axes, modelRoot);
            setKeyLightDirectionOverride(null);
            useViewer.getState().setShadows(previousShadows);
            clay.dispose();
            sky.geometry.dispose();
            sky.material.dispose();
            floorGeometry.dispose();
            ground.material.dispose();
            shadowFloor.material.dispose();
            axesGeometry.dispose();
            axes.material.dispose();
        },
    };
}
