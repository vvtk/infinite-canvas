export const dxfUnits = { unitless: 0, mm: 4, cm: 5, m: 6, in: 1, ft: 2 };

const docs = "https://ezdxf.readthedocs.io/en/stable/";
const layoutDocs = `${docs}layouts/layouts.html`;
const sections = [
    {
        topic: "配方与单位 recipe units",
        text: "recipe 是 JSON 数组字符串。每项包含 target、method，可选 args（位置参数数组）、kwargs（命名参数对象）。单位通过新建候选的 units 指定。坐标点必须是 [x,y] 或 [x,y,z]，不能传单个数字。坐标和长度直接使用该单位，角度用度，省略 Z 的点位于 XY 平面。输出格式为 DXF R2013。",
        example: '[{"target":"modelspace","method":"add_lwpolyline","args":[[[0,0],[100,0],[100,50],[0,50]]],"kwargs":{"close":true}}]',
        source: `${docs}tutorials/simple_drawings.html`,
    },
    {
        topic: "几何 line circle arc ellipse polyline spline point",
        text: "target 可为 modelspace、block:图块名或 layout:布局名。支持 add_line(start, end)、add_circle(center, radius)、add_arc(center, radius, start_angle, end_angle)、add_ellipse(center, major_axis, ratio)、add_lwpolyline(points, close=True)、add_polyline3d(points, close=True)、add_spline(fit_points, degree=3) 和 add_point(location)。每个方法均可通过 kwargs.dxfattribs 指定图层、颜色等。多段线和样条曲线的点列表都是一个参数，args 形如 [[[0,0],[100,0],[100,50]]]。闭合轮廓用 kwargs.close=true，无需重复首点。",
        source: layoutDocs,
    },
    {
        topic: "文本与标注 text mtext dimension",
        text: "add_text 的 args 只放文字，字高用 kwargs.height，位置用 kwargs.dxfattribs.insert。add_mtext(text) 可通过 kwargs.dxfattribs 的 insert、char_height、width 指定插入点、字高和宽度。add_linear_dim 的 base、p1、p2 都是坐标点，分别为标注线经过点和两个测量点，角度填 kwargs.angle，生成器会调用 render()。",
        example: '{"target":"modelspace","method":"add_linear_dim","args":[[0,-100],[0,0],[100,0]],"kwargs":{"angle":0}}',
        source: layoutDocs,
    },
    {
        topic: "图层 layer layers",
        text: "先用 target=layers、method=new、args=[图层名] 建图层。用 kwargs.dxfattribs 设置图层颜色等属性。添加实体时用 kwargs.dxfattribs.layer 指定实体所属图层。",
        example: '{"target":"layers","method":"new","args":["WALL"],"kwargs":{"dxfattribs":{"color":7}}}',
        source: `${docs}tutorials/layers.html`,
    },
    {
        topic: "图块与布局 block blockref layouts paperspace",
        text: "用 target=blocks、method=new、args=[图块名] 建图块。用 target=block:图块名 添加图块内实体。用 target=modelspace、method=add_blockref、args=[图块名,[x,y]] 插入图块。用 target=layouts、method=new、args=[布局名] 建图纸空间，再用 target=layout:布局名 添加实体。",
        source: `${docs}tasks/add_layouts.html`,
    },
];

export const ezdxfManual = sections.map(({ topic, text, example, source }) => [
    `### ${topic}`, text, example && `示例：${example}`, `参考：${source}`,
].filter(Boolean).join("\n")).join("\n\n");
