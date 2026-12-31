"""Exercise the desktop adapter without launching an application or sending system events."""
import json
import plistlib
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class MacAdapter(unittest.TestCase):
    def setUp(self):
        sys.modules['server'] = SimpleNamespace(_lsp_str=str, APP='/Applications/AutoCAD 2024.app', BUNDLE='mock', _wrap=str)
        script = Path(__file__).resolve().parents[4] / 'apps/desktop/autocad/mac.py'
        self.g = runpy.run_path(str(script))['open_doc'].__globals__
        self.clock = 0
        self.g.update(process_id=42, subprocess=Mock(), time=SimpleNamespace(monotonic=lambda: self.clock, sleep=self.advance))
        self.g['begin_request']('open')
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.target = Path(folder.name) / 'test.dwg'
        runtime = Path(folder.name) / 'runtime with spaces'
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
        self.assertEqual(g['request_state']['focusMs'], 3500)
        g['process_query'] = lambda *_: 'true'
        self.error('dialog', 'dialog', g['wait_focus'])
        self.assertEqual(self.clock, 3.5)
        g['osa'] = Mock(side_effect=['', 'false', 'true', 'focus'])
        g['process_query'] = lambda step, *_: g['osa'](step)
        self.error('focus', 'keystroke', lambda: g['keystroke']('mock'))
        self.assertIn('is not 42', g['osa'].call_args.args[2])
        self.assertFalse(g['request_state']['openDispatched'])

    def test_windows_and_deadlines(self):
        g = self.g
        g['check_dialog'] = Mock()
        for title, state in [('', 'empty'), ('AutoCAD 2024 - Welcome', 'welcome'), ('欢迎', 'welcome')]:
            g['process_query'] = Mock(return_value=title)
            self.assertEqual(json.loads(g['active_file']()), {'noDocument': True})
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
        self.assertEqual(g['request_state']['receiptFiles'], 'no_output')
        self.assertEqual(g['request_state']['receiptMs'], 50)

    def test_load_failure(self):
        g = self.g
        def reject(command):
            self.assertNotRegex(command, r'\s')
            self.assertIn('(vl-catch-all-apply(read"load")(list(strcat""ic-path)))', command)
            self.assertIn('(strcat""ic-path".failed")', command)
            self.assertIn(g['mac'].LSP.as_posix().replace(' ', r'\040'), command)
            g['mac'].LSP.with_suffix('.lsp.failed').touch()
        g.update(quote=json.dumps, check_dialog=Mock(), documents=lambda: 'test.dwg', send_keys=Mock(side_effect=reject))
        self.error('lisp_load', 'lisp', g['lisp'], 'mock')
        self.assertEqual(self.clock, 0)
        g['send_keys'].assert_called_once()
        self.assertFalse(list(g['mac'].LSP.parent.iterdir()))

    def test_partial_receipt(self):
        g = self.g
        g.update(check_dialog=Mock(), documents=lambda: 'test.dwg',
                 send_keys=Mock(side_effect=lambda _: g['mac'].OUT.write_text('partial')))
        self.error('busy', 'receipt', g['lisp'], 'mock', .2)
        self.assertEqual(g['request_state']['receiptFiles'], 'output_only')
        self.assertEqual(g['request_state']['receiptMs'], 200)
        g['send_keys'].assert_called_once()
        self.assertFalse(g['mac'].OUT.exists())
        g['begin_request']('open')
        g['send_keys'] = lambda _: g['mac'].DONE.touch()
        self.error('operation', 'receipt', g['lisp'], 'mock')
        self.assertNotIn('receiptFiles', g['request_state'])
        g['send_keys'] = lambda _: g['wait_focus']()
        g['process_query'] = lambda *_: 'false'
        self.error('focus', 'focus_wait', g['lisp'], 'mock')
        self.assertNotIn('receiptFiles', g['request_state'])

    def test_snapshot(self):
        g = self.g
        path = '/drawing/A|中文.dwg'
        raw = json.dumps('1|1|0|' + path)
        g.update(documents=lambda: 'test.dwg', lisp=Mock(return_value=raw))
        self.assertEqual(json.loads(g['active_file']()), {'path': path, 'modified': True, 'readOnly': True})
        self.assertEqual(g['lisp'].call_count, 2)
        for bad in ('', 'null', '"1|0|1"', '"1|x|1|file"', '"2|0|1|file"', '"1|0|2|file"', '"1|0|1|"'):
            g['lisp'] = Mock(return_value=bad)
            self.error('wrong_document', 'document_identity', g['active_file'])
        for changed in ['1|2|0|' + path, '1|1|1|' + path, '1|1|0|other']:
            g['lisp'] = Mock(side_effect=[raw, json.dumps(changed)])
            self.error('wrong_document', 'document_identity', g['active_file'])

    def test_drawing_identity(self):
        g = self.g
        other = str(self.target.parent / 'other' / self.target.name)
        target = str(self.target)
        snapshot = (target, True, 0, True)
        g.update(check_dialog=Mock(), documents=lambda: 'test.dwg', active=Mock(side_effect=[other, target]),
                 document_snapshot=Mock(side_effect=[(other, True, 0, True), snapshot, snapshot]), lisp=lambda _: '0')
        g['open_doc'](self.target, {})
        self.assertEqual(g['request_state']['documentMs'], 200)
        self.assertIn('openDispatchMs', g['request_state'])
        g['document_snapshot'] = lambda: (other, True, 0, True)
        self.error('wrong_document', 'document_identity', g['open_doc'], self.target, {'resume': True})
        g['active'] = lambda: target
        g['document_snapshot'] = lambda: snapshot
        g['open_doc'](self.target, {'resume': True})
        g['open_doc'](self.target, {})
        g['document_snapshot'] = lambda: (target, True, 0, False)
        self.error('read_only', 'writable', g['open_doc'], self.target, {})
        g['document_snapshot'] = Mock(side_effect=[snapshot, (target, True, 1, True)])
        self.error('wrong_document', 'document_identity', g['open_doc'], self.target, {})
        g['subprocess'].run.assert_called_once()

    def test_file_launch(self):
        g = self.g
        app = self.target.parent / 'AutoCAD 2024.app'
        (app / 'Contents').mkdir(parents=True)
        (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier': 'com.autodesk.AutoCAD2024'}))
        g['subprocess'].check_output.return_value = ''
        g.update(osa=Mock(side_effect=['true', '0', 'true', '0', '1', '42', '']),
                 process_query=Mock(return_value='true'), wait_focus=Mock())
        with patch.object(Path, 'glob', lambda root, pattern: [app] if str(root).endswith('Autodesk') and pattern == 'AutoCAD*.app' else []):
            self.assertEqual(g['execute']('probe', Path(), {}), '0')
            g['subprocess'].run.assert_not_called()
            self.assertEqual(g['execute']('launch', self.target, {'withFile': True}), '42')
            self.assertTrue(g['request_state']['openDispatched'])
            g['subprocess'].run.assert_called_once()
            self.assertEqual(g['subprocess'].run.call_args.args[0], ['/usr/bin/open', '-a', str(app), str(self.target)])

    def test_blank_resume(self):
        g = self.g
        target = str(self.target)
        g.update(check_dialog=Mock(), documents=Mock(side_effect=['', '', 'test.dwg']), keystroke=Mock(),
                 active=lambda: target, lisp=lambda _: '0', document_snapshot=lambda: (target, True, 0, True))
        g['open_doc'](self.target, {})
        g['documents'] = lambda: 'test.dwg'
        g['open_doc'](self.target, {'resume': True})
        g['document_snapshot'] = lambda: (target, False, 0, True)
        self.error('wrong_document', 'document_identity', g['open_doc'], self.target, {'resume': True})
        g['subprocess'].run.assert_called_once()
        self.assertEqual(g['subprocess'].run.call_args.args[0], ['/usr/bin/open', '-a', g['mac'].APP, target])
        g['keystroke'].assert_not_called()
        self.assertIsNone(g['pending'])


if __name__ == '__main__':
    unittest.main()
