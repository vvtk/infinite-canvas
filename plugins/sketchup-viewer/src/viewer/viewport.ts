import {
    Box3, BoxHelper, DirectionalLight, DoubleSide, HemisphereLight, Material, Mesh, MeshStandardMaterial,
    MOUSE, Object3D, OrthographicCamera, PerspectiveCamera, Plane, PlaneGeometry, Raycaster, Scene,
    ShadowMaterial, Sphere, Texture, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { CameraState, DisplayState, Vector } from "../session";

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

export function createViewport(host: HTMLElement, changeCamera: () => void, select: (name: string | null) => void) {
    const renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.localClippingEnabled = true;
    renderer.shadowMap.enabled = true;
    renderer.domElement.setAttribute("aria-label", "模型视窗");
    host.append(renderer.domElement);

    const scene = new Scene();
    const light = new DirectionalLight(0xffffff, 2);
    light.castShadow = true;
    const floor = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ opacity: 0.22 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    floor.visible = false;
    scene.add(light, light.target, floor, new HemisphereLight(0xffffff, 0xa6a29a, 2));
    const clay = new MeshStandardMaterial({ color: 0xc7c4bd, side: DoubleSide });
    const clip = new Plane();
    const bounds = new Box3();
    const center = new Vector3();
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
    let height = 1;
    let radius = 1;
    let width = 1;
    let viewportHeight = 1;
    let background = "#f4f2ed";
    let scheduledFrame = 0;

    function render() {
        renderer.render(scene, camera);
    }

    function redraw() {
        if (scheduledFrame) return;
        scheduledFrame = requestAnimationFrame(() => {
            scheduledFrame = 0;
            render();
        });
    }

    function updateProjection() {
        const aspect = width / viewportHeight;
        if (camera instanceof PerspectiveCamera) camera.aspect = aspect;
        else {
            camera.left = -height * aspect / 2;
            camera.right = height * aspect / 2;
            camera.top = height / 2;
            camera.bottom = -height / 2;
        }
        camera.updateProjectionMatrix();
    }

    function resize() {
        width = Math.max(host.clientWidth, 1);
        viewportHeight = Math.max(host.clientHeight, 1);
        renderer.setSize(width, viewportHeight);
        updateProjection();
        redraw();
    }

    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    function setTool(next: Tool) {
        tool = next;
        if (!controls) return;
        controls.enableRotate = next === "orbit";
        controls.enablePan = next === "pan";
        controls.mouseButtons = { LEFT: next === "pan" ? MOUSE.PAN : MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: next === "pan" ? MOUSE.PAN : MOUSE.ROTATE };
    }

    function setCamera(state: CameraState) {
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
        controls = new OrbitControls(camera, renderer.domElement);
        controls.target.fromArray(state.target);
        controls.update();
        controls.addEventListener("change", () => {
            redraw();
            changeCamera();
        });
        setTool(tool);
        redraw();
    }

    function fit(view?: keyof typeof views) {
        const direction = new Vector3().fromArray(view ? views[view] : [1, 0.72, 1]).normalize();
        const aspect = width / viewportHeight;
        const height = radius * 2.2 / Math.min(aspect, 1);
        const distance = view ? radius * 3 : height / (2 * Math.tan(42 * Math.PI / 360)) + radius;
        setCamera({
            projection: view ? "orthographic" : "perspective",
            position: direction.multiplyScalar(distance).add(center).toArray(), target: center.toArray(), height, zoom: 1,
        });
    }

    function setDisplay(next: DisplayState) {
        display = next;
        renderer.setClearColor(background, next.background ? 1 : 0);
        if (!model) return;
        const section = next.section;
        if (section) {
            const axis = section.axis;
            const direction = section.reversed ? -1 : 1;
            clip.normal.set(0, 0, 0)[axis] = direction;
            clip.constant = -(bounds.min[axis] + (bounds.max[axis] - bounds.min[axis]) * section.offset) * direction;
        }
        for (const material of materials) {
            if (material instanceof MeshStandardMaterial) material.wireframe = next.wireframe;
            if (Boolean(material.clippingPlanes) !== Boolean(section)) {
                material.clippingPlanes = section ? [clip] : null;
                material.clipShadows = Boolean(section);
                material.needsUpdate = true;
            }
        }
        for (const [mesh, original] of meshes) mesh.material = next.materials ? original : clay;
        light.castShadow = next.shadows;
        floor.visible = next.shadows;
        redraw();
    }

    function clearSelection() {
        if (selection) {
            scene.remove(selection);
            selection.dispose();
            selection = undefined;
        }
        select(null);
        redraw();
    }

    function pick(event: MouseEvent) {
        if (!model || tool !== "select") return;
        const rect = renderer.domElement.getBoundingClientRect();
        const pointer = new Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObject(model).find(item => item.object instanceof Mesh && (!display?.section || clip.distanceToPoint(item.point) >= 0));
        clearSelection();
        if (!hit) return;
        let object = hit.object;
        while (object.parent && object.parent !== model && !names.has(object)) object = object.parent;
        if (object === model) object = hit.object;
        selection = new BoxHelper(object, 0x418cce);
        scene.add(selection);
        select(names.get(object) ?? "未命名对象");
    }
    renderer.domElement.addEventListener("click", pick);

    function releaseModel() {
        if (!model) return;
        for (const [mesh, original] of meshes) mesh.material = original;
        scene.remove(model);
        disposeModel(model);
    }

    return {
        async load(glb: ArrayBuffer, signal: AbortSignal) {
            const gltf = await new GLTFLoader().parseAsync(glb, "");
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
            scene.add(model);
            floor.scale.setScalar(radius * 5);
            floor.position.set(center.x, bounds.min.y - radius / 1000, center.z);
            light.position.copy(center).addScaledVector(new Vector3(0.8, 1.4, 0.9), radius * 2);
            light.target.position.copy(center);
            const shadow = light.shadow.camera;
            shadow.left = shadow.bottom = -radius * 2;
            shadow.right = shadow.top = radius * 2;
            shadow.near = radius / 1000;
            shadow.far = radius * 8;
            shadow.updateProjectionMatrix();
        },
        setCamera,
        getCamera: (): CameraState => ({
            projection: camera instanceof PerspectiveCamera ? "perspective" : "orthographic",
            position: camera.position.toArray(), target: controls!.target.toArray(), zoom: camera.zoom, height,
        }),
        fit, setTool, setDisplay, clearSelection,
        setBackground(color: string) {
            background = color;
            renderer.setClearColor(color, display?.background ? 1 : 0);
            redraw();
        },
        async capture() {
            const visible = selection?.visible;
            if (selection) selection.visible = false;
            try {
                render();
                return await new Promise<Blob>((resolve, reject) => renderer.domElement.toBlob(
                    blob => blob ? resolve(blob) : reject(new Error("无法读取视窗截图")), "image/png",
                ));
            } finally {
                if (selection) selection.visible = visible ?? true;
                redraw();
            }
        },
        dispose() {
            observer.disconnect();
            controls?.dispose();
            renderer.domElement.removeEventListener("click", pick);
            if (selection) selection.dispose();
            releaseModel();
            cancelAnimationFrame(scheduledFrame);
            clay.dispose();
            floor.geometry.dispose();
            floor.material.dispose();
            light.shadow.dispose();
            renderer.dispose();
            renderer.domElement.remove();
        },
    };
}
