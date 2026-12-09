import { decodeDxfText } from "@infinite-canvas/plugin-sdk";
import type { IPoint, IArcEntity, IInsertEntity, ILwpolylineEntity, IPolylineEntity } from "dxf-parser";
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial, Vector3 } from "three";
import { parseDxf } from "./dxf";

const units = [0, 25.4, 304.8, 1609344, 1, 10, 1000, 1e6, 0.0000254, 0.0254, 914.4, 1e-7, 1e-6, 0.001, 100, 10000, 100000, 1e12, 149597870700000, 9460730472580800000, 30856775814913673000, 1200000 / 3937, 100000 / 3937, 3600000 / 3937, 6336000000 / 3937];
const supported = new Set(["LINE", "LWPOLYLINE", "POLYLINE", "ARC", "CIRCLE", "3DFACE", "INSERT"]);
const vector = (point?: IPoint) => new Vector3(point?.x ?? 0, point?.y ?? 0, point?.z ?? 0);
const degrees = Math.PI / 180;

function ocs(normal: Vector3) {
    if (!normal.lengthSq()) throw new Error("DXF 实体法向无效。");
    normal.normalize();
    const axis = Math.abs(normal.x) < 1 / 64 && Math.abs(normal.y) < 1 / 64 ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
    axis.cross(normal).normalize();
    return new Matrix4().makeBasis(axis, normal.clone().cross(axis), normal);
}

function arc(center: Vector3, radius: number, start: number, sweep: number) {
    if (![radius, start, sweep].every(Number.isFinite) || radius <= 0) throw new Error("DXF 圆弧参数无效。");
    const divisions = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
    return Array.from({ length: divisions + 1 }, (_, index) => {
        const angle = start + sweep * index / divisions;
        return new Vector3(center.x + radius * Math.cos(angle), center.y + radius * Math.sin(angle), center.z);
    });
}

// The parser drops unsupported records, CIRCLE normals and legacy POLYLINE elevation.
function sourceRecords(text: string) {
    const lines = text.split(/\r\n|\r|\n/);
    const scopes = new Map<string | null, Map<string, Map<number, string>[]>>();
    let section = "", block: string | null = null;
    for (let index = 0; index < lines.length - 1;) {
        if (Number(lines[index]) !== 0) { index += 2; continue; }
        const type = lines[index + 1].trim();
        index += 2;
        const fields = new Map<number, string>();
        while (index < lines.length - 1 && Number(lines[index]) !== 0) {
            fields.set(Number(lines[index]), lines[index + 1].trim());
            index += 2;
        }
        if (type === "SECTION") section = fields.get(2) ?? "";
        else if (type === "BLOCK" && section === "BLOCKS") block = fields.get(2) ?? null;
        else if (type === "ENDBLK" || type === "ENDSEC") { block = null; if (type === "ENDSEC") section = ""; }
        else if ((section === "ENTITIES" || block !== null) && !["VERTEX", "SEQEND"].includes(type)) {
            const scope = scopes.get(block) ?? new Map<string, Map<number, string>[]>();
            const records = scope.get(type) ?? [];
            records.push(fields);
            scope.set(type, records);
            scopes.set(block, scope);
        }
    }
    return scopes;
}

export function buildDxfModel(bytes: ArrayBuffer, millimetersPerUnit?: number) {
    const decoded = decodeDxfText(bytes);
    if ("error" in decoded) throw new Error(decoded.error);
    const doc = parseDxf(decoded.text);
    const records = sourceRecords(decoded.text);
    const insunits = doc.header?.$INSUNITS;
    const declared = typeof insunits === "number" && units[insunits];
    if (insunits && !declared && millimetersPerUnit === undefined) throw new Error("无法识别 DXF 标注的单位，请提供每图纸单位对应的毫米数。");
    const millimeters = declared || millimetersPerUnit || 1;
    const assumptions = declared ? [] : [`DXF 未提供可识别的单位，${millimetersPerUnit ? "按用户提供的换算" : "暂按毫米"}（1 图纸单位 = ${millimeters} mm）。`];
    const skipped = new Map<string, number>();
    const skip = (type: string, count = 1) => skipped.set(type, (skipped.get(type) ?? 0) + count);
    const lines: number[] = [], faces: number[] = [];
    let lowerZ = Infinity, upperZ = -Infinity;
    const emit = (buffer: number[], transform: Matrix4, points: Vector3[]) => {
        for (const point of points) {
            const { x, y, z } = point.clone().applyMatrix4(transform);
            if (![x, y, z].every(value => Number.isFinite(Math.fround(value)))) throw new Error("DXF 包含无效坐标。");
            buffer.push(x, z, -y);
            lowerZ = Math.min(lowerZ, z);
            upperZ = Math.max(upperZ, z);
        }
    };
    const draw = (entities: typeof doc.entities, transform: Matrix4, block: string | null, path: Set<string>) => {
        const scope = records.get(block);
        const offsets = new Map<string, number>();
        // Count source records here because dxf-parser omits entity types without a handler.
        for (const [type, items] of scope ?? []) if (!supported.has(type)) skip(type, items.length);
        for (const entity of entities) {
            const type = entity.type;
            if (!supported.has(type)) continue;
            const offset = offsets.get(type) ?? 0;
            offsets.set(type, offset + 1);
            const source = scope?.get(type)?.[offset];
            if (entity.inPaperSpace) { skip(type); continue; }
            if (type === "INSERT") {
                const insert = entity as IInsertEntity;
                const target = Object.hasOwn(doc.blocks ?? {}, insert.name) ? doc.blocks[insert.name] : undefined;
                if (!target?.entities?.length || path.has(insert.name)) { skip(type); continue; }
                const columns = insert.columnCount || 1, rows = insert.rowCount || 1;
                if (![columns, rows].every(count => Number.isSafeInteger(count) && count > 0)) { skip(type); continue; }
                const placement = transform.clone().multiply(ocs(vector(insert.extrusionDirection ?? { x: 0, y: 0, z: 1 })))
                    .multiply(new Matrix4().makeTranslation(vector(insert.position)))
                    .multiply(new Matrix4().makeRotationZ((insert.rotation ?? 0) * degrees));
                const scale = new Matrix4().makeScale(insert.xScale ?? 1, insert.yScale ?? 1, insert.zScale ?? 1);
                const base = new Matrix4().makeTranslation(vector(target.position).negate());
                path.add(insert.name);
                for (let row = 0; row < rows; row++) {
                    for (let column = 0; column < columns; column++) {
                        const offset = new Matrix4().makeTranslation(column * (insert.columnSpacing ?? 0), row * (insert.rowSpacing ?? 0), 0);
                        draw(target.entities, placement.clone().multiply(offset).multiply(scale).multiply(base), insert.name, path);
                    }
                }
                path.delete(insert.name);
                continue;
            }
            if (type === "3DFACE") {
                const points = (entity as { vertices?: IPoint[] }).vertices?.map(vector) ?? [];
                if (points.length < 3) { skip(type); continue; }
                emit(faces, transform, [points[0], points[1], points[2]]);
                if (points[3] && !points[2].equals(points[3]) && !points[0].equals(points[3])) emit(faces, transform, [points[0], points[2], points[3]]);
                continue;
            }
            const normal = new Vector3(Number(source?.get(210) ?? 0), Number(source?.get(220) ?? 0), Number(source?.get(230) ?? 1));
            const emitPath = (points: Vector3[], placement: Matrix4) => {
                for (let index = 1; index < points.length; index++) emit(lines, placement, [points[index - 1], points[index]]);
            };
            if (type === "ARC" || type === "CIRCLE") {
                const circle = entity as IArcEntity;
                const start = type === "ARC" ? circle.startAngle : 0;
                const sweep = type === "ARC" ? circle.endAngle - start : 2 * Math.PI;
                const turn = 2 * Math.PI;
                const angle = Math.abs(sweep) >= turn ? turn : sweep < 0 ? sweep + turn : sweep;
                emitPath(arc(vector(circle.center), circle.radius, start, angle), transform.clone().multiply(ocs(normal)));
                continue;
            }
            const polyline = entity as IPolylineEntity & ILwpolylineEntity;
            if (polyline.isPolyfaceMesh || polyline.is3dPolygonMesh || (polyline.vertices?.length ?? 0) < 2) { skip(type); continue; }
            const world = type === "LINE" || polyline.is3dPolyline;
            const placement = world ? transform : transform.clone().multiply(ocs(normal));
            const elevation = Number(source?.get(type === "LWPOLYLINE" ? 38 : 30) ?? 0);
            const vertices = polyline.vertices.map(point => new Vector3(point.x, point.y, world ? point.z ?? 0 : elevation));
            const segmentCount = vertices.length - Number(!polyline.shape);
            for (let index = 0; index < segmentCount; index++) {
                const a = vertices[index], b = vertices[(index + 1) % vertices.length];
                const bulge = polyline.vertices[index].bulge;
                if (!world && bulge && !a.equals(b)) {
                    const delta = b.clone().sub(a);
                    const center = a.clone().lerp(b, 0.5).addScaledVector(new Vector3(-delta.y, delta.x, 0), (1 / bulge - bulge) / 4);
                    const points = arc(center, a.distanceTo(center), Math.atan2(a.y - center.y, a.x - center.x), 4 * Math.atan(bulge));
                    points[0] = a;
                    points[points.length - 1] = b;
                    emitPath(points, placement);
                } else emit(lines, placement, [a, b]);
            }
        }
    };
    draw(doc.entities ?? [], new Matrix4(), null, new Set());
    if (!lines.length && !faces.length) throw new Error(`DXF 未包含可转换几何。跳过实体：${[...skipped].map(([type, count]) => `${type} × ${count}`).join("、") || "无"}。`);
    const root = new Group();
    const geometry = (positions: number[]) => new BufferGeometry().setAttribute("position", new Float32BufferAttribute(positions, 3));
    if (lines.length) {
        const object = new LineSegments(geometry(lines), new LineBasicMaterial({ color: 0x525252 }));
        object.name = "DXF 线条";
        root.add(object);
    }
    if (faces.length) {
        const surface = geometry(faces);
        surface.computeVertexNormals();
        const object = new Mesh(surface, new MeshStandardMaterial({ color: 0xb7ada0, side: DoubleSide }));
        object.name = "DXF 三维面";
        root.add(object);
    }
    root.scale.setScalar(millimeters / 1000);
    return { root, planar: upperZ === lowerZ, skipped: Object.fromEntries(skipped), assumptions, encoding: decoded.encoding };
}
