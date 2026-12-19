"""Private stdio entry point. Never start the upstream dashboard or forward arbitrary tools."""
import json
import sys
from pathlib import Path

sys.path[:0] = [str(Path(__file__).parent), sys.argv[1]]
import server

if sys.platform == 'win32':
    from windows import execute
else:
    from mac import execute


@server.mcp.tool()
async def canvas_cad(op: str, target: str, input: dict) -> str:
    # Keep COM proxies on the MCP event-loop thread. The host serializes all calls.
    try:
        value = execute(op, Path(target), input)
        return json.dumps({'ok': True, 'value': value or ''}, ensure_ascii=False)
    except Exception as exc:
        # Only stable error codes leave the service, not file paths or upstream tracebacks.
        code = str(exc)
        if code not in ('missing', 'permission', 'switched', 'busy', 'save'):
            code = 'operation'
        return json.dumps({'ok': False, 'error': code})


if '--check' not in sys.argv:
    server.mcp.run(transport='stdio')
