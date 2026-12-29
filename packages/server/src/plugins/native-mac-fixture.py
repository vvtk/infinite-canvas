"""Exercise the desktop adapter without launching an application or sending system events."""
import runpy
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class MacAdapter(unittest.TestCase):
    def setUp(self):
        sys.modules['server'] = SimpleNamespace(_lsp_str=str, BUNDLE='mock', _wrap=str)
        script = Path(__file__).resolve().parents[4] / 'apps/desktop/autocad/mac.py'
        self.g = runpy.run_path(str(script))['open_doc'].__globals__
        self.clock = 0
        self.g.update(process_id=42, subprocess=Mock(), time=SimpleNamespace(monotonic=lambda: self.clock, sleep=self.advance))
        self.g['begin_request']('open')
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.target = Path(folder.name) / 'test.dwg'
        runtime = Path(folder.name) / 'runtime'
        runtime.mkdir()
        cwd = patch.object(Path, 'cwd', return_value=runtime)
        cwd.start()
        self.addCleanup(cwd.stop)

    def advance(self, seconds):
        self.clock += seconds

    def error(self, code, step, fn, *args):
        with self.assertRaises(self.g['AutomationError']) as raised:
            fn(*args)
        self.assertEqual((str(raised.exception), raised.exception.step), (code, step))

    def test_focus(self):
        g = self.g
        g['process_query'] = lambda step, *_: 'true' if step == 'focus' and self.clock >= .5 else 'false'
        g['wait_focus']()
        self.assertEqual(self.clock, .5)
        g['process_query'] = lambda *_: 'false'
        self.error('focus', 'focus_wait', g['wait_focus'])
        self.assertEqual(self.clock, 3.5)
        g['process_query'] = lambda *_: 'true'
        self.error('dialog', 'dialog', g['wait_focus'])
        self.assertEqual(self.clock, 3.5)
        g['osa'] = Mock(side_effect=['', 'false', 'true', 'focus'])
        g['process_query'] = lambda step, *_: g['osa'](step)
        self.error('focus', 'keystroke', lambda: g['keystroke']('mock', opening=True))
        self.assertIn('is not 42', g['osa'].call_args.args[2])
        self.assertFalse(g['request_state']['openDispatched'])

    def test_windows_and_deadlines(self):
        g = self.g
        g['check_dialog'] = Mock()
        for title, state in [('', 'empty'), ('AutoCAD 2024 - Welcome', 'welcome'), ('欢迎', 'welcome')]:
            g['process_query'] = Mock(return_value=title)
            self.assertEqual(g['active_file'](), '{}')
            self.assertEqual(g['request_state']['windowState'], state)
        self.clock = 299.95
        self.error('busy', 'document_wait', g['open_doc'], self.target, {'resume': True})
        self.assertEqual(self.clock, 300)
        g['begin_request']('inspect')
        g.update(documents=lambda: 'test.dwg', send_keys=Mock())
        self.clock += 59.95
        self.error('busy', 'receipt', g['lisp'], 'mock')
        self.assertEqual(self.clock, 360)
        g['send_keys'].assert_called_once()

    def test_drawing_identity(self):
        g = self.g
        other = str(self.target.parent / 'other' / self.target.name)
        g.update(check_dialog=Mock(), documents=lambda: 'test.dwg', active=Mock(side_effect=[other, other] + [str(self.target)] * 3),
                 lisp=lambda code: '1' if 'WRITESTAT' in code else '0')
        g['open_doc'](self.target, {})
        self.assertGreater(self.clock, 0)
        g['active'] = lambda: other
        self.error('wrong_document', 'document_identity', g['open_doc'], self.target, {'resume': True})
        g['active'] = lambda: str(self.target)
        g['open_doc'](self.target, {'resume': True})
        g['open_doc'](self.target, {})
        g['lisp'] = lambda _: '0'
        self.error('read_only', 'writable', g['open_doc'], self.target, {})
        g['subprocess'].run.assert_called_once()

    def test_blank_resume(self):
        g = self.g
        data = {'blank': True, 'operationId': str(uuid.uuid4())}
        g.update(check_dialog=Mock(), documents=Mock(side_effect=['', 'Drawing1']), keystroke=Mock(),
                 active=lambda: 'Drawing1.dwg', lisp=lambda code: '1' if 'WRITESTAT' in code else '0')
        g['open_doc'](self.target, data)
        data['resume'] = True
        g['documents'] = lambda: 'Drawing1'
        g['open_doc'](self.target, data)
        g['active'] = lambda: 'Drawing2.dwg'
        self.error('wrong_document', 'document_identity', g['open_doc'], self.target, data)
        g['keystroke'].assert_called_once()
        self.assertIsNone(g['pending'])


if __name__ == '__main__':
    unittest.main()
