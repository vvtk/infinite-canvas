"""Private, per-dispatch acknowledgements independent of the MCP response stream."""
import json
import os
from pathlib import Path
from uuid import UUID


def acknowledge(ticket, outcome, value=None):
    if not ticket:
        return
    folder = Path.cwd().parent / 'acks'
    folder.mkdir(mode=0o700, exist_ok=True)
    path = folder / (str(UUID(ticket)) + '.json')
    temporary = path.with_suffix('.tmp')
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf-8') as stream:
        json.dump({'outcome': outcome, 'value': value}, stream, ensure_ascii=False)
    os.replace(temporary, path)
