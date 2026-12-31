"""Private stdio entry point. Never start the upstream dashboard or forward arbitrary tools."""
import base64
import json
import tempfile
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from native_receipt import acknowledge

sys.path[:0] = [str(Path(__file__).parent), sys.argv[1]]
import server

if sys.platform == 'win32':
    from windows import execute, check as preflight
else:
    from mac import AutomationError, begin_request, execute, preflight, request_state


def viewport(target):
    # Both adapters guard the active document before and after this fixed command.
    with tempfile.TemporaryDirectory() as folder:
        png = Path(folder) / 'viewport.png'
        execute('native', target, {'kind': 'command', 'code': f'_.PNGOUT\n{png.as_posix()}\n'})
        return base64.b64encode(png.read_bytes()).decode('ascii')


@server.mcp.tool()
async def canvas_cad(op: str, target: str, input: dict, ticket: str = "") -> str:
    # Keep COM proxies on the MCP event-loop thread. The host serializes all calls.
    started = False
    try:
        if sys.platform == 'darwin':
            begin_request(op)
        if ticket or op in ('zoom', 'viewport'):
            doc = None if op == 'convert' else preflight(Path(target))
            if doc is not None and op in ('zoom', 'viewport') and doc.GetVariable('VIEWSIZE') <= 0:
                raise RuntimeError('busy')
            acknowledge(ticket, 'unknown')
        started = True
        value = viewport(Path(target)) if op == 'viewport' else execute(op, Path(target), input)
        acknowledge(ticket, 'completed', value or '')
        detail = {'step': 'document_identity', **request_state} if sys.platform == 'darwin' and op == 'open' else {}
        return json.dumps({'ok': True, 'value': value or '', **detail}, ensure_ascii=False)
    except Exception as exc:
        if not started:
            acknowledge(ticket, 'not_started')
        # Only stable error codes leave the service, not file paths or upstream tracebacks.
        code = str(exc)
        if getattr(exc, 'hresult', None) in (-2147418111, -2147417846):
            code = 'busy'
        if isinstance(exc, PermissionError) or getattr(exc, 'hresult', None) == -2147024891:
            code = 'permission'
        if sys.platform == 'darwin' and (op == 'open' or op == 'launch' and input.get('withFile')) and not isinstance(exc, AutomationError):
            exc = AutomationError(code if code in ('switched', 'permission', 'unsaved') else 'operation', 'open_request')
            code = str(exc)
        if sys.platform == 'darwin' and isinstance(exc, AutomationError):
            return json.dumps({'ok': False, 'error': code, 'step': exc.step, 'appleScriptNumber': exc.number,
                               **request_state, 'not_started': not started or request_state.get('openDispatched') is False})
        if code not in ('missing', 'ambiguous', 'permission', 'switched', 'busy', 'save', 'unsaved'):
            code = 'operation'
        return json.dumps({'ok': False, 'error': code, 'not_started': not started})


if '--check' not in sys.argv:
    server.mcp.run(transport='stdio')
