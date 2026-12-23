"""Private stdio entry point. Never start the upstream dashboard or forward arbitrary tools."""
import base64
import json
import tempfile
import sys
from pathlib import Path

sys.path[:0] = [str(Path(__file__).parent), sys.argv[1]]
import server

if sys.platform == 'win32':
    from windows import execute
else:
    from mac import execute


def viewport(target):
    # Both adapters guard the active document before and after this fixed command.
    with tempfile.TemporaryDirectory() as folder:
        png = Path(folder) / 'viewport.png'
        execute('native', target, {'kind': 'command', 'code': f'_.PNGOUT\n{png.as_posix()}\n'})
        return base64.b64encode(png.read_bytes()).decode('ascii')


@server.mcp.tool()
async def canvas_cad(op: str, target: str, input: dict) -> str:
    # Keep COM proxies on the MCP event-loop thread. The host serializes all calls.
    try:
        value = viewport(Path(target)) if op == 'viewport' else execute(op, Path(target), input)
        return json.dumps({'ok': True, 'value': value or ''}, ensure_ascii=False)
    except Exception as exc:
        # Only stable error codes leave the service, not file paths or upstream tracebacks.
        code = str(exc)
        if code not in ('missing', 'ambiguous', 'permission', 'switched', 'busy', 'save'):
            code = 'operation'
        return json.dumps({'ok': False, 'error': code})


if '--check' not in sys.argv:
    server.mcp.run(transport='stdio')
