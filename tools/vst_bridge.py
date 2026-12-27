"""Riffinery - VST bridge.

A small local helper that hosts VST3 plugins for the browser app (browsers cannot load VSTs).
Every loaded plugin runs in its own sandbox process, so a crashing plugin never takes the
bridge or the app down. The app talks to it over HTTP on 127.0.0.1:5178.

Run:  python tools/vst_bridge.py         (needs:  pip install pedalboard)

What it can do:
  * scan VST3 folders and list plugins
  * load a plugin, open its own editor window (the real plugin GUI)
  * render notes from instruments to audio (one-shots for the drum sequencer)
  * process audio through effect plugins
  * save / restore the plugin's full state (so presets live in the project)
"""
import base64
import io
import json
import multiprocessing as mp
import os
import struct
import sys
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = 5178
VERSION = 2  # 2: audio input (/audio/*)
HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, 'vst_bridge_config.json')
ALLOWED_ORIGINS = {'http://localhost:5177', 'http://127.0.0.1:5177'}
ALLOWED_HOSTS = {f'127.0.0.1:{PORT}', f'localhost:{PORT}'}
DEFAULT_FOLDERS = [
    r'C:\Program Files\Common Files\VST3',
    os.path.expandvars(r'%LOCALAPPDATA%\Programs\Common\VST3'),
]


# ---------------------------------------------------------------- plugin sandbox (child process)

def load_any(pedalboard, path):
    """Load a .vst3 bundle; fall back to the DLL inside the bundle (some plugins need that)."""
    errors = []
    candidates = [path]
    if os.path.isdir(path):
        inner = os.path.join(path, 'Contents', 'x86_64-win', os.path.basename(path))
        if os.path.exists(inner):
            candidates.append(inner)
    for c in candidates:
        try:
            return pedalboard.load_plugin(c), c
        except Exception as e:  # noqa: BLE001 - plugin loaders throw anything
            errors.append(str(e).strip().splitlines()[-1])
    raise RuntimeError('; '.join(errors))


def keep_windows_on_screen(is_open, title='', seconds=4.0):
    """Plugin editors sometimes open with their title bar above the screen. Move every new window of this
    process so its title bar sits inside the monitor's work area (once per window, so the user can move it later)."""
    if os.name != 'nt':
        return
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    pid, done, end = os.getpid(), set(), time.time() + seconds

    class MONITORINFO(ctypes.Structure):
        _fields_ = [('cbSize', wintypes.DWORD), ('rcMonitor', wintypes.RECT), ('rcWork', wintypes.RECT), ('dwFlags', wintypes.DWORD)]
    EnumProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def fix(hwnd, _):
        if hwnd in done or not user32.IsWindowVisible(hwnd):
            return True
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value != pid:
            return True
        r = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        w, h = r.right - r.left, r.bottom - r.top
        if w < 50 or h < 50:
            return True
        mi = MONITORINFO(); mi.cbSize = ctypes.sizeof(MONITORINFO)
        user32.GetMonitorInfoW(user32.MonitorFromWindow(hwnd, 2), ctypes.byref(mi))  # 2 = nearest monitor
        wa = mi.rcWork
        ww, wh = wa.right - wa.left, wa.bottom - wa.top
        off = r.left < wa.left or r.top < wa.top or r.right > wa.right or r.bottom > wa.bottom
        x = wa.left + max(0, (ww - w) // 2) if off else r.left   # centre it when it doesn't fit where it is
        y = wa.top + max(0, (wh - h) // 2) if off else r.top
        if title:
            user32.SetWindowTextW(hwnd, title)
        if (x, y) != (r.left, r.top):
            user32.SetWindowPos(hwnd, 0, x, y, 0, 0, 0x0001 | 0x0004)  # SWP_NOSIZE | SWP_NOZORDER
        user32.SetForegroundWindow(hwnd)
        done.add(hwnd)
        return True

    cb = EnumProc(fix)
    while time.time() < end and is_open():
        user32.EnumWindows(cb, 0)
        time.sleep(0.1)


def worker_main(path, conn):
    """Runs inside the sandbox process. Main thread = plugin GUI thread, a helper thread serves commands."""
    import queue
    import numpy as np
    import pedalboard

    try:
        plugin, used = load_any(pedalboard, path)
    except Exception as e:  # noqa: BLE001
        conn.send({'ok': False, 'error': str(e)})
        return
    conn.send({'ok': True, 'name': getattr(plugin, 'name', os.path.basename(path)), 'instrument': bool(plugin.is_instrument),
               'params': len(plugin.parameters), 'path': used})
    lock = threading.Lock()
    editor_q = queue.Queue()
    close_evt = threading.Event()
    state = {'editor': False, 'quit': False}

    def serve():
        while True:
            try:
                msg = conn.recv()
            except (EOFError, OSError):
                state['quit'] = True
                close_evt.set()
                editor_q.put(None)
                return
            cmd = msg.get('cmd')
            try:
                if cmd == 'render':
                    sr = int(msg.get('sr', 44100))
                    note, vel = int(msg.get('note', 60)), int(msg.get('velocity', 110))
                    length, tail = float(msg.get('length', 0.5)), float(msg.get('tail', 1.5))
                    pre = 0.25  # pedalboard may only reset() on the GUI thread, so flush with all-notes-off + pre-roll
                    with lock:
                        audio = plugin([([0xB0, 123, 0], 0.0), ([0xB0, 120, 0], 0.0), ([0x90, note, vel], pre), ([0x80, note, 0], pre + length)],
                                       duration=pre + length + tail, sample_rate=sr, num_channels=2, reset=False)
                    audio = audio[:, int(pre * sr):]
                    conn.send({'ok': True, 'audio': np.ascontiguousarray(audio, dtype=np.float32).tobytes(), 'channels': int(audio.shape[0]), 'sr': sr})
                elif cmd == 'render_seq':
                    # a whole note sequence (piano roll) through the instrument; times in seconds
                    sr = int(msg.get('sr', 44100))
                    pre = 0.25
                    ev = [([0xB0, 123, 0], 0.0), ([0xB0, 120, 0], 0.0)]
                    for e in msg.get('events', []):
                        t, ln = float(e['t']), max(0.005, float(e['len']))
                        n, v = int(e['note']) & 127, max(1, min(127, int(e.get('vel', 100))))
                        ev.append(([0x90, n, v], pre + t))
                        ev.append(([0x80, n, 0], pre + t + ln))
                    ev.sort(key=lambda x: x[1])
                    dur = float(msg.get('duration', 2.0)) + float(msg.get('tail', 2.0))
                    auto = [a for a in msg.get('auto', []) if a.get('name') in plugin.parameters and a.get('pts')]
                    with lock:
                        if not auto:
                            audio = plugin(ev, duration=pre + dur, sample_rate=sr, num_channels=2, reset=False)
                        else:
                            # knobs move: render in small blocks, setting each automated knob before every block
                            saved = {a['name']: plugin.parameters[a['name']].raw_value for a in auto}
                            curves = [(plugin.parameters[a['name']], np.array([p[0] + pre for p in a['pts']]), np.array([p[1] for p in a['pts']])) for a in auto]
                            block, total = 256, int((pre + dur) * sr)
                            out, i, k = [], 0, 0
                            while i < total:
                                n = min(block, total - i)
                                t0, t1 = i / sr, (i + n) / sr
                                for prm, ts, vs in curves:
                                    prm.raw_value = float(np.clip(np.interp(t0, ts, vs), 0.0, 1.0))
                                msgs = []
                                while k < len(ev) and ev[k][1] < t1:
                                    msgs.append((ev[k][0], max(0.0, ev[k][1] - t0)))
                                    k += 1
                                out.append(plugin(msgs, duration=n / sr, sample_rate=sr, num_channels=2, reset=False)[:, :n])
                                i += n
                            audio = np.concatenate(out, axis=1)
                            for name, v in saved.items():
                                plugin.parameters[name].raw_value = v
                    audio = audio[:, int(pre * sr):]
                    conn.send({'ok': True, 'audio': np.ascontiguousarray(audio, dtype=np.float32).tobytes(), 'channels': int(audio.shape[0]), 'sr': sr})
                elif cmd == 'process':
                    sr = int(msg.get('sr', 44100))
                    x = np.frombuffer(msg['audio'], dtype=np.float32).reshape(int(msg.get('channels', 1)), -1)
                    tail = int(float(msg.get('tail', 1.0)) * sr)
                    x = np.concatenate([x, np.zeros((x.shape[0], tail), dtype=np.float32)], axis=1)
                    if x.shape[0] == 1:
                        x = np.repeat(x, 2, axis=0)
                    pre = int(0.25 * sr)
                    x = np.concatenate([np.zeros((x.shape[0], pre), dtype=np.float32), x], axis=1)
                    with lock:
                        y = plugin(x, sample_rate=sr, reset=False)[:, pre:]
                    conn.send({'ok': True, 'audio': np.ascontiguousarray(y, dtype=np.float32).tobytes(), 'channels': int(y.shape[0]), 'sr': sr})
                elif cmd == 'params':
                    with lock:
                        out = []
                        for name, prm in list(plugin.parameters.items())[:1024]:
                            try:
                                out.append({'name': name, 'value': float(prm.raw_value), 'text': str(prm.string_value)})
                            except Exception:  # noqa: BLE001
                                pass
                    conn.send({'ok': True, 'params': out})
                elif cmd == 'set_param':
                    with lock:
                        prm = plugin.parameters[msg['name']]
                        prm.raw_value = float(min(1.0, max(0.0, float(msg['value']))))
                        text = str(prm.string_value)
                    conn.send({'ok': True, 'text': text})
                elif cmd == 'get_state':
                    with lock:
                        raw = plugin.raw_state
                    conn.send({'ok': True, 'state': base64.b64encode(raw).decode('ascii')})
                elif cmd == 'set_state':
                    with lock:
                        plugin.raw_state = base64.b64decode(msg['state'])
                    conn.send({'ok': True})
                elif cmd == 'editor':
                    if msg.get('open', True):
                        if not state['editor']:
                            close_evt.clear()
                            editor_q.put('open')
                        conn.send({'ok': True, 'editor': True})
                    else:
                        close_evt.set()
                        conn.send({'ok': True, 'editor': False})
                elif cmd == 'info':
                    conn.send({'ok': True, 'editor': state['editor']})
                elif cmd == 'quit':
                    conn.send({'ok': True})
                    state['quit'] = True
                    close_evt.set()
                    editor_q.put(None)
                    return
                else:
                    conn.send({'ok': False, 'error': 'unknown command ' + str(cmd)})
            except Exception as e:  # noqa: BLE001
                conn.send({'ok': False, 'error': f'{type(e).__name__}: {e}'})

    threading.Thread(target=serve, daemon=True).start()
    while not state['quit']:
        item = editor_q.get()
        if item is None:
            break
        state['editor'] = True
        threading.Thread(target=keep_windows_on_screen, args=(lambda: state['editor'], getattr(plugin, 'name', '') + ' — Riffinery'), daemon=True).start()
        try:
            plugin.show_editor(close_evt)  # blocks until the window is closed
        except Exception:  # noqa: BLE001
            traceback.print_exc()
        state['editor'] = False


class Slot:
    def __init__(self, path):
        self.id = uuid.uuid4().hex[:8]
        self.path = path
        self.lock = threading.Lock()
        parent, child = mp.Pipe()
        self.conn = parent
        self.proc = mp.Process(target=worker_main, args=(path, child), daemon=True)
        self.proc.start()
        child.close()  # so a crashing plugin shows up as EOF right away
        try:
            t0 = time.time()
            while not parent.poll(0.2):
                if not self.proc.is_alive():
                    raise EOFError
                if time.time() - t0 > 90:
                    self.kill()
                    raise RuntimeError('plugin took too long to load')
            self.info = parent.recv()
        except (EOFError, OSError):
            raise RuntimeError('plugin crashed while loading (it may not be compatible)') from None
        if not self.info.get('ok'):
            self.kill()
            raise RuntimeError(self.info.get('error', 'could not load'))

    def call(self, msg, timeout=120):
        with self.lock:
            if not self.proc.is_alive():
                raise RuntimeError('plugin process has crashed')
            try:
                self.conn.send(msg)
                if not self.conn.poll(timeout):
                    raise RuntimeError('plugin did not answer')
                r = self.conn.recv()
            except (EOFError, OSError):
                raise RuntimeError('plugin crashed') from None
        if not r.get('ok'):
            raise RuntimeError(r.get('error', 'plugin error'))
        return r

    def kill(self):
        try:
            if self.proc.is_alive():
                try:
                    self.conn.send({'cmd': 'quit'})
                except OSError:
                    pass
                self.proc.join(2)
            if self.proc.is_alive():
                self.proc.kill()
        except Exception:  # noqa: BLE001
            pass


SLOTS = {}


class MidiHub:
    """Reads every MIDI input device with the Windows multimedia API and fans the messages out to
    the app over Server-Sent Events. Used when the browser has no Web MIDI permission."""
    def __init__(self):
        import queue
        self.queue_cls = queue.Queue
        self.clients, self.handles, self.names, self.lock = set(), [], [], threading.Lock()
        self.ok = os.name == 'nt'
        if not self.ok:
            return
        import ctypes
        from ctypes import wintypes
        self.ct, self.wt = ctypes, wintypes
        self.winmm = ctypes.WinDLL('winmm')
        # declare 64-bit-safe argument types (callback addresses don't fit a C int)
        self.winmm.midiInOpen.argtypes = [ctypes.POINTER(wintypes.HANDLE), wintypes.UINT, ctypes.c_size_t, ctypes.c_size_t, wintypes.DWORD]
        for fn in ('midiInStart', 'midiInStop', 'midiInClose'):
            getattr(self.winmm, fn).argtypes = [wintypes.HANDLE]
        self.Proc = ctypes.WINFUNCTYPE(None, wintypes.HANDLE, wintypes.UINT, ctypes.c_size_t, ctypes.c_size_t, ctypes.c_size_t)
        self.cb = self.Proc(self.on_msg)  # keep a reference: winmm calls it from its own thread
        threading.Thread(target=self.watch, daemon=True).start()

    def device_names(self):
        ct, wt = self.ct, self.wt
        class CAPS(ct.Structure):
            _fields_ = [('wMid', wt.WORD), ('wPid', wt.WORD), ('vDriverVersion', wt.UINT), ('szPname', wt.WCHAR * 32), ('dwSupport', wt.DWORD)]
        out = []
        for i in range(self.winmm.midiInGetNumDevs()):
            c = CAPS()
            out.append(c.szPname if self.winmm.midiInGetDevCapsW(i, ct.byref(c), ct.sizeof(c)) == 0 else f'MIDI input {i + 1}')
        return out

    def reopen(self):
        ct = self.ct
        with self.lock:
            for h in self.handles:
                self.winmm.midiInStop(h); self.winmm.midiInClose(h)
            self.handles = []
            self.names = self.device_names()
            for i, name in enumerate(self.names):
                h = self.wt.HANDLE()
                err = self.winmm.midiInOpen(ct.byref(h), i, ct.cast(self.cb, ct.c_void_p).value, i, 0x30000)  # CALLBACK_FUNCTION
                if err == 0:
                    self.winmm.midiInStart(h); self.handles.append(h)
                else:
                    self.names[i] += ' (in use by another program)'
        self.send({'devices': self.names})

    def watch(self):
        count = -1
        while True:
            n = self.winmm.midiInGetNumDevs()
            if n != count:
                count = n
                self.reopen()
            time.sleep(2)

    def on_msg(self, h, msg, inst, p1, p2):
        if msg == 0x3C3:  # MIM_DATA
            self.send({'m': [p1 & 0xFF, (p1 >> 8) & 0xFF, (p1 >> 16) & 0xFF], 'd': int(inst)})

    def send(self, obj):
        line = ('data: ' + json.dumps(obj) + '\n\n').encode()
        for q in list(self.clients):
            q.put(line)


MIDI = None


# ---------------------------------------------------------------- scanning

def load_config():
    try:
        with open(CONFIG, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {'folders': []}


def save_config(cfg):
    with open(CONFIG, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, indent=1)


def folders():
    out = []
    for f in DEFAULT_FOLDERS + load_config().get('folders', []):
        if f and f not in out:
            out.append(f)
    return out


def scan():
    found = []
    for root in folders():
        if not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            keep = []
            for d in dirnames:
                if d.lower().endswith('.vst3'):
                    found.append(os.path.join(dirpath, d))
                else:
                    keep.append(d)
            dirnames[:] = keep  # never walk inside a bundle
            for fn in filenames:
                if fn.lower().endswith('.vst3'):
                    found.append(os.path.join(dirpath, fn))
    found.sort(key=lambda p: os.path.basename(p).lower())
    return [{'name': os.path.splitext(os.path.basename(p))[0], 'path': p, 'folder': os.path.dirname(p)} for p in found]


# ---------------------------------------------------------------- audio helpers

def to_wav(raw, channels, sr, trim=True):
    import numpy as np
    a = np.frombuffer(raw, dtype=np.float32).reshape(channels, -1).copy()
    if trim:
        level = np.abs(a).max(axis=0)
        loud = np.nonzero(level > 10 ** (-70 / 20))[0]
        end = int(loud[-1]) + int(0.02 * sr) if len(loud) else int(0.05 * sr)
        a = a[:, :min(a.shape[1], end)]
        fade = min(a.shape[1], int(0.005 * sr))
        if fade:
            a[:, -fade:] *= np.linspace(1, 0, fade, dtype=np.float32)
    pcm = (np.clip(a.T, -1, 1) * 32767).astype('<i2').tobytes()
    buf = io.BytesIO()
    buf.write(b'RIFF' + struct.pack('<I', 36 + len(pcm)) + b'WAVEfmt ')
    buf.write(struct.pack('<IHHIIHH', 16, 1, channels, sr, sr * channels * 2, channels * 2, 16))
    buf.write(b'data' + struct.pack('<I', len(pcm)) + pcm)
    return buf.getvalue()


# ---------------------------------------------------------------- audio input

class AudioHub:
    """The audio input for pages whose browser blocks the microphone (Claude's built-in browser does):
    pedalboard's AudioStream reads the device in a thread into a 30 s ring buffer, and the page pulls the
    new frames by position (/audio/pull?from=N). It closes the device when nobody pulls for 15 s."""
    RING_SECONDS = 30
    IDLE_CLOSE = 15

    def __init__(self):
        self.lock = threading.Lock()
        self.thread = None
        self.stop_flag = threading.Event()
        self.ready = threading.Event()
        self.ring = None
        self.pos = 0
        self.rate = 0
        self.channels = 0
        self.latency = 0.0
        self.device = ''
        self.dropped = 0
        self.error = ''
        self.last_pull = 0.0

    @staticmethod
    def stream_cls():
        from pedalboard.io import AudioStream
        return AudioStream

    def names(self):
        a = self.stream_cls()
        return list(getattr(a, 'input_device_names', []) or []), getattr(a, 'default_input_device_name', None)

    def running(self):
        return self.thread is not None and self.thread.is_alive() and self.ring is not None

    def devices(self):
        names, default = self.names()
        return {'devices': names, 'default': default, 'open': self.device if self.running() else ''}

    def info(self):
        return {'device': self.device, 'channels': self.channels, 'rate': self.rate, 'now': self.pos, 'latency': self.latency}

    def open(self, device, channels):
        names, default = self.names()
        device = device or default or (names[0] if names else '')
        if not device:
            raise RuntimeError('no audio input device found')
        if device not in names:
            raise RuntimeError('input not found: ' + device)
        with self.lock:
            if self.running() and self.device == device:
                self.last_pull = time.time()
                return self.info()
        self.close()
        self.error = ''
        self.ready.clear()
        self.stop_flag.clear()
        self.device = device
        self.last_pull = time.time()
        self.thread = threading.Thread(target=self.run, args=(device, max(1, min(2, int(channels)))), daemon=True)
        self.thread.start()
        if not self.ready.wait(10):
            self.close()
            raise RuntimeError('the input did not start (timeout)')
        if self.error or self.ring is None:
            err = self.error or 'the input did not start'
            self.close()
            raise RuntimeError(err)
        return self.info()

    def run(self, device, channels):
        import numpy as np
        a_cls = self.stream_cls()
        stream, ch = None, channels
        for ch in ((channels, 1) if channels > 1 else (1,)):
            try:
                stream = a_cls(input_device_name=device, num_input_channels=ch)
                break
            except Exception as e:  # noqa: BLE001 - try mono next
                self.error = str(e)
        if stream is None:
            self.ready.set()
            return
        try:
            with stream as s:
                try:
                    s.ignore_dropped_input = True
                except Exception:  # noqa: BLE001
                    pass
                rate = int(s.sample_rate)
                ch = int(getattr(s, 'num_input_channels', ch) or ch)
                n_ring = rate * self.RING_SECONDS
                with self.lock:
                    self.rate, self.channels, self.pos, self.dropped = rate, ch, 0, 0
                    self.latency = 2 * int(getattr(s, 'buffer_size', 512) or 512) / rate
                    self.ring = np.zeros((ch, n_ring), np.float32)
                self.error = ''
                self.ready.set()
                seen_drop = 0

                def put(block):
                    n = block.shape[1]
                    i = self.pos % n_ring
                    k = min(n, n_ring - i)
                    self.ring[:, i:i + k] = block[:, :k]
                    if k < n:
                        self.ring[:, :n - k] = block[:, k:]
                    self.pos += n

                while not self.stop_flag.is_set():
                    a = np.asarray(s.read(512), dtype=np.float32)
                    if a.ndim == 1:
                        a = a[None, :]
                    if a.shape[1] == 0:
                        continue
                    if a.shape[0] < ch:
                        a = np.repeat(a[:1], ch, axis=0)
                    with self.lock:
                        # frames the device dropped become silence, so the timeline stays true
                        try:
                            d = int(s.dropped_input_frame_count)
                        except Exception:  # noqa: BLE001
                            d = seen_drop
                        if d > seen_drop:
                            gap = min(d - seen_drop, rate)
                            put(np.zeros((ch, gap), np.float32))
                            self.dropped += gap
                            seen_drop = d
                        put(a[:ch])
                    if time.time() - self.last_pull > self.IDLE_CLOSE:
                        break
        except Exception as e:  # noqa: BLE001
            self.error = str(e)
            self.ready.set()
        finally:
            with self.lock:
                self.ring = None

    def pull(self, start):
        import numpy as np
        self.last_pull = time.time()
        with self.lock:
            if self.ring is None or not (self.thread and self.thread.is_alive()):
                raise RuntimeError(self.error or 'the input is not open')
            n_ring = self.ring.shape[1]
            end = self.pos
            if start < 0 or start > end:
                start = end
            start = max(start, end - n_ring + 1)
            n = min(end - start, self.rate * 10)
            if n > 0:
                i = start % n_ring
                block = self.ring[:, i:i + n] if i + n <= n_ring else np.concatenate([self.ring[:, i:], self.ring[:, :n - (n_ring - i)]], axis=1)
                payload = np.ascontiguousarray(block.T).astype('<f4').tobytes()
            else:
                payload = b''
            return start, end, self.rate, self.channels, self.dropped, payload

    def close(self):
        self.stop_flag.set()
        t = self.thread
        if t is not None and t.is_alive() and t is not threading.current_thread():
            t.join(3)
        self.thread = None
        with self.lock:
            self.ring = None
            self.device = ''


AUDIO = AudioHub()


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = 'RiffineryVSTBridge/1'
    protocol_version = 'HTTP/1.1'  # keep-alive; HTTP/1.0 close-after-send got big responses reset on Windows

    QUIET = ('/audio/pull', '/status ', '/slots ')  # polled many times a second / every few seconds

    def log_message(self, fmt, *args):  # quieter console
        if args and isinstance(args[0], str) and any(q in args[0] for q in self.QUIET) and ' 200 ' in (fmt % args):
            return
        sys.stderr.write('[bridge] ' + (fmt % args) + '\n')

    def origin_ok(self):
        if self.headers.get('Host') not in ALLOWED_HOSTS:  # blocks DNS-rebinding tricks
            return False
        o = self.headers.get('Origin')
        return o is None or o in ALLOWED_ORIGINS

    def cors(self):
        o = self.headers.get('Origin')
        if o in ALLOWED_ORIGINS:
            self.send_header('Access-Control-Allow-Origin', o)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Private-Network', 'true')

    def reply(self, code, body, ctype='application/json'):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def midi_stream(self):
        if not (MIDI and MIDI.ok):
            return self.reply(503, {'error': 'MIDI input needs Windows'})
        self.send_response(200)
        self.cors()
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.close_connection = True
        q = MIDI.queue_cls()
        MIDI.clients.add(q)
        try:
            self.wfile.write(('data: ' + json.dumps({'devices': MIDI.names}) + '\n\n').encode()); self.wfile.flush()
            while True:
                try:
                    line = q.get(timeout=15)
                except Exception:  # noqa: BLE001 - queue.Empty: keep-alive ping
                    line = b': ping\n\n'
                self.wfile.write(line); self.wfile.flush()
        except (OSError, ValueError):
            pass
        finally:
            MIDI.clients.discard(q)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return self.rfile.read(n) if n else b''

    def do_GET(self):
        self.route('GET')

    def do_POST(self):
        self.route('POST')

    def route(self, method):
        if not self.origin_ok():
            return self.reply(403, {'error': 'origin not allowed'})
        slot = None
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            if u.path == '/midi/devices':
                return self.reply(200, {'ok': bool(MIDI and MIDI.ok), 'devices': MIDI.names if MIDI else []})
            if u.path == '/midi/events':
                return self.midi_stream()
            if u.path == '/status':
                return self.reply(200, {'ok': True, 'version': VERSION, 'slots': len(SLOTS)})
            if u.path == '/plugins':
                return self.reply(200, {'plugins': scan(), 'folders': folders()})
            if u.path == '/audio/devices':
                return self.reply(200, AUDIO.devices())
            if method == 'POST' and u.path == '/audio/open':
                data = json.loads(self.body() or b'{}')
                return self.reply(200, AUDIO.open(data.get('device') or '', data.get('channels', 2)))
            if u.path == '/audio/close':
                if method == 'POST':
                    self.body()
                AUDIO.close()
                return self.reply(200, {'ok': True})
            if u.path == '/audio/pull':
                start, now, rate, chans, dropped, payload = AUDIO.pull(int(q.get('from', '-1')))
                self.send_response(200)
                self.cors()
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Length', str(len(payload)))
                self.send_header('Cache-Control', 'no-store')
                for k, v in (('X-Start', start), ('X-Now', now), ('X-Rate', rate), ('X-Channels', chans), ('X-Dropped', dropped)):
                    self.send_header(k, str(v))
                self.send_header('Access-Control-Expose-Headers', 'X-Start, X-Now, X-Rate, X-Channels, X-Dropped')
                self.end_headers()
                self.wfile.write(payload)
                return
            if u.path == '/slots':
                return self.reply(200, {'slots': [dict(id=s.id, path=s.path, name=s.info['name'], instrument=s.info['instrument'], alive=s.proc.is_alive()) for s in SLOTS.values()]})
            if method == 'POST' and u.path == '/folders':
                data = json.loads(self.body() or b'{}')
                cfg = load_config()
                fl = cfg.setdefault('folders', [])
                if data.get('add') and data['add'] not in fl:
                    fl.append(data['add'])
                if data.get('remove') in fl:
                    fl.remove(data['remove'])
                save_config(cfg)
                return self.reply(200, {'folders': folders()})
            if method == 'POST' and u.path == '/load':
                data = json.loads(self.body() or b'{}')
                path = data['path']
                if not path.lower().endswith('.vst3') or not os.path.exists(path):
                    return self.reply(400, {'error': 'not a VST3 plugin path'})
                slot = Slot(path)
                SLOTS[slot.id] = slot
                return self.reply(200, {'slot': slot.id, 'name': slot.info['name'], 'instrument': slot.info['instrument'], 'params': slot.info['params']})
            slot = SLOTS.get(q.get('slot') or '')
            if method == 'POST' and u.path == '/process':
                if not slot:
                    return self.reply(404, {'error': 'no such slot'})
                r = slot.call({'cmd': 'process', 'audio': self.body(), 'channels': int(q.get('channels', 1)), 'sr': int(q.get('sr', 44100)), 'tail': float(q.get('tail', 1.0))})
                return self.reply(200, to_wav(r['audio'], r['channels'], r['sr']), 'audio/wav')
            data = json.loads(self.body() or b'{}') if method == 'POST' else {}
            slot = slot or SLOTS.get(data.get('slot') or '')
            if not slot:
                return self.reply(404, {'error': 'no such slot (load the plugin first)'})
            if u.path == '/unload':
                slot.kill()
                SLOTS.pop(slot.id, None)
                return self.reply(200, {'ok': True})
            if u.path == '/editor':
                return self.reply(200, slot.call({'cmd': 'editor', 'open': bool(data.get('open', True))}))
            if u.path == '/render':
                r = slot.call({'cmd': 'render', **{k: data[k] for k in ('note', 'velocity', 'length', 'tail', 'sr') if k in data}})
                return self.reply(200, to_wav(r['audio'], r['channels'], r['sr']), 'audio/wav')
            if u.path == '/render_seq':
                r = slot.call({'cmd': 'render_seq', **{k: data[k] for k in ('events', 'duration', 'tail', 'sr', 'auto') if k in data}}, timeout=300)
                return self.reply(200, to_wav(r['audio'], r['channels'], r['sr'], trim=False), 'audio/wav')
            if u.path == '/state':
                if method == 'POST' and data.get('state'):
                    return self.reply(200, slot.call({'cmd': 'set_state', 'state': data['state']}))
                return self.reply(200, slot.call({'cmd': 'get_state'}))
            if u.path == '/params':
                return self.reply(200, slot.call({'cmd': 'params'}))
            if u.path == '/param':
                return self.reply(200, slot.call({'cmd': 'set_param', 'name': data.get('name'), 'value': data.get('value', 0)}))
            if u.path == '/info':
                return self.reply(200, slot.call({'cmd': 'info'}))
            return self.reply(404, {'error': 'unknown endpoint'})
        except Exception as e:  # noqa: BLE001
            if slot is not None and not slot.proc.is_alive():
                SLOTS.pop(slot.id, None)
            return self.reply(500, {'error': str(e)})


def main():
    try:
        import pedalboard  # noqa: F401
    except ImportError:
        print('pedalboard is missing. Install it with:  pip install pedalboard')
        sys.exit(1)
    global MIDI
    try:
        MIDI = MidiHub()
    except Exception as e:  # noqa: BLE001
        print('MIDI input unavailable:', e)
    srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    srv.daemon_threads = True
    print(f'Riffinery VST bridge on http://127.0.0.1:{PORT}  (Ctrl+C to stop)')
    print('VST3 folders:', *folders(), sep='\n  ')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        AUDIO.close()
        for s in list(SLOTS.values()):
            s.kill()


if __name__ == '__main__':
    mp.freeze_support()
    main()
