const indexURL = "https://cdn.jsdelivr.net/pyodide/v0.29.4/full/";

const generateDxf = String.raw`
import hashlib
import io
import json
import sys

sys.path.insert(0, "/ezdxf")
import ezdxf
from ezdxf import units as dxf_units, xref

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


def place_materials(doc, placement_data):
    layout = doc.modelspace()
    imported = {}
    for placement in placement_data["placements"]:
        asset_id = str(placement["assetId"])
        try:
            if asset_id not in imported:
                imported[asset_id] = import_material(doc, asset_id, placement_data["materials"][asset_id])
            name, factor = imported[asset_id]
            layout.add_blockref(name, placement["insert"], dxfattribs={
                "xscale": factor, "yscale": factor, "zscale": factor, "rotation": placement.get("rotation", 0),
            })
        except (KeyError, TypeError, ValueError, ezdxf.DXFError) as error:
            raise ValueError(f"素材 {asset_id} 无法放置：{error}") from error


def generate(recipe_text, units, source_text, placement_json):
    recipe = json.loads(recipe_text)
    placement_data = json.loads(placement_json)
    if not isinstance(recipe, list) or (not recipe and not placement_data["placements"]):
        raise ValueError("请提供绘图配方或素材放置项")
    doc = ezdxf.read(io.StringIO(source_text.removeprefix("\ufeff"), newline=None)) if source_text is not None else ezdxf.new("R2013", setup=True, units=units)
    for index, step in enumerate(recipe, 1):
        try:
            target, method = step["target"], step["method"]
            args, kwargs = step.get("args", []), step.get("kwargs", {})
            if target == "layers" and method == "new":
                doc.layers.new(*args, **kwargs)
            elif target == "blocks" and method == "new":
                doc.blocks.new(*args, **kwargs)
            elif target == "layouts" and method == "new":
                doc.layouts.new(*args, **kwargs)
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
            raise ValueError(f"第 {index} 项：{error}") from error

    place_materials(doc, placement_data)
    audit = doc.audit()
    if audit.errors or audit.fixes:
        issues = [*audit.errors, *audit.fixes]
        raise ValueError("DXF 审计发现问题：" + "；".join(issue.message for issue in issues))
    doc.saveas("/candidate.dxf")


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
            pyodide.runPython("generate(recipe_text, units, source_text, placement_json)");
            const bytes = pyodide.FS.readFile("/candidate.dxf").buffer;
            pyodide.FS.unlink("/candidate.dxf");
            self.postMessage({ bytes }, [bytes]);
        }
    } catch (error) {
        const message = String(error?.message ?? error).trim().split("\n").at(-1);
        self.postMessage({ error: `ezdxf ${data.kind === "geometry" ? "几何回读" : "生成"}失败：${message}` });
    } finally {
        pyodide.globals.delete("source_text");
        if (pyodide.globals.has("placement_json")) pyodide.globals.delete("placement_json");
    }
};
