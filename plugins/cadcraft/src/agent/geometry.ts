import { z } from "zod";

const label = z.string().trim().min(1);
const pair = <T extends z.ZodTypeAny>(item: T) => z.tuple([item, item]);
export const entityRef = z.object({ handle: label.optional(), layer: label.optional(), type: label.optional() }).strict();
const segment = entityRef.extend({ segment: z.number().int().nonnegative().optional() }).strict();
const axes = pair(segment);
const coordinate = z.number().finite();
const nonnegative = coordinate.nonnegative();
const alignment = { planAxes: axes, viewAxes: axes };
const level = { levelLine: segment, datumMm: coordinate };
const named = { object: label };

export const geometryChecks = [
    z.object({ kind: z.literal("elevationOpening"), ...named, ...alignment, planEdges: axes, viewEdges: axes }).strict(),
    z.object({ kind: z.literal("sectionSpan"), ...named, ...alignment, cut: segment, planEdges: axes, viewEdges: axes }).strict(),
    z.object({ kind: z.literal("level"), ...named, ...level, edge: segment, expectedMm: coordinate }).strict(),
    z.object({ kind: z.literal("sameLevel"), ...named,
        source: z.object({ ...level, edge: segment }).strict(), target: z.object({ ...level, edge: segment }).strict(),
    }).strict(),
    z.object({ kind: z.literal("circle"), ...named, entity: entityRef, centerMm: pair(coordinate), radiusMm: nonnegative }).strict(),
    z.object({ kind: z.literal("outline"), ...named, entity: entityRef, widthMm: nonnegative, heightMm: nonnegative }).strict(),
    z.object({ kind: z.literal("dimension"), ...named, entity: entityRef, expectedMm: nonnegative }).strict(),
] as const;

export type EntityRef = z.infer<typeof entityRef>;
type SegmentRef = z.infer<typeof segment>;
export type GeometryCheck = z.infer<(typeof geometryChecks)[number]>;
type Point = [number, number, number];
export type GeometryEntity = {
    handle: string;
    type: string;
    layer: string;
    points?: Point[];
    closed?: boolean;
    curved?: boolean;
    wide?: boolean;
    center?: Point;
    radius?: number;
    measurement?: number;
    text?: string;
};
export type Geometry = { mmPerUnit: number | null; entities: GeometryEntity[] };
type Measurement = { object: string; metric: string; expectedMm: number; actualMm: number; differenceMm: number; handles: string[] };
export class GeometryMismatch extends Error {
    constructor(readonly measurement: Measurement) {
        const { object, metric, expectedMm, actualMm, differenceMm, handles } = measurement;
        const mm = (value: number) => Number(value.toPrecision(12));
        super(`「${object}」${metric}（${handles.join("、")}）：预期 ${mm(expectedMm)} mm，实测 ${mm(actualMm)} mm，差 ${mm(differenceMm)} mm。`);
    }
}

export const geometryToleranceMm = 0.1;
export const geometryKinds = new Set<string>(geometryChecks.map(check => check.shape.kind.value));
export function checkRefs(check: GeometryCheck): EntityRef[] {
    switch (check.kind) {
        case "elevationOpening": return [...check.planAxes, ...check.viewAxes, ...check.planEdges, ...check.viewEdges];
        case "sectionSpan": return [check.cut, ...check.planAxes, ...check.viewAxes, ...check.planEdges, ...check.viewEdges];
        case "level": return [check.levelLine, check.edge];
        case "sameLevel": return [check.source.levelLine, check.source.edge, check.target.levelLine, check.target.edge];
        default: return [check.entity];
    }
}

export function sourceRefs(check: GeometryCheck): EntityRef[] {
    switch (check.kind) {
        case "elevationOpening": return [...check.planAxes, ...check.planEdges];
        case "sectionSpan": return [check.cut, ...check.planAxes, ...check.planEdges];
        case "sameLevel": return [check.source.levelLine, check.source.edge];
        default: return [];
    }
}

export function selectEntity(geometry: Geometry, ref: EntityRef) {
    if (!ref.handle && !ref.layer) throw new Error("请提供 DXF 实体句柄或唯一图层。");
    const matching = geometry.entities.filter(entity => (!ref.handle || entity.handle.toUpperCase() === ref.handle.toUpperCase())
        && (!ref.layer || entity.layer.toUpperCase() === ref.layer.toUpperCase())
        && (!ref.type || entity.type === ref.type.toUpperCase()));
    if (matching.length !== 1) {
        throw new Error(`需要补充可定位的模型空间实体：${ref.handle ?? ref.layer}（匹配 ${matching.length} 个）。`);
    }
    return matching[0];
}

export function protectSources(geometry: Geometry, refs: EntityRef[], previous?: Geometry) {
    if (!geometry.mmPerUnit) throw new Error("缺少可识别的 DXF 单位，请确认单位并设置 $INSUNITS。");
    const entities = refs.map(ref => selectEntity(geometry, ref));
    if (previous && (geometry.mmPerUnit !== previous.mmPerUnit || entities.some((entity, index) => JSON.stringify(entity) !== JSON.stringify(previous.entities[index])))) {
        throw new Error("候选改变了已锁定的源图单位、轴线、剖切线或定位实体。请保留源图并修正目标视图。");
    }
    return { mmPerUnit: geometry.mmPerUnit, entities };
}

export function verifyGeometry(geometry: Geometry, check: GeometryCheck) {
    const scale = geometry.mmPerUnit;
    if (!scale) throw new Error("缺少可识别的 DXF 单位，请确认单位并设置 $INSUNITS。");
    const measurements: Measurement[] = [];
    const handles = [...new Set(checkRefs(check).map(ref => selectEntity(geometry, ref).handle))];
    const measure = (metric: string, expectedMm: number, actualMm: number) => {
        if (!Number.isFinite(expectedMm) || !Number.isFinite(actualMm)) throw new Error(`「${check.object}」${metric}缺少有效测量值。`);
        // Remove floating-point noise from coordinate subtraction before comparing the 0.1 mm threshold.
        const differenceMm = Number(Math.abs(actualMm - expectedMm).toFixed(9));
        const measurement = { object: check.object, metric, expectedMm, actualMm, differenceMm, handles };
        if (differenceMm > geometryToleranceMm) throw new GeometryMismatch(measurement);
        measurements.push(measurement);
    };
    const line = (ref: SegmentRef) => {
        const entity = selectEntity(geometry, ref);
        const points = entity.points ?? [];
        const index = ref.segment ?? 0;
        const start = points[index];
        const end = points[index + 1] ?? (entity.closed && index === points.length - 1 ? points[0] : undefined);
        if (!["LINE", "LWPOLYLINE"].includes(entity.type) || entity.curved || entity.wide
            || (points.length > 2 && ref.segment === undefined) || !start || !end || start[2] !== end[2]) {
            throw new Error(`实体 ${entity.handle} 需要可测量的二维直线段，多段线须指定从 0 开始的段号。`);
        }
        if (start[0] === end[0] && start[1] === end[1]) throw new Error(`实体 ${entity.handle} 的定位线没有长度。`);
        return { start, end, handle: entity.handle };
    };
    const ordinate = (edge: ReturnType<typeof line>, axis: 0 | 1) => {
        if (edge.start[axis] !== edge.end[axis]) throw new Error(`实体 ${edge.handle} 需要正交定位边。`);
        return edge.start[axis];
    };
    const height = (value: { levelLine: SegmentRef; datumMm: number; edge: SegmentRef }) => {
        const datum = line(value.levelLine);
        const edge = line(value.edge);
        if (datum.start[2] !== edge.start[2]) throw new Error("标高基准线和构件边须位于同一二维平面。");
        return value.datumMm + (ordinate(edge, 1) - ordinate(datum, 1)) * scale;
    };

    switch (check.kind) {
        case "elevationOpening":
        case "sectionSpan": {
            const [origin, next] = check.planAxes.map(line);
            const [viewOrigin, viewNext] = check.viewAxes.map(line);
            const axis = origin.start[0] === origin.end[0] ? 0 : 1;
            const base = ordinate(origin, axis);
            const viewBase = ordinate(viewOrigin, 0);
            const span = ordinate(next, axis) - base;
            const viewSpan = ordinate(viewNext, 0) - viewBase;
            if (!span || !viewSpan) throw new Error("两条对应轴线须分开，用于确定投影方向。");
            measure("轴距", Math.abs(span) * scale, Math.abs(viewSpan) * scale);
            const transverse = axis === 0 ? 1 : 0;
            const cut = check.kind === "sectionSpan" ? line(check.cut) : null;
            const cutPosition = cut && ordinate(cut, transverse);
            const planCoordinates = check.planEdges.map(ref => {
                const edge = line(ref);
                const value = ordinate(edge, axis);
                if (next.start[2] !== origin.start[2] || edge.start[2] !== origin.start[2]) throw new Error("平面轴线和定位边须位于同一二维平面。");
                if (cut && cutPosition !== null && (cut.start[2] !== edge.start[2]
                    || cutPosition < Math.min(edge.start[transverse], edge.end[transverse]) || cutPosition > Math.max(edge.start[transverse], edge.end[transverse])
                    || value < Math.min(cut.start[axis], cut.end[axis]) || value > Math.max(cut.start[axis], cut.end[axis]))) {
                    throw new Error(`剖切线 ${cut.handle} 未与定位边 ${edge.handle} 相交，请补充正确的剖切线或边界。`);
                }
                return (value - base) * Math.sign(span) * scale;
            }).sort((a, b) => a - b);
            const viewCoordinates = check.viewEdges.map(ref => {
                const edge = line(ref);
                if (viewNext.start[2] !== viewOrigin.start[2] || edge.start[2] !== viewOrigin.start[2]) throw new Error("目标视图轴线和定位边须位于同一二维平面。");
                return (ordinate(edge, 0) - viewBase) * Math.sign(viewSpan) * scale;
            }).sort((a, b) => a - b);
            if (planCoordinates[0] === planCoordinates[1] || viewCoordinates[0] === viewCoordinates[1]) throw new Error("请提供两条不同的定位边。");
            measure(check.kind === "sectionSpan" ? "断面宽度" : "洞口净宽", planCoordinates[1] - planCoordinates[0], viewCoordinates[1] - viewCoordinates[0]);
            measure("起边位置", planCoordinates[0], viewCoordinates[0]);
            measure("终边位置", planCoordinates[1], viewCoordinates[1]);
            break;
        }
        case "level":
            measure("标高", check.expectedMm, height(check));
            break;
        case "sameLevel":
            measure("跨图标高", height(check.source), height(check.target));
            break;
        case "circle": {
            const entity = selectEntity(geometry, check.entity);
            if (entity.type !== "CIRCLE" || !entity.center || entity.radius === undefined) throw new Error(`实体 ${entity.handle} 须为二维圆。`);
            measure("圆心 X", check.centerMm[0], entity.center[0] * scale);
            measure("圆心 Y", check.centerMm[1], entity.center[1] * scale);
            measure("半径", check.radiusMm, entity.radius * scale);
            break;
        }
        case "outline": {
            const entity = selectEntity(geometry, check.entity);
            const points = entity.points ?? [];
            if (entity.type !== "LWPOLYLINE" || !entity.closed || entity.curved || entity.wide || points.length < 3 || points.some(point => point[2] !== points[0][2])) {
                throw new Error(`实体 ${entity.handle} 须为同一平面上的闭合直线多段线。`);
            }
            const extents = points.reduce(([minX, minY, maxX, maxY], [x, y]) => [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)],
                [Infinity, Infinity, -Infinity, -Infinity]);
            measure("轮廓宽度", check.widthMm, (extents[2] - extents[0]) * scale);
            measure("轮廓高度", check.heightMm, (extents[3] - extents[1]) * scale);
            break;
        }
        case "dimension": {
            const entity = selectEntity(geometry, check.entity);
            if (entity.type !== "DIMENSION" || entity.measurement === undefined) throw new Error(`实体 ${entity.handle} 须为可回读的长度标注。`);
            if (entity.text && entity.text !== "<>") throw new Error(`标注 ${entity.handle} 手工覆盖或隐藏了实测文字，请恢复自动标注。`);
            measure("标注实测值", check.expectedMm, entity.measurement * scale);
            break;
        }
    }
    return measurements;
}
