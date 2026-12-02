# BZ Code's Python debugger helper. It runs your script under Python's own bdb debugger and talks to
# BZ Code over a local connection (127.0.0.1 only). Usage: python dbg_py.py PORT ROOT SCRIPT
import bdb
import builtins
import json
import os
import queue
import socket
import sys
import threading
import traceback
import types

port, root, script = int(sys.argv[1]), sys.argv[2], sys.argv[3]
root = os.path.normcase(os.path.abspath(root))
script = os.path.abspath(script)
this_file = os.path.normcase(os.path.abspath(__file__))

sock = socket.create_connection(('127.0.0.1', port))
send_lock = threading.Lock()
commands = queue.Queue()


def send(obj):
    data = (json.dumps(obj) + '\n').encode('utf-8')
    with send_lock:
        try:
            sock.sendall(data)
        except OSError:
            os._exit(1)


class Dbg(bdb.Bdb):
    def __init__(self):
        super().__init__()
        self.wanted = {}  # file -> set(lines)
        self.started = False

    def set_continue(self):
        # Like bdb's, but tracing is never switched off, so breakpoints added while running still work.
        self._set_stopinfo(self.botframe, None, -1)

    def is_user(self, filename):
        f = os.path.normcase(os.path.abspath(filename))
        return f != this_file and (f.startswith(root + os.sep) or f == os.path.normcase(script))

    def stop_here(self, frame):
        if not self.is_user(frame.f_code.co_filename):
            return False
        return super().stop_here(frame)

    def set_file_breaks(self, filename, lines):
        filename = os.path.abspath(filename)
        self.clear_all_file_breaks(filename)
        self.wanted[filename] = set(lines)
        for n in lines:
            self.set_break(filename, int(n))

    # Called when we stop on a line (a breakpoint was hit, or a step finished).
    def user_line(self, frame):
        if not self.started:  # bdb stops on the very first line; we only want your breakpoints
            self.started = True
            self.set_continue()
            return
        reason = 'breakpoint' if self.break_here(frame) else 'step'
        self.report(frame, reason)

    def user_return(self, frame, value):
        pass

    def user_exception(self, frame, exc_info):
        pass

    def report(self, frame, reason):
        frames, variables = [], {}
        f, i = frame, 0
        while f is not None and i < 30:
            if self.is_user(f.f_code.co_filename):
                fid = len(frames)
                frames.append({'id': fid, 'name': f.f_code.co_name, 'file': os.path.abspath(f.f_code.co_filename), 'line': f.f_lineno})
                variables[fid] = describe(f.f_locals)
            f = f.f_back
            i += 1
        send({'event': 'stopped', 'reason': reason, 'frames': frames, 'variables': variables})
        cmd = commands.get()
        if cmd == 'continue':
            self.set_continue()
        elif cmd == 'next':
            self.set_next(frame)
        elif cmd == 'stepIn':
            self.set_step()
        elif cmd == 'stepOut':
            self.set_return(frame)
        else:  # stop
            self.set_quit()
            os._exit(0)
        send({'event': 'running'})


SKIP_TYPES = (types.ModuleType, types.FunctionType, types.BuiltinFunctionType, type)


def short(v):
    try:
        s = repr(v)
    except Exception:
        s = '<unprintable>'
    s = s.replace('\r', '').replace('\n', ' ')
    return s if len(s) <= 160 else s[:157] + '...'


def describe(d):
    out = []
    for k, v in list(d.items()):
        if k.startswith('__') or isinstance(v, SKIP_TYPES):
            continue
        out.append({'name': str(k), 'value': short(v), 'type': type(v).__name__})
        if len(out) >= 80:
            break
    return out


dbg = Dbg()


def reader():
    buf = b''
    while True:
        try:
            chunk = sock.recv(65536)
        except OSError:
            chunk = b''
        if not chunk:
            os._exit(1)  # BZ Code went away
        buf += chunk
        while b'\n' in buf:
            line, buf = buf.split(b'\n', 1)
            if not line.strip():
                continue
            try:
                m = json.loads(line.decode('utf-8'))
            except ValueError:
                continue
            c = m.get('cmd')
            if c == 'breakpoints':
                dbg.set_file_breaks(m['file'], [int(x) for x in m['lines']])
            else:
                commands.put(c)


threading.Thread(target=reader, daemon=True).start()
send({'event': 'ready'})
commands.get()  # wait for "go" (breakpoints arrive first)

code = 0
try:
    sys.argv = [script]
    sys.path.insert(0, os.path.dirname(script))
    with open(script, 'rb') as fh:
        compiled = compile(fh.read(), script, 'exec')
    g = {'__name__': '__main__', '__file__': script, '__builtins__': builtins}
    dbg.run(compiled, g, g)
except SystemExit as e:
    code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
except BaseException:
    traceback.print_exc()
    code = 1
finally:
    send({'event': 'terminated', 'code': code})
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
sys.stdout.flush()
sys.stderr.flush()
os._exit(code)
