"""stdio MCP endpoint backed by sketchup-mcp2's authenticated connection."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).parent.parent))
from native_receipt import acknowledge

sys.path.insert(0, sys.argv[1])
from mcp.server.fastmcp import FastMCP
from sketchup_mcp import __version__
from sketchup_mcp.connection import SketchUpConnection
from sketchup_mcp.errors import AuthenticationError, IncompatibleVersionError, SketchUpError

if __version__ != '0.5.0':
    raise RuntimeError('SketchUp MCP version mismatch')
server = FastMCP('infinite-canvas-sketchup')
connection = None


@server.tool()
async def canvas_sketchup(op: str, target: str, data: dict, ticket: str = "") -> str:
    global connection
    started = False
    try:
        if op == 'ready':
            root = Path.cwd().parent
            endpoint = root / f'instance-{int(data["pid"])}.json'
            instance = json.loads(endpoint.read_text(encoding='utf-8'))
            token = (root / 'auth_token').read_text(encoding='ascii').strip()
            connection = SketchUpConnection('127.0.0.1', instance['port'], 120, token=token)
        if not connection:
            return json.dumps({'error': 'connection', 'not_started': True})
        connection.timeout = 300 if op in ('open_request', 'open', 'new', 'save', 'confirm_camera') else 120 if op == 'ready' else 60
        await connection.ensure_connected()
        acknowledge(ticket, 'unknown')
        started = True
        result = await connection.send_command('canvas_sketchup', {'op': op, 'target': target, 'data': data, 'ticket': ticket})
        text = result['content'][0]['text']
        if ticket:
            reply = json.loads(text)
            if reply.get('ok') is True:
                acknowledge(ticket, 'completed', reply.get('value'))
            elif reply.get('not_started'):
                acknowledge(ticket, 'not_started')
        return text
    except (AuthenticationError, IncompatibleVersionError):
        reason = 'authentication'
    except SketchUpError as exc:
        reason = 'connection' if exc.code == -32000 else 'operation'
    except OSError:
        reason = 'connection'
    if not started:
        acknowledge(ticket, 'not_started')
    return json.dumps({'error': reason, 'not_started': not started})


if __name__ == '__main__' and '--check' not in sys.argv:
    server.run(transport='stdio')
