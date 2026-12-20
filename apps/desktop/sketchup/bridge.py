"""stdio MCP endpoint backed by sketchup-mcp2's authenticated connection."""
import asyncio
import json
from pathlib import Path
import sys

sys.path.insert(0, sys.argv[1])
from mcp.server.fastmcp import FastMCP
from sketchup_mcp import __version__
from sketchup_mcp.connection import SketchUpConnection
from sketchup_mcp.errors import AuthenticationError, IncompatibleVersionError

if __version__ != '0.5.0':
    raise RuntimeError('SketchUp MCP version mismatch')
server = FastMCP('infinite-canvas-sketchup')
connection = None


@server.tool()
async def canvas_sketchup(op: str, target: str, data: dict) -> str:
    global connection
    try:
        if op == 'ready':
            root = Path.cwd().parent
            endpoint = root / f'instance-{int(data["pid"])}.json'
            # Only wait for publication of the endpoint. Never resend a command.
            while not endpoint.is_file():
                await asyncio.sleep(0.25)
            instance = json.loads(endpoint.read_text(encoding='utf-8'))
            token = (root / 'auth_token').read_text(encoding='ascii').strip()
            connection = SketchUpConnection('127.0.0.1', instance['port'], 120, token=token)
        if not connection:
            return json.dumps({'error': 'missing'})
        connection.timeout = 300 if op in ('open', 'new', 'save') else 120 if op == 'ready' else 60
        result = await connection.send_command('canvas_sketchup', {'op': op, 'target': target, 'data': data})
        return result['content'][0]['text']
    except (AuthenticationError, IncompatibleVersionError):
        return json.dumps({'error': 'authentication'})
    except (ConnectionError, OSError):
        return json.dumps({'error': 'connection'})


if __name__ == '__main__' and '--check' not in sys.argv:
    server.run(transport='stdio')
