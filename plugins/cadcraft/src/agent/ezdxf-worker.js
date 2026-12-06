const indexURL = "https://cdn.jsdelivr.net/pyodide/v0.29.4/full/";

const generateDxf = String.raw`
import io
import json
import sys

sys.path.insert(0, "/ezdxf")
import ezdxf

layout_methods = {
    "add_line", "add_circle", "add_arc", "add_ellipse", "add_lwpolyline",
    "add_polyline3d", "add_spline", "add_point", "add_text", "add_mtext",
    "add_blockref", "add_linear_dim",
}


def generate(recipe_text, units):
    recipe = json.loads(recipe_text)
    if not isinstance(recipe, list) or not recipe:
        raise ValueError("生成配方应为非空 JSON 数组")
    doc = ezdxf.read(io.StringIO(source_text)) if source_text is not None else ezdxf.new("R2013", setup=True, units=units)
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


generate(recipe_text, units)
`;

self.onmessage = async ({ data }) => {
    let pyodide;
    try {
        const { loadPyodide } = await import(`${indexURL}pyodide.mjs`);
        pyodide = await loadPyodide({ indexURL });
        await pyodide.loadPackage(["numpy", "fonttools", "pyparsing", "typing-extensions"]);
        await pyodide.unpackArchive(data.wheel, "zip", { extractDir: "/ezdxf" });
    } catch {
        self.postMessage({ error: "无法加载 ezdxf 生成环境，请检查插件资源和浏览器到 jsDelivr 的连接。" });
        return;
    }
    try {
        pyodide.globals.set("recipe_text", data.recipe);
        pyodide.globals.set("units", data.units);
        pyodide.globals.set("source_text", data.source ?? null);
        pyodide.runPython(generateDxf);
        const bytes = pyodide.FS.readFile("/candidate.dxf").buffer;
        self.postMessage({ bytes }, [bytes]);
    } catch (error) {
        const message = String(error?.message ?? error).trim().split("\n").at(-1);
        self.postMessage({ error: `ezdxf 生成失败：${message}` });
    }
};
