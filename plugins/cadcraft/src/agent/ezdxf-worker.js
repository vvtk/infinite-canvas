const indexURL = "https://cdn.jsdelivr.net/pyodide/v0.29.4/full/";

const generateDxf = String.raw`
import hashlib
import io
import json
import math
import sys

sys.path.insert(0, "/ezdxf")
import ezdxf
from ezdxf import bbox, units as dxf_units, xref
from ezdxf.xclip import XClip

layout_methods = {
    "add_line", "add_circle", "add_arc", "add_ellipse", "add_lwpolyline",
    "add_polyline3d", "add_spline", "add_point", "add_text", "add_mtext",
    "add_blockref", "add_linear_dim",
}


material_appid = "CADCRAFT_MATERIAL"


def import_material(doc, asset_id, material):
    material_doc = ezdxf.read(io.StringIO(material["source"].removeprefix("\ufeff"), newline=None))
    block_name = material["blockName"]
    source = material_doc.blocks.get(block_name)
    if source is None or not len(source):
        raise ValueError(f"找不到可放置的图块 {block_name}")
    source_units = source.units or material_doc.units
    if not source_units or not doc.units:
        raise ValueError("素材或目标图纸缺少单位，无法按原尺寸放置")
    factor = dxf_units.conversion_factor(source_units, doc.units)
    digest = hashlib.sha256(material["source"].encode("utf-8")).hexdigest()
    prefix = f"CADCRAFT_ASSET_{asset_id}"
    name = prefix
    suffix = 0
    while name in doc.blocks:
        block = doc.blocks[name].block
        if block.has_xdata(material_appid) and list(block.get_xdata(material_appid)) == [(1000, digest)]:
            return name, factor
        suffix += 1
        name = f"{prefix}_{suffix}"

    target = doc.blocks.new(name, base_point=source.base_point)
    target.units = source_units
    loader = xref.Loader(material_doc, doc, conflict_policy=xref.ConflictPolicy.NUM_PREFIX)
    loader.load_block_layout_into(source, target)
    loader.execute()
    if len(target) != len(source):
        raise ValueError(f"图块 {block_name} 含有无法导入的图元")
    if material_appid not in doc.appids:
        doc.appids.new(material_appid)
    target.block.set_xdata(material_appid, [(1000, digest)])
    return name, factor


# Only measure entities whose planar geometry is represented by ezdxf's extents.
measurable_types = {"LINE", "ARC", "CIRCLE", "ELLIPSE", "SPLINE", "LWPOLYLINE", "POLYLINE", "SOLID", "TRACE", "3DFACE"}
annotation_types = {"TEXT", "MTEXT"}


def validate_measurement(entities, ancestors=()):
    for entity in entities:
        kind = entity.dxftype()
        if kind == "INSERT":
            name = entity.dxf.name.casefold()
            block = entity.block()
            if name in ancestors or block is None or entity.attribs or XClip(entity).has_clipping_path:
                raise ValueError("图块含递归、缺失引用、属性文字或裁剪")
            validate_measurement(block, (*ancestors, name))
        elif kind in annotation_types:
            continue
        elif kind not in measurable_types or getattr(entity, "has_width", False) or getattr(entity.dxf, "thickness", 0):
            raise ValueError(f"无法可靠测量 {kind} 的外尺寸")


def measurable_entities(entities):
    def skipped(entity, reason):
        if entity.dxftype() not in annotation_types:
            raise ValueError(f"无法转换 {entity.dxftype()}：{reason}")

    for entity in entities:
        if entity.dxftype() == "INSERT":
            inserts = entity.multi_insert() if entity.mcount > 1 else (entity,)
            for insert in inserts:
                yield from measurable_entities(insert.virtual_entities(skipped_entity_callback=skipped))
        elif entity.dxftype() not in annotation_types:
            yield entity


def measure_size(entities):
    validate_measurement(entities)
    bounds = bbox.extents(measurable_entities(entities))
    size = bounds.size
    if not bounds.has_data or not all(math.isfinite(value) and value > 0 for value in (size.x, size.y)) or size.z != 0:
        raise ValueError("图块需要可测量的二维宽深尺寸")
    return size.x, size.y


def place_materials(doc, placement_data):
    layout = doc.modelspace()
    imported = {}
    originals = {}
    size_checks = []
    for index, placement in enumerate(placement_data["placements"]):
        asset_id = str(placement["assetId"])
        try:
            if asset_id not in imported:
                imported[asset_id] = import_material(doc, asset_id, placement_data["materials"][asset_id])
            name, factor = imported[asset_id]
            target_width = placement.get("targetWidth")
            target_depth = placement.get("targetDepth")
            xscale = yscale = factor
            if target_width is not None or target_depth is not None:
                if asset_id not in originals:
                    originals[asset_id] = tuple(value * factor for value in measure_size(doc.blocks[name]))
                width, depth = originals[asset_id]
                xratio = target_width / width if target_width is not None else target_depth / depth
                yratio = target_depth / depth if target_depth is not None else xratio
                xscale *= xratio
                yscale *= yratio
                if not all(math.isfinite(value) and value > 0 for value in (xscale, yscale)):
                    raise ValueError("目标尺寸无法换算为有效比例")
            insert = layout.add_blockref(name, placement["insert"], dxfattribs={
                "xscale": xscale, "yscale": yscale, "zscale": factor, "rotation": placement.get("rotation", 0),
            })
            if target_width is not None or target_depth is not None:
                local = insert.copy()
                local.dxf.insert = (0, 0, 0)
                local.dxf.rotation = 0
                actual = measure_size([local])
                expected = (width * xratio, depth * yratio)
                mm_per_unit = dxf_units.conversion_factor(doc.units, dxf_units.MM)
                if any(abs(measured - target) * mm_per_unit > 0.1 for measured, target in zip(actual, expected)):
                    raise ValueError(f"缩放外尺寸超差，目标 {expected}，实测 {actual}")
                size_checks.append({"index": index, "originalSize": (width, depth), "targetSize": expected, "actualSize": actual, "mmPerUnit": mm_per_unit})
        except (KeyError, TypeError, ValueError, ArithmeticError, ezdxf.DXFError) as error:
            raise ValueError(f"素材 {asset_id} 无法放置：{error}。可改用可测量素材或参考模板重绘。") from error
    return size_checks


def add_projected_view(doc, layer, segments, overlay=None, *, append):
    drawings = [(layer, segments)]
    if overlay is not None:
        drawings.append(overlay)
    if len({name.casefold() for name, _ in drawings}) != len(drawings):
        raise ValueError("视图与附加线条须使用独立图层")
    for name, _ in drawings:
        if name in doc.layers:
            raise ValueError(f"图层 {name} 已存在，请为此视图指定独立图层")
    if doc.units <= 0:
        raise ValueError("当前草稿缺少图纸单位，无法按原尺寸追加 GLB 投影")
    factor = dxf_units.conversion_factor(dxf_units.MM, doc.units)
    layout = doc.modelspace()
    offset = 0
    if append and len(layout):
        current = bbox.extents(layout)
        if not current.has_data or not math.isfinite(current.extmax.x):
            raise ValueError("无法测量当前草稿的边界，不能自动排放追加视图")
        left = min(point[0] for _, lines in drawings for line in lines for point in line)
        right = max(point[0] for _, lines in drawings for line in lines for point in line)
        bottom = min(point[1] for _, lines in drawings for line in lines for point in line)
        top = max(point[1] for _, lines in drawings for line in lines for point in line)
        gap = max(right - left, top - bottom) * factor / 10
        offset = current.extmax.x + gap - left * factor
    for name, lines in drawings:
        doc.layers.new(name)
        for (ax, ay), (bx, by) in lines:
            layout.add_line((ax * factor + offset, ay * factor), (bx * factor + offset, by * factor), dxfattribs={"layer": name})


def generate(recipe_text, units, source_text, placement_json):
    recipe = json.loads(recipe_text)
    placement_data = json.loads(placement_json)
    if not isinstance(recipe, list) or (not recipe and not placement_data["placements"]):
        raise ValueError("请提供绘图配方或素材放置项")
    doc = ezdxf.read(io.StringIO(source_text.removeprefix("\ufeff"), newline=None)) if source_text is not None else ezdxf.new("R2013", setup=True, units=units)
    for index, step in enumerate(recipe, 1):
        location = f"第 {index} 项"
        try:
            target, method = step["target"], step["method"]
            location += f"（{target}.{method}）"
            args, kwargs = step.get("args", []), step.get("kwargs", {})
            if not isinstance(args, list) or not isinstance(kwargs, dict):
                raise ValueError("args 须为位置参数数组，kwargs 须为命名参数对象")
            if target == "layers" and method == "new":
                doc.layers.new(*args, **kwargs)
            elif target == "blocks" and method == "new":
                doc.blocks.new(*args, **kwargs)
            elif target == "layouts" and method == "new":
                doc.layouts.new(*args, **kwargs)
            elif target == "modelspace" and method == "add_projected_view":
                add_projected_view(doc, *args, append=source_text is not None or len(doc.modelspace()) > 0)
            elif target == "modelspace" and method == "keep_drawing_layer":
                if source_text is None or len(args) not in (1, 2):
                    raise ValueError("按图层导出需要现有 DXF 和图层名")
                layer = args[0]
                layers = {name.casefold() for name in [layer, *args[1]]} if len(args) == 2 else {layer.casefold()}
                layout = doc.modelspace()
                keep = [entity for entity in layout if entity.dxf.layer.casefold() in layers]
                present = {entity.dxf.layer.casefold() for entity in keep}
                if present != layers:
                    raise ValueError(f"当前图纸缺少可导出的模型空间图层：{', '.join(sorted(layers - present))}")
                handles = {entity.dxf.handle for entity in keep}
                for entity in list(layout):
                    if entity.dxf.handle not in handles:
                        layout.delete_entity(entity)
            elif method in layout_methods:
                if target == "modelspace":
                    layout = doc.modelspace()
                elif target.startswith("block:"):
                    layout = doc.blocks[target[6:]]
                elif target.startswith("layout:"):
                    layout = doc.layouts.get(target[7:])
                else:
                    raise ValueError("未知的绘图空间")
                result = getattr(layout, method)(*args, **kwargs)
                if method == "add_linear_dim":
                    result.render()
            else:
                raise ValueError("此方法不在生成说明书的支持范围内")
        except (KeyError, TypeError, ValueError, AttributeError, ezdxf.DXFError) as error:
            detail = str(error)
            if isinstance(error, TypeError) and ("has no len()" in detail or "is not iterable" in detail):
                detail += "。坐标须写为 [x,y] 或 [x,y,z]，不能用单个数字"
                if method in ("add_lwpolyline", "add_polyline3d", "add_spline"):
                    detail += "。点列表作为一个参数，args 形如 [[[0,0],[100,0],[100,50]]]"
                elif method == "add_linear_dim":
                    detail += "。base、p1、p2 都是坐标点，args 形如 [[0,-100],[0,0],[100,0]]"
            raise ValueError(f"{location}：{detail}") from error

    size_checks = place_materials(doc, placement_data)
    audit = doc.audit()
    if audit.errors or audit.fixes:
        issues = [*audit.errors, *audit.fixes]
        raise ValueError("DXF 审计发现问题：" + "；".join(issue.message for issue in issues))
    doc.saveas("/candidate.dxf")
    return json.dumps(size_checks, allow_nan=False)


def inspect_geometry(source_text, refs_json):
    doc = ezdxf.read(io.StringIO(source_text.removeprefix("\ufeff"), newline=None))
    try:
        factor = dxf_units.conversion_factor(doc.units, dxf_units.MM) if doc.units > 0 else None
    except (IndexError, TypeError, ValueError, ZeroDivisionError):
        factor = None
    refs = json.loads(refs_json)
    entities = []
    for entity in doc.modelspace():
        handle = entity.dxf.handle
        layer = entity.dxf.layer
        kind = entity.dxftype()
        if not any(
            (not ref.get("handle") or ref["handle"].upper() == handle.upper())
            and (not ref.get("layer") or ref["layer"].upper() == layer.upper())
            and (not ref.get("type") or ref["type"].upper() == kind)
            for ref in refs
        ):
            continue
        result = {"handle": handle, "layer": layer, "type": kind}
        if kind == "LINE":
            result["points"] = [tuple(entity.dxf.start), tuple(entity.dxf.end)]
        elif kind == "LWPOLYLINE":
            result.update(
                points=[tuple(point) for point in entity.vertices_in_wcs()],
                closed=entity.closed,
                curved=entity.has_arc,
                wide=entity.has_width,
            )
        elif kind == "CIRCLE" and tuple(entity.dxf.extrusion) in {(0, 0, 1), (0, 0, -1)}:
            result.update(center=tuple(entity.ocs().to_wcs(entity.dxf.center)), radius=entity.dxf.radius)
        elif kind == "DIMENSION" and entity.dimtype in {0, 1, 3, 4}:
            result.update(measurement=entity.get_measurement(), text=entity.dxf.text)
        entities.append(result)
    return json.dumps({"mmPerUnit": factor, "entities": entities}, allow_nan=False)
`;

let runtime;
async function loadRuntime(wheel) {
    const { loadPyodide } = await import(`${indexURL}pyodide.mjs`);
    const pyodide = await loadPyodide({ indexURL });
    await pyodide.loadPackage(["numpy", "fonttools", "pyparsing", "typing-extensions"]);
    await pyodide.unpackArchive(wheel, "zip", { extractDir: "/ezdxf" });
    pyodide.runPython(generateDxf);
    return pyodide;
}

self.onmessage = async ({ data }) => {
    let pyodide;
    try {
        pyodide = await (runtime ??= loadRuntime(data.wheel));
    } catch {
        self.postMessage({ error: "无法加载 ezdxf 环境，请检查插件资源和浏览器到 jsDelivr 的连接。", fatal: true });
        return;
    }
    try {
        // Pyodide maps undefined to None and null to JsNull.
        pyodide.globals.set("source_text", data.source ?? undefined);
        if (data.kind === "geometry") {
            pyodide.globals.set("refs_json", JSON.stringify(data.refs));
            const geometry = JSON.parse(pyodide.runPython("inspect_geometry(source_text, refs_json)"));
            self.postMessage({ geometry });
        } else {
            pyodide.globals.set("recipe_text", data.recipe);
            pyodide.globals.set("units", data.units);
            const materials = {};
            const placements = (data.placements ?? []).map(({ source, blockName, name, ...placement }) => {
                materials[placement.assetId] = { source, blockName };
                return placement;
            });
            pyodide.globals.set("placement_json", JSON.stringify({ placements, materials }));
            const sizeChecks = JSON.parse(pyodide.runPython("generate(recipe_text, units, source_text, placement_json)"));
            const bytes = pyodide.FS.readFile("/candidate.dxf").buffer;
            pyodide.FS.unlink("/candidate.dxf");
            self.postMessage({ bytes, sizeChecks }, [bytes]);
        }
    } catch (error) {
        const message = String(error?.message ?? error).trim().split("\n").at(-1);
        self.postMessage({ error: `ezdxf ${data.kind === "geometry" ? "几何回读" : "生成"}失败：${message}` });
    } finally {
        pyodide.globals.delete("source_text");
        if (pyodide.globals.has("placement_json")) pyodide.globals.delete("placement_json");
    }
};
