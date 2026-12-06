const indexURL = "https://cdn.jsdelivr.net/pyodide/v0.29.4/full/";

const generateDxf = String.raw`
import io
import json
import sys

sys.path.insert(0, "/ezdxf")
import ezdxf
from ezdxf import units as dxf_units

layout_methods = {
    "add_line", "add_circle", "add_arc", "add_ellipse", "add_lwpolyline",
    "add_polyline3d", "add_spline", "add_point", "add_text", "add_mtext",
    "add_blockref", "add_linear_dim",
}


def generate(recipe_text, units, source_text):
    recipe = json.loads(recipe_text)
    if not isinstance(recipe, list) or not recipe:
        raise ValueError("生成配方应为非空 JSON 数组")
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
            pyodide.runPython("generate(recipe_text, units, source_text)");
            const bytes = pyodide.FS.readFile("/candidate.dxf").buffer;
            pyodide.FS.unlink("/candidate.dxf");
            self.postMessage({ bytes }, [bytes]);
        }
    } catch (error) {
        const message = String(error?.message ?? error).trim().split("\n").at(-1);
        self.postMessage({ error: `ezdxf ${data.kind === "geometry" ? "几何回读" : "生成"}失败：${message}` });
    } finally {
        pyodide.globals.delete("source_text");
    }
};
