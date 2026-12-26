"""AutoCAD only. multiCAD's adapter owns COM startup and document lifecycle."""
import json
import math
import os
import time
import uuid
import winreg
from pathlib import Path

import pythoncom
import win32com.client
from adapters.autocad_adapter import AutoCADAdapter

cad = AutoCADAdapter('autocad')
pending = None


def same(doc, path):
    return bool(doc.Path) and os.path.normcase(doc.FullName) == os.path.normcase(str(path))


def idle():
    if not cad.application.GetAcadState().IsQuiescent:
        raise RuntimeError('busy')


def check(target):
    idle()
    doc = cad.application.ActiveDocument
    if not same(doc, target) or doc.ReadOnly:
        raise RuntimeError('switched')
    return doc


def opened_document(expected):
    # AutoCAD 2020 can return from Add/Open before the active COM proxy exposes
    # its properties. Only poll reads; CadClient enforces the open deadline.
    while True:
        pythoncom.PumpWaitingMessages()
        try:
            if cad.application.GetAcadState().IsQuiescent:
                doc = cad.application.ActiveDocument
                if doc._oleobj_ != expected._oleobj_ or doc.ReadOnly:
                    raise RuntimeError('switched')
                return doc
        except AttributeError:
            pass
        except pythoncom.com_error as exc:
            if exc.hresult not in (-2147418111, -2147417846):  # CALL_REJECTED, RETRYLATER
                raise
        time.sleep(0.1)


def launch():
    processes = win32com.client.GetObject('winmgmts:').ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name='acad.exe'")
    if processes.Count > 1:
        raise RuntimeError('ambiguous')
    try:
        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, cad.config.prog_id + r'\CLSID'):
            pass
    except FileNotFoundError:
        raise RuntimeError('missing')
    try:
        if cad.application and cad.application.Visible:
            return
    except pythoncom.com_error:
        pass
    if not cad.connect():
        raise RuntimeError('busy')
    cad.application.Visible = True


def active_file():
    idle()
    if not cad.application.Documents.Count:
        return '{}'
    doc = cad.application.ActiveDocument
    info = {'path': doc.FullName if doc.Path else '', 'modified': (bool(doc.Path) and not doc.Saved) or bool(doc.GetVariable('DBMOD')),
            'readOnly': bool(doc.ReadOnly)}
    if cad.application.ActiveDocument._oleobj_ != doc._oleobj_:
        raise RuntimeError('switched')
    return json.dumps(info, ensure_ascii=False)


def open_doc(target, data):
    global pending
    idle()
    app = cad.application
    if app.Documents.Count:
        current = app.ActiveDocument
        if not data.get('blank') and same(current, target):
            cad.document = check(target)
            return ''
        if (current.Path and not current.Saved) or current.GetVariable('DBMOD'):
            raise RuntimeError('unsaved')
    source = Path(data.get('dxf') or target)
    if data.get('blank'):
        # Retain the exact document returned by Add, not a refreshed ActiveDocument.
        cad.document = app.Documents.Add()
    else:
        existing = next((doc for doc in app.Documents if same(doc, source)), None)
        if existing is not None:
            existing.Activate()
            cad.document = existing
        elif not cad.open_drawing(str(source)):
            raise RuntimeError('busy')
    doc = opened_document(cad.document)
    if not data.get('blank') and not same(doc, source):
        raise RuntimeError('switched')
    if data.get('blank') or data.get('dxf'):
        pending = (target, doc)
    else:
        check(target)
    for block in doc.Blocks:
        if block.IsXRef:
            try:
                block.XRefDatabase.ModelSpace.Count
            except pythoncom.com_error:
                return '检测到未解析的外部参照，请在 AutoCAD 中检查引用路径。'
    return ''


def coords(values):
    return win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_R8, list(values))


def point(xy):
    return coords([*xy, 0.0])


def properties(entity, spec):
    if spec.get('layer'):
        entity.Layer = spec['layer']
    if spec.get('color'):
        entity.Color = spec['color']


def draw(space, spec):
    kind = spec['kind']
    if kind == 'line':
        obj = space.AddLine(point(spec['start']), point(spec['end']))
    elif kind in ('rectangle', 'polyline'):
        if kind == 'rectangle':
            (x, y), (u, v) = spec['start'], spec['end']
            points = [[x, y], [u, y], [u, v], [x, v]]
        else:
            points = spec['points']
        obj = space.AddLightWeightPolyline(coords(n for pair in points for n in pair))
        obj.Closed = kind == 'rectangle' or spec['closed']
    elif kind == 'circle':
        obj = space.AddCircle(point(spec['center']), spec['radius'])
    elif kind == 'text':
        obj = space.AddText(spec['text'], point(spec['position']), spec['height'])
    elif kind == 'dimension':
        obj = space.AddDimAligned(point(spec['start']), point(spec['end']), point(spec['position']))
    properties(obj, spec)
    return obj.Handle


def inspect(doc, data):
    if data['kind'] == 'drawing':
        return {key: doc.GetVariable(key) for key in ['DWGNAME', 'INSUNITS', 'CLAYER', 'EXTMIN', 'EXTMAX', 'DBMOD']}
    if data['kind'] == 'layers':
        return [{'name': item.Name, 'color': item.Color, 'visible': item.LayerOn} for item in doc.Layers]
    items = [doc.HandleToObject(h) for h in data['handles']] if data.get('handles') else doc.ModelSpace
    result = []
    for entity in items:
        if data.get('layer') and data['layer'] != entity.Layer:
            continue
        row = {'handle': entity.Handle, 'layer': entity.Layer, 'type': entity.ObjectName}
        for key in ['StartPoint', 'EndPoint', 'Center', 'Radius', 'Length', 'Coordinates', 'TextString', 'InsertionPoint', 'Measurement']:
            try:
                row[key] = getattr(entity, key)
            except (AttributeError, pythoncom.com_error):
                pass
        result.append(row)
    return result


def edit(doc, spec):
    kind = spec['kind']
    objects = [doc.HandleToObject(h) for h in spec['handles']]
    if any(obj.OwnerID != doc.ModelSpace.ObjectID for obj in objects):
        raise RuntimeError('operation')
    for obj in objects:
        if kind == 'delete':
            obj.Delete()
        elif kind in ('move', 'copy'):
            (obj.Copy() if kind == 'copy' else obj).Move(point([0, 0]), point(spec['offset']))
        elif kind == 'rotate':
            obj.Rotate(point(spec['center']), math.radians(spec['degrees']))
        elif kind == 'scale':
            obj.ScaleEntity(point(spec['center']), spec['factor'])
        else:
            properties(obj, spec)


def native(doc, spec, target):
    # SendCommand may return while the user is still being prompted. Require the completion marker AND idle.
    marker = uuid.uuid4().hex
    prior = doc.GetVariable('USERS5')
    code = spec['code']
    if spec['kind'] == 'command':
        args = ' '.join(json.dumps(arg, ensure_ascii=False) for arg in code.split('\n'))
        code = f'(command-s {args})'
    doc.SendCommand(f'(progn {code}\n(setvar "USERS5" "{marker}") (princ))\r')
    while True:
        pythoncom.PumpWaitingMessages()
        if cad.application.GetAcadState().IsQuiescent:
            check(target)
            if doc.GetVariable('USERS5') == marker:
                doc.SetVariable('USERS5', prior)
                return '命令已结束，请使用查询工具核实图纸变化'
        time.sleep(0.1)


def execute(op, target, data):
    global pending
    if op == 'launch':
        return launch()
    if op == 'active':
        return active_file()
    if op == 'open':
        return open_doc(target, data)
    if op == 'convert':
        idle()
        if not pending or pending[0] != target or target.exists() or pending[1]._oleobj_ != cad.application.ActiveDocument._oleobj_:
            raise RuntimeError('switched')
        pending[1].SaveAs(str(target))
        pending = None
    doc = check(target)
    value = None
    if op in ('save', 'convert'):
        if op == 'save':
            doc.Save()
        if not doc.Saved:
            raise RuntimeError('save')
    elif op == 'inspect':
        value = json.dumps(inspect(doc, data), ensure_ascii=False)
    elif op == 'draw':
        value = json.dumps([draw(doc.ModelSpace, item) for item in data['entities']])
    elif op == 'edit':
        edit(doc, data)
    elif op == 'layer':
        layer = doc.Layers.Add(data['name'])
        if 'visible' in data:
            layer.LayerOn = data['visible']
        if 'color' in data:
            layer.Color = data['color']
    elif op == 'zoom':
        if data.get('window'):
            cad.application.ZoomWindow(*map(point, data['window']))
        else:
            cad.application.ZoomExtents()
    elif op == 'native':
        value = native(doc, data, target)
    else:
        raise RuntimeError('operation')
    check(target)
    return value
