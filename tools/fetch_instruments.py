# Downloads and prepares the instrument libraries for Riffinery.
# usage: python tools/fetch_instruments.py <download_dir> <samples_dir>
import json, os, re, subprocess, sys, urllib.request, urllib.parse, concurrent.futures as cf
import numpy as np

DL, OUT = sys.argv[1], sys.argv[2]
SCR = os.path.dirname(os.path.abspath(__file__))  # vsco_tree.json lives next to this script
NOTE = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}

def midi(name, octave_shift=0):
    m = re.match(r'([A-G])(#|s|b)?(-?\d)$', name)
    k = NOTE[m.group(1)] + {'#': 1, 's': 1, 'b': -1, None: 0}[m.group(2)]
    return 12 * (int(m.group(3)) + 1 + octave_shift) + k

def get(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return dest
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    req = urllib.request.Request(url, headers={'User-Agent': 'riffinery-fetch'})
    with urllib.request.urlopen(req, timeout=60) as r, open(dest + '.part', 'wb') as f:
        f.write(r.read())
    os.replace(dest + '.part', dest)
    return dest

def decode(path, sr=22050):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(sr), '-f', 'f32le', '-'], capture_output=True)
    return np.frombuffer(p.stdout, dtype=np.float32)

def pitch(x, sr=22050):
    """fundamental via YIN-ish difference function on a sustained chunk"""
    if len(x) < sr // 4: return None
    a = np.abs(x); start = int(np.argmax(a > a.max() * 0.3)) + int(0.08 * sr)
    seg = x[start:start + int(0.25 * sr)]
    if len(seg) < 2048: return None
    W = len(seg) // 2; maxlag = min(W, sr // 25)
    d = np.array([np.sum((seg[:W] - seg[t:t + W]) ** 2) for t in range(1, maxlag)])
    cm = d * np.arange(1, maxlag) / np.maximum(np.cumsum(d), 1e-12)
    cand = np.where(cm < 0.15)[0]
    if not len(cand): return None
    t = cand[0]
    while t + 1 < len(cm) and cm[t + 1] < cm[t]: t += 1
    return sr / (t + 1)

def fix_octave(path, m):
    """samples named in a different octave convention: trust the name's pitch class, take the octave from the audio"""
    f = pitch(decode(path))
    if not f: return m
    det = 69 + 12 * np.log2(f / 440)
    best = min((m + 12 * o for o in (-2, -1, 0, 1, 2)), key=lambda c: abs(c - det))
    return best if abs(best - det) < 1.2 else m

def encode(src, dst, maxlen, gain_db=0):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    fade = 0.4
    af = f'silenceremove=start_periods=1:start_threshold=-60dB,atrim=0:{maxlen},afade=t=out:st={maxlen - fade}:d={fade}'
    if gain_db: af += f',volume={gain_db}dB'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-af', af, '-ac', '2', '-ar', '44100', '-c:a', 'libvorbis', '-q:a', '4', dst], check=True)

def spread(cands, step):
    """keep notes at least `step` semitones apart (cands: sorted list of (midi, item))"""
    out, last = [], -99
    for m, it in sorted(cands, key=lambda c: c[0]):
        if m - last >= step: out.append((m, it)); last = m
    return out

CATALOG = []
def add(id, name, cat, pack, lic, zones, rel=0.25, gain=1.0):
    CATALOG.append({'id': id, 'n': name, 'cat': cat, 'p': pack, 'lic': lic, 'rel': rel, 'g': gain, 'z': zones})

jobs = []  # (fn, args)

# ---------- Salamander Grand Piano (CC-BY 3.0, Alexander Holm) ----------
def salamander():
    zones = []
    for o in range(0, 9):
        for n in ['C', 'Ds', 'Fs', 'A']:
            name = f'{n}{o}'
            m = midi(name)
            if m < 21 or m > 108: continue
            src = get(f'https://tonejs.github.io/audio/salamander/{name}.mp3', os.path.join(DL, 'salamander', name + '.mp3'))
            dst = f'inst/piano/{m}.ogg'
            encode(src, os.path.join(OUT, dst), 7.0)
            zones.append([m, dst])
    add('piano', 'Grand Piano', 'keys', 'Salamander', 'CC-BY-3.0', zones, rel=0.35)

# ---------- VSCO 2 CE (CC0) ----------
tree = json.load(open(os.path.join(SCR, 'vsco_tree.json')))['tree']
VSCO = [
    # id, name, cat, folder, preferred velocity token, step, maxlen, release
    ('strings', 'Violin Section', 'strings', 'Strings/Violin Section/susVib', 'v2', 2, 5, 0.35),
    ('violapizz', 'Violin Pizzicato', 'strings', 'Strings/Violin Section/Pizz', 'v2_rr1', 2, 2, 0.15),
    ('viola', 'Viola Section', 'strings', 'Strings/Viola Section/susvib', 'v2', 2, 5, 0.35),
    ('cello', 'Cello Section', 'strings', 'Strings/Cello Section/susvib', 'v3', 2, 5, 0.35),
    ('cellospic', 'Cello Staccato', 'strings', 'Strings/Cello Section/spic', 'v2_RR1', 2, 1.5, 0.12),
    ('celloTrem', 'Cello Tremolo', 'strings', 'Strings/Cello Section/trem', 'v2', 2, 5, 0.3),
    ('bass', 'Contrabass', 'strings', 'Strings/Solo Contrabass/SusVib', 'v2', 2, 5, 0.3),
    ('harp', 'Harp', 'strings', 'Strings/Harp', '_mf', 2, 5, 0.5),
    ('horn', 'French Horn', 'brass', 'Brass/F Horn/sus', 'v2', 2, 5, 0.3),
    ('trumpet', 'Trumpet', 'brass', 'Brass/Trumpet/sus/', 'v3', 2, 5, 0.25),
    ('trumpetstac', 'Trumpet Staccato', 'brass', 'Brass/Trumpet/stac', 'v3', 2, 1.5, 0.12),
    ('trombone', 'Trombone', 'brass', 'Brass/Tenor Trombone/sus', 'v2', 2, 5, 0.3),
    ('tuba', 'Tuba', 'brass', 'Brass/Tuba/sus', 'v2', 2, 5, 0.3),
    ('flute', 'Flute', 'woodwinds', 'Woodwinds/Flute/susvib', 'v1_1', 2, 5, 0.25),
    ('clarinet', 'Clarinet', 'woodwinds', 'Woodwinds/Clarinet/susLong', 'v2', 2, 5, 0.25),
    ('oboe', 'Oboe', 'woodwinds', 'Woodwinds/Oboe/Sus', '', 2, 5, 0.25),
    ('bassoon', 'Bassoon', 'woodwinds', 'Woodwinds/Bassoon/sus', '', 2, 5, 0.25),
    ('glock', 'Glockenspiel', 'mallets', 'Percussion/Glock', '', 1, 4, 0.6),
    ('marimba', 'Marimba', 'mallets', 'Percussion/Marimba', '', 1, 3, 0.4),
    ('xylo', 'Xylophone', 'mallets', 'Percussion/Xylo', '', 1, 2, 0.3),
]
def vsco(spec):
    id, name, cat, folder, pref, step, maxlen, rel = spec
    files = [x['path'] for x in tree if x['type'] == 'blob' and x['path'].startswith(folder) and x['path'].lower().endswith('.wav')
             and '/' not in x['path'][len(folder):].strip('/')]
    by = {}
    for p in files:
        base = os.path.basename(p)
        m = re.search(r'_([A-G]#?-?\d)(?=[_.])', base)
        if not m: continue
        key = midi(m.group(1))
        score = (pref in base) * 2 + ('rr1' in base.lower() or base.endswith('_1.wav')) * 1
        if key not in by or score > by[key][0]: by[key] = (score, p)
    picked = []
    for m, (_, p) in spread([(k, v) for k, v in by.items()], step):
        url = 'https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/' + urllib.parse.quote(p)
        picked.append((m, get(url, os.path.join(DL, 'vsco', id, os.path.basename(p)))))
    # VSCO names notes in different octave conventions per instrument: one shift for the whole
    # instrument, by majority vote of the detected pitches (single detections can be an octave off)
    votes = [fix_octave(src, m) - m for m, src in picked]
    shift = max(set(votes), key=votes.count) if votes else 0
    print(id, 'octave shift', shift, 'votes', votes, flush=True)
    zones = []
    for m, src in picked:
        real = m + shift
        dst = f'inst/{id}/{real}.ogg'
        encode(src, os.path.join(OUT, dst), maxlen)
        zones.append([real, dst])
    zones.sort()
    # drop duplicates produced by octave fixing
    seen, z2 = set(), []
    for z in zones:
        if z[0] not in seen: seen.add(z[0]); z2.append(z)
    add(id, name, cat, 'VSCO 2', 'CC0', z2, rel=rel)

# ---------- FluidR3 GM (CC-BY 3.0, Frank Wen) ----------
FLUID = [
    ('synth_bass_1', 'Synth Bass 1', 'synth'), ('synth_bass_2', 'Synth Bass 2', 'synth'),
    ('lead_1_square', 'Square Lead', 'synth'), ('lead_2_sawtooth', 'Saw Lead', 'synth'),
    ('lead_8_bass__lead', 'Bass + Lead', 'synth'), ('lead_6_voice', 'Voice Lead', 'synth'),
    ('lead_5_charang', 'Charang Lead', 'synth'), ('synth_brass_1', 'Synth Brass', 'synth'),
    ('synth_strings_1', 'Synth Strings', 'synth'), ('synth_choir', 'Synth Choir', 'synth'),
    ('pad_1_new_age', 'New Age Pad', 'pads'), ('pad_2_warm', 'Warm Pad', 'pads'),
    ('pad_3_polysynth', 'Polysynth Pad', 'pads'), ('pad_4_choir', 'Choir Pad', 'pads'),
    ('pad_6_metallic', 'Metallic Pad', 'pads'), ('pad_7_halo', 'Halo Pad', 'pads'), ('pad_8_sweep', 'Sweep Pad', 'pads'),
    ('fx_2_soundtrack', 'Soundtrack FX', 'fx'), ('fx_3_crystal', 'Crystal FX', 'fx'),
    ('fx_4_atmosphere', 'Atmosphere FX', 'fx'), ('fx_5_brightness', 'Brightness FX', 'fx'),
    ('fx_6_goblins', 'Goblins FX', 'fx'), ('fx_7_echoes', 'Echoes FX', 'fx'), ('fx_8_scifi', 'Sci-Fi FX', 'fx'),
    ('distortion_guitar', 'Distortion Guitar', 'guitar'), ('overdriven_guitar', 'Overdrive Guitar', 'guitar'),
    ('electric_guitar_muted', 'Muted Guitar', 'guitar'), ('electric_guitar_clean', 'Clean Guitar', 'guitar'),
    ('acoustic_guitar_steel', 'Acoustic Guitar', 'guitar'), ('guitar_harmonics', 'Guitar Harmonics', 'guitar'),
    ('electric_bass_finger', 'Electric Bass', 'bass'), ('electric_bass_pick', 'Picked Bass', 'bass'),
    ('slap_bass_1', 'Slap Bass', 'bass'), ('fretless_bass', 'Fretless Bass', 'bass'), ('acoustic_bass', 'Upright Bass', 'bass'),
    ('electric_piano_1', 'Electric Piano', 'keys'), ('electric_piano_2', 'FM Piano', 'keys'),
    ('drawbar_organ', 'Drawbar Organ', 'keys'), ('rock_organ', 'Rock Organ', 'keys'), ('church_organ', 'Church Organ', 'keys'),
    ('clavinet', 'Clavinet', 'keys'), ('harpsichord', 'Harpsichord', 'keys'), ('celesta', 'Celesta', 'keys'), ('music_box', 'Music Box', 'keys'),
    ('vibraphone', 'Vibraphone', 'mallets'), ('tubular_bells', 'Tubular Bells', 'mallets'), ('kalimba', 'Kalimba', 'mallets'), ('steel_drums', 'Steel Drums', 'mallets'),
    ('string_ensemble_1', 'String Ensemble', 'strings'), ('tremolo_strings', 'Tremolo Strings', 'strings'), ('pizzicato_strings', 'Pizzicato Strings', 'strings'),
    ('choir_aahs', 'Choir Aahs', 'choir'), ('voice_oohs', 'Voice Oohs', 'choir'),
    ('brass_section', 'Brass Section', 'brass'), ('orchestra_hit', 'Orchestra Hit', 'fx'),
    ('timpani', 'Timpani', 'perc'), ('taiko_drum', 'Taiko', 'perc'), ('melodic_tom', 'Melodic Tom', 'perc'), ('synth_drum', 'Synth Drum', 'perc'),
    ('sitar', 'Sitar', 'world'), ('koto', 'Koto', 'world'), ('shakuhachi', 'Shakuhachi', 'world'), ('pan_flute', 'Pan Flute', 'world'), ('shamisen', 'Shamisen', 'world'),
]
FL_NAMES = ['C', 'Eb', 'Gb', 'A']
def fluid(spec):
    gm, name, cat = spec
    zones = []
    for o in range(0, 9):
        for n in FL_NAMES:
            m = midi(n + str(o))
            if m < 21 or m > 108: continue
            url = f'https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/{gm}-mp3/{n}{o}.mp3'
            try:
                src = get(url, os.path.join(DL, 'fluid', gm, f'{n}{o}.mp3'))
            except Exception:
                continue
            dst = f'inst/{gm}/{m}.ogg'
            encode(src, os.path.join(OUT, dst), 4.0)
            zones.append([m, dst])
    add(gm, name, cat, 'FluidR3 GM', 'CC-BY-3.0', zones, rel=0.25)

with cf.ThreadPoolExecutor(8) as ex:
    only = os.environ.get('ONLY', '')
    futs = ([] if only and only != 'salamander' else [ex.submit(salamander)]) + ([] if only and only != 'vsco' else [ex.submit(vsco, s) for s in VSCO]) + ([] if only and only != 'fluid' else [ex.submit(fluid, s) for s in FLUID])
    for f in cf.as_completed(futs):
        try: f.result()
        except Exception as e: print('FAILED', e, flush=True)

order = ['keys', 'strings', 'brass', 'woodwinds', 'choir', 'mallets', 'guitar', 'bass', 'synth', 'pads', 'fx', 'perc', 'world']
CATALOG.sort(key=lambda i: (order.index(i['cat']), i['p'] != 'VSCO 2' and i['p'] != 'Salamander', i['n']))
with open(os.path.join(OUT, 'instruments.js'), 'w', encoding='utf-8') as f:
    f.write('// Generated by tools/fetch_instruments.py: multi-sampled instruments (z: [midi note, file]).\n')
    f.write('// Licences: see samples/LICENSES.md (Salamander + FluidR3: CC-BY 3.0, VSCO 2 CE: CC0).\n')
    f.write('const INSTRUMENTS = ' + json.dumps(CATALOG, separators=(',', ':')) + ';\n')
for i in CATALOG: print(f"{i['cat']:10} {i['n']:22} {i['p']:11} {len(i['z'])} zones {i['z'][0][0] if i['z'] else '-'}..{i['z'][-1][0] if i['z'] else '-'}")
print('instruments', len(CATALOG))
