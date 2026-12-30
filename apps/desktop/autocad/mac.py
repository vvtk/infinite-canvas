"""macOS adapter for medjbilou/autocad-mac-mcp. Never approve AutoCAD dialogs on the user's behalf."""
import hashlib
import json
import plistlib
import re
import subprocess
import time
import unicodedata
import uuid
from contextlib import contextmanager
from pathlib import Path

import server as mac

quote = mac._lsp_str
pending = None
# The stdio bridge serializes requests. All nested calls share one monotonic deadline.
deadline = None
focus_deadline = None
process_id = None
request_state = {}
full_name = '(strcat (getvar "DWGPREFIX") (getvar "DWGNAME"))'


class AutomationError(RuntimeError):
    def __init__(self, code, step, number=None):
        super().__init__(code)
        self.step = step
        self.number = number


def begin_request(op):
    global deadline
    request_state.clear()
    if op == 'open':
        request_state['openDispatched'] = False
    seconds = 120 if op == 'launch' else 300 if op in ('open', 'convert', 'save') else 60
    deadline = time.monotonic() + seconds


@contextmanager
def timed(field):
    start = time.monotonic()
    try:
        yield
    finally:
        request_state[field] = request_state.get(field, 0) + round((time.monotonic() - start) * 1000)


def remaining(step):
    now = time.monotonic()
    if focus_deadline is not None and now >= focus_deadline:
        raise AutomationError('focus', 'focus_wait')
    if deadline is not None and now >= deadline:
        raise AutomationError('busy', step)
    return min(deadline or float('inf'), focus_deadline or float('inf')) - now


def pause(step, interval=0.2):
    time.sleep(min(interval, remaining(step)))
    remaining(step)


def osa(step, *lines):
    try:
        # Never retry a timed-out keystroke: the first event may already be queued.
        args = ['/usr/bin/osascript', *[arg for line in lines for arg in ('-e', line)]]
        return subprocess.run(args, check=True, capture_output=True, text=True, timeout=remaining(step)).stdout.strip()
    except subprocess.TimeoutExpired:
        if focus_deadline is not None:
            raise AutomationError('focus', 'focus_wait') from None
        raise AutomationError('busy', step) from None
    except subprocess.CalledProcessError as exc:
        match = re.search(r'\((-?\d+)\)\s*$', exc.stderr or '')
        number = int(match[1]) if match else None
        if number == -1743:
            code = 'automation'
        elif number in (-25211, 1001, 1002):
            code = 'accessibility'
        elif number in (-1712, -600, -609):
            code = 'busy'
        else:
            code = 'applescript'
        raise AutomationError(code, step, number) from None
    except OSError:
        raise AutomationError('applescript', step) from None


def process_query(step, *commands):
    return osa(step, 'tell application "System Events"',
               f'tell (first process whose unix id is {process_id} and bundle identifier is "{mac.BUNDLE}")',
               *commands, 'end tell', 'end tell')


def documents():
    # Do not depend on the English Window menu or a specific release's title separator.
    titles = process_query('windows', 'get name of every window')
    # A welcome window is not a drawing. Never use a title to authorize a command.
    if re.fullmatch(r'(?:(?:Autodesk )?AutoCAD(?: \d{4})?(?: for Mac)?[ :–—-]*)?(?:Start(?: Page)?|Welcome|开始|欢迎|起始页)?', titles.strip(), re.I):
        request_state['windowState'] = 'welcome' if titles else 'empty'
        return ''
    request_state['windowState'] = 'drawing'
    return titles


def check_dialog():
    # With no drawing open, window 1 may not exist at all.
    if process_query('dialog', 'if (count of windows) is 0 then return false',
                     'if exists (first window whose subrole is "AXDialog") then return true',
                     'if exists (first window whose subrole is "AXSystemDialog") then return true',
                     'return exists sheet 1 of window 1') == 'true':
        raise AutomationError('dialog', 'dialog')


@timed('focusMs')
def wait_focus():
    global focus_deadline
    focus_deadline = time.monotonic() + 3
    try:
        while True:
            check_dialog()
            if process_query('focus', 'return frontmost') == 'true':
                return
            pause('focus_wait', 0.25)
    finally:
        focus_deadline = None


def activate():
    osa('activate', f'tell application id "{mac.BUNDLE}" to activate')
    wait_focus()


def keystroke(*commands, opening=False):
    activate()
    # Never send Escape, click dialogs, or type if focus has moved elsewhere.
    if opening:
        request_state['openDispatched'] = True
    guard = f'if (unix id of first process whose frontmost is true) is not {process_id} then return "focus"'
    result = osa('keystroke', 'tell application "System Events"',
                 *[line for command in commands for line in (guard, command)], 'end tell')
    if result == 'focus':
        if opening:
            request_state['openDispatched'] = False
        raise AutomationError('focus', 'keystroke')


def send_keys(text):
    keystroke(f'keystroke {quote(text)}', 'key code 36')


def launch(expected_pid=None):
    global process_id
    candidates = []
    running = subprocess.check_output(['ps', '-axo', 'command='], text=True, timeout=remaining('instance'))
    for root in (Path('/Applications'), Path('/Applications/Autodesk'), Path.home() / 'Applications'):
        for app in [*root.glob('AutoCAD*.app'), *root.glob('AutoCAD*/*.app')]:
            info = app / 'Contents/Info.plist'
            if not info.is_file():
                continue
            metadata = plistlib.loads(info.read_bytes())
            bundle = metadata.get('CFBundleIdentifier', '')
            if re.fullmatch(r'com\.autodesk\.AutoCAD[0-9.]*', bundle, re.I):
                version = tuple(map(int, re.findall(r'\d+', metadata.get('CFBundleShortVersionString', ''))))
                candidates.append((str(app) + '/Contents/MacOS/' in running, version, app.name, bundle))
    if not candidates:
        raise RuntimeError('missing')
    if sum(1 for live, *_ in candidates if live) > 1:
        raise RuntimeError('ambiguous')
    live, _, _, mac.BUNDLE = max(candidates)
    # Query through the same System Events channel that will actually control CAD.
    if osa('permissions', 'tell application "System Events" to return UI elements enabled') != 'true':
        raise AutomationError('accessibility', 'permissions')
    processes = f'processes whose bundle identifier is "{mac.BUNDLE}"'
    count = int(osa('instance', f'tell application "System Events" to count ({processes})'))
    if expected_pid and not count:
        raise AutomationError('instance_changed', 'instance')
    if not live and not count:
        subprocess.run(['open', '-b', mac.BUNDLE], check=True, timeout=remaining('startup'))
    while not count:
        pause('startup')
        count = int(osa('startup', f'tell application "System Events" to count ({processes})'))
    if count != 1:
        raise AutomationError('ambiguous', 'instance')
    process_id = int(osa('instance', 'tell application "System Events"',
                         f'return unix id of first process whose bundle identifier is "{mac.BUNDLE}"', 'end tell'))
    if expected_pid and expected_pid != process_id:
        raise AutomationError('instance_changed', 'instance')
    osa('activate', f'tell application id "{mac.BUNDLE}" to activate')
    # A running process may still be loading. The menu bar is usable even without a drawing.
    while process_query('startup', 'return exists menu bar 1') != 'true':
        check_dialog()
        pause('startup')
    wait_focus()
    return str(process_id)


def lisp(code, timeout=60):
    check_dialog()
    # Separate request files prevent an old, timed-out LISP call acknowledging a later command.
    folder = Path.cwd() / 'scripts'
    folder.mkdir(mode=0o700, exist_ok=True)
    key = uuid.uuid4().hex
    mac.LSP, mac.OUT, mac.DONE = [folder / (key + ext) for ext in ['.lsp', '.out', '.done']]
    try:
        # Use the pinned adapter's wrapper, but cap its reply wait *after* activation.
        if not documents():
            raise AutomationError('busy', 'windows')
        mac.LSP.write_text(mac._wrap(code), encoding='utf-8')
        send_keys(f'(load {quote(mac.LSP.as_posix())})')
        with timed('receiptMs'):
            until = time.monotonic() + min(timeout, remaining('receipt'))
            while not mac.DONE.exists():
                if time.monotonic() >= until:
                    raise TimeoutError()
                pause('receipt')
                if not mac.DONE.exists():
                    check_dialog()
            try:
                result = mac.OUT.read_text(encoding='utf-8').strip()
            except (FileNotFoundError, UnicodeDecodeError):
                raise AutomationError('operation', 'receipt') from None
        if result.startswith('ERROR:'):
            raise RuntimeError('operation')
        if result == '"IC_WRONG_DOCUMENT"':
            raise RuntimeError('switched')
        return result
    except (TimeoutError, AutomationError) as exc:
        # Both the individual command and the shared deadline can expire here.
        if isinstance(exc, AutomationError) and (exc.step != 'receipt' or str(exc) != 'busy'):
            raise
        request_state['receiptFiles'] = 'output_only' if mac.OUT.is_file() else 'no_output'
        if isinstance(exc, AutomationError):
            raise
        check_dialog()
        raise AutomationError('busy', 'receipt') from None
    finally:
        for file in (mac.LSP, mac.OUT, mac.DONE):
            file.unlink(missing_ok=True)


def identity(path):
    return unicodedata.normalize('NFC', str(path))


def active():
    return json.loads(lisp(full_name))


def preflight(target):
    if identity(active()) != identity(target):
        raise RuntimeError('switched')


def checked(target, code, timeout=60):
    current = active()
    if identity(current) != identity(target):
        raise RuntimeError('switched')
    # Test the path inside the same expression as the edit, including after waiting for focus.
    result = lisp(f'(if (and (= {full_name} {quote(current)}) (= 1 (getvar "WRITESTAT"))) (progn {code}\n) "IC_WRONG_DOCUMENT")', timeout)
    if identity(active()) != identity(target):
        raise RuntimeError('switched')
    return result


SNAPSHOT = ('(strcat (itoa (getvar "DWGTITLED")) "|" '
            '(itoa (getvar "DBMOD")) "|" (itoa (getvar "WRITESTAT")) "|" ' + full_name + ')')


def document_snapshot():
    raw = lisp(SNAPSHOT)
    try:
        value = json.loads(raw)
        parts = value.split('|', 3) if isinstance(value, str) else []
        if (len(parts) != 4 or parts[0] not in ('0', '1') or not re.fullmatch(r'[0-9]+', parts[1])
                or parts[2] not in ('0', '1') or not parts[3]):
            raise ValueError()
        # Keep the whole DBMOD bitmask: two different dirty states are not a stable snapshot.
        return parts[3], parts[0] == '1', int(parts[1]), parts[2] == '1'
    except (TypeError, ValueError):
        raise AutomationError('wrong_document', 'document_identity') from None


@timed('documentMs')
def active_file():
    if not documents():
        return '{}'
    snapshot = document_snapshot()
    current, titled, modified, writable = snapshot
    if snapshot != document_snapshot():
        raise AutomationError('wrong_document', 'document_identity')
    request_state['windowState'] = 'drawing' if titled else 'untitled'
    return json.dumps({'path': current if titled else '', 'modified': bool(modified), 'readOnly': not writable}, ensure_ascii=False)


@timed('documentMs')
def confirm_document(source, blank, before, previous, resume, proof):
    # A title is only a hint. A delayed switch may leave the old drawing active.
    while True:
        check_dialog()
        titles = documents()
        if not titles:
            pause('document_wait')
            continue
        snapshot = document_snapshot()
        current, titled, modified, writable = snapshot
        if blank:
            if not resume and current == previous:
                pause('document_wait')
                continue
            if not resume and identity(Path(current).stem) in identity(before):
                raise AutomationError('wrong_document', 'document_identity')
            if titled or modified:
                raise AutomationError('wrong_document', 'document_identity')
            signature = hashlib.sha256(f'{process_id}:{current}'.encode()).hexdigest()
            if resume and (not proof.is_file() or proof.read_text() != signature):
                raise AutomationError('wrong_document', 'document_identity')
        elif identity(current) != identity(source):
            if not resume and (current == previous or not previous and identity(source.stem) not in identity(titles)):
                pause('document_wait')
                continue
            raise AutomationError('wrong_document', 'document_identity')
        if not writable:
            raise AutomationError('read_only', 'writable')
        if snapshot != document_snapshot():
            raise AutomationError('wrong_document', 'document_identity')
        if blank and not resume:
            proof.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            proof.write_text(signature)
        return current


def open_doc(target, data):
    global pending
    pending = None
    blank, resume = data.get('blank'), data.get('resume')
    source = Path(data.get('dxf') or target)
    proof = Path.cwd().parent / 'openings' / (str(uuid.UUID(data['operationId'])) + '.blank') if blank else None
    request_state['openDispatched'] = bool(resume)
    check_dialog()
    before = documents()
    previous = active() if before and not resume else None
    if not resume and (blank or not previous or identity(previous) != identity(source)):
        if previous and lisp('(getvar "DBMOD")') != '0':
            raise AutomationError('unsaved', 'document_identity')
        with timed('openDispatchMs'):
            if blank:
                # Mark only immediately before issuing Cmd-N; failure after that is ambiguous.
                keystroke('keystroke "n" using command down', opening=True)
            else:
                request_state['openDispatched'] = True
                try:
                    subprocess.run(['open', '-b', mac.BUNDLE, str(source)], check=True, timeout=remaining('open_request'))
                except subprocess.CalledProcessError:
                    raise AutomationError('open_rejected', 'open_request') from None
                except subprocess.TimeoutExpired:
                    raise AutomationError('busy', 'open_request') from None
    if not request_state['openDispatched']:
        previous = None
    current = confirm_document(source, blank, before, previous, resume, proof)
    pending = (target, current) if blank or data.get('dxf') else None
    refs = lisp('''(setq ic-b (tblnext "BLOCK" T) ic-missing nil)
      (while ic-b (if (and (/= 0 (logand 4 (cdr (assoc 70 ic-b)))) (= 0 (logand 32 (cdr (assoc 70 ic-b))))) (setq ic-missing T))
        (setq ic-b (tblnext "BLOCK"))) ic-missing''')
    if current != active():
        raise AutomationError('wrong_document', 'document_identity')
    request_state['windowState'] = 'untitled' if blank else 'drawing'
    return '检测到未解析的外部参照，请在 AutoCAD 中检查引用路径。' if refs == 'T' else ''


def pt(p):
    return f'(list {p[0]} {p[1]} 0.0)'


def props(spec):
    forms = []
    for key, group in [('layer', 8), ('color', 62)]:
        if key in spec:
            value = quote(spec[key]) if key == 'layer' else spec[key]
            forms.append(f'''(setq ic-d (entget ic-e) ic-old (assoc {group} ic-d) ic-new (cons {group} {value}))
            (if (not (entmod (if ic-old (subst ic-new ic-old ic-d) (append ic-d (list ic-new))))) (exit))''')
    return ' '.join(forms)


def draw(item):
    kind = item['kind']
    if kind == 'dimension':
        points = ' '.join('"_non" ' + pt(item[k]) for k in ('start', 'end', 'position'))
        code = f'(command-s "_.DIMALIGNED" {points})'
    else:
        entity = dict(item, type=kind)
        if kind == 'rectangle':
            (x, y), (u, v) = item['start'], item['end']
            entity.update(type='polyline', closed=True, points=[[x, y], [u, y], [u, v], [x, v]])
        elif kind == 'line':
            entity['points'] = [item['start'], item['end']]
        elif kind in ('circle', 'text'):
            entity['points'] = [item.get('position') or item['center']]
        code = mac._draw_lisp([entity])
    return f'(setq ic-last (entlast)) {code} (setq ic-e (entlast)) (if (eq ic-e ic-last) (exit)) {props(item)} (setq ic-created (cons (cdr (assoc 5 (entget ic-e))) ic-created))'


def edit(spec):
    kind = spec['kind']
    handles = ' '.join(map(quote, spec['handles']))
    if kind == 'delete':
        action = '(if (not (entdel ic-e)) (exit))'
    elif kind in ('move', 'copy'):
        action = f'(command-s "_.{kind}" ic-e "" "_non" (list 0 0 0) "_non" {pt(spec["offset"])})'
    elif kind in ('rotate', 'scale'):
        action = f'(command-s "_.{kind}" ic-e "" "_non" {pt(spec["center"])} {spec.get("degrees", spec.get("factor"))})'
    else:
        action = props(spec)
    return f'''(foreach ic-h (list {handles}) (setq ic-e (handent ic-h))
    (if (not (and ic-e (entget ic-e) (= "Model" (cdr (assoc 410 (entget ic-e)))))) (exit)) {action}) "OK"'''


def inspect(data):
    if data['kind'] == 'drawing':
        return '''(mapcar '(lambda (k) (cons k (getvar k))) '("DWGNAME" "INSUNITS" "CLAYER" "EXTMIN" "EXTMAX" "DBMOD"))'''
    if data['kind'] == 'layers':
        return '''(setq ic-l (tblnext "LAYER" T) ic-layers nil)
        (while ic-l (setq ic-layers (cons (list (assoc 2 ic-l) (assoc 62 ic-l)) ic-layers) ic-l (tblnext "LAYER"))) ic-layers'''
    handles = ' '.join(map(quote, data.get('handles', [])))
    layer = f'(= (cdr (assoc 8 ic-d)) {quote(data["layer"])})' if data.get('layer') else 'T'
    return f'''(setq ic-ss (ssget "_X" '((410 . "Model"))) ic-i 0 ic-rows nil ic-hs (list {handles}))
    (if ic-ss (repeat (sslength ic-ss) (setq ic-d (entget (ssname ic-ss ic-i)) ic-i (1+ ic-i))
    (if (and {layer} (or (null ic-hs) (member (cdr (assoc 5 ic-d)) ic-hs)))
    (setq ic-rows (cons (vl-remove-if-not '(lambda (g) (member (car g) '(0 1 2 5 8 10 11 13 14 40 42 50 62))) ic-d) ic-rows))))) ic-rows'''


def execute(op, target, data):
    global pending
    if op == 'launch':
        return launch(data.get('expectedPid'))
    if op == 'active':
        return active_file()
    if op == 'open':
        return open_doc(target, data)
    if op == 'convert':
        if not pending or target != pending[0] or target.exists():
            raise RuntimeError('switched')
        current = pending[1]
        pending = None
        blank_guard = '' if data.get('dxf') else ' (= 0 (getvar "DWGTITLED")) (= 0 (getvar "DBMOD"))'
        lisp(f'(if (and (= {full_name} {quote(current)}) (= 1 (getvar "WRITESTAT")){blank_guard}) (command-s "_.SAVEAS" "" {quote(str(target))}) "IC_WRONG_DOCUMENT")', 300)
        if identity(active()) != identity(target):
            raise RuntimeError('save')
        return
    if op == 'save':
        if checked(target, '(command-s "_.QSAVE") (getvar "DBMOD")', 300) != '0':
            raise RuntimeError('save')
        return
    if op == 'inspect':
        code = inspect(data)
    elif op == 'draw':
        code = '(setq ic-created nil) ' + ' '.join(map(draw, data['entities'])) + ' (reverse ic-created)'
    elif op == 'edit':
        code = edit(data)
    elif op == 'layer':
        name = quote(data['name'])
        code = f'(if (not (tblsearch "LAYER" {name})) (entmake (list (cons 0 "LAYER") (cons 100 "AcDbSymbolTableRecord") (cons 100 "AcDbLayerTableRecord") (cons 2 {name}) (cons 70 0) (cons 62 7))))'
        code += f' (setq ic-e (tblobjname "LAYER" {name}) ic-d (entget ic-e) ic-c (assoc 62 ic-d))'
        sign = ('1' if data['visible'] else '-1') if 'visible' in data else '(if (minusp (cdr ic-c)) -1 1)'
        code += f' (if (not (entmod (subst (cons 62 (* {sign} {data.get("color", "(abs (cdr ic-c))")})) ic-c ic-d))) (exit)) "OK"'
    elif op == 'zoom':
        window = data.get('window')
        args = f'"_W" "_non" {pt(window[0])} "_non" {pt(window[1])}' if window else '"_E"'
        code = f'(if (> (getvar "VIEWSIZE") 0) (command-s "_.ZOOM" {args}) (exit)) "OK"'
    elif op == 'native':
        code = data['code']
        if data['kind'] == 'command':
            args = ' '.join(map(quote, code.split('\n')))
            code = f'(command-s {args}) "命令已结束，请核实图纸变化"'
    else:
        raise RuntimeError('operation')
    return checked(target, code)
