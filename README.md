# Riffinery

A no-install music tool for making C&C Tiberian Sun / Red Alert 2 style tracks.
Phase 1: an advanced drum sequencer with Looperator-style effect lanes.

## Run it

Double-clicking `index.html` won't work because the browser blocks local scripts from file pages. Serve the folder instead:

```
node tools/serve.js
```

Then open http://127.0.0.1:5177. No packages to install. Or double-click **Start Riffinery.bat**, which also starts the VST/MIDI bridge.

Your projects are kept in the `projects/` folder next to the app (see *Projects on disk* below). After updating the app, close the old server window once so the new one starts.

## What's in it

- **7 synthesized kits** (Tiberian Industrial, Soviet March, Nod Cyber, GDI Ops, Allied Breaks, Yuri Psychic, 808 Dark).
  Each has 17 voice types: kick, 808 boom, snare, clap, hats, ride, crash, toms, rim, cowbell, FM metal, anvil, laser zap, industrial slam, shaker.
- **Step sequencer**: per-step velocity, chance, ratchet (rolls) and nudge. Each row has its own length (polymeter). Also swing, choke groups, a Euclidean generator, fills, humanize, undo/redo and autosave.
- **FX lanes** under any row or on the master: paint steps where the effect happens. Each lane is a preset with advanced settings (⚙).
  - Chop & glitch: Stutter, Loop Roll, Reverse, Tape Stop/Start, Shuffle, Pitch
  - Shape: Filter, Trance Gate, Crush, Volume/Duck, Auto Pan
  - Throws: Echo, Reverb
- **Master FX patterns**: 10 ready-made whole-beat chop patterns.
- **Sample library**: 145 drum samples in `samples/` (Sonic Pi CC0, Hydrogen GM Rock + TR-808 kits, GPL). Open the **Sound** picker in Properties, or right-click a channel name: each sound type has a submenu with the built-in synth plus every matching sample. Click to try; the menu stays open.
- **Piano roll**: Channel tools ⋯ → *Send to piano roll* turns a row's steps into notes (C4 = original pitch). The row then shows a note strip; click it to open the Piano Roll.
  - Draw by clicking and drag to move. Drag a note's right edge to stretch it; right-click deletes.
  - Ctrl+drag copies, and Ctrl/Alt+drag on empty grid box-selects.
  - Arrow keys transpose and shift (Shift+arrow = octave). There's also a velocity lane and snap, length and zoom controls.
  - A pattern can have any number of piano-roll rows.
- **VST in the piano roll**: pick *VST instrument* in the sound menu. The bridge renders the whole note sequence through the plugin, so it plays with the plugin's real pitch and envelopes. Until that render is ready, the row plays a pitched one-shot.
- **Patterns**: click the pattern button for the list plus Colour; double-click it, or a clip's name strip in the Playlist, to rename. Alt+right-click a clip for colours.
- **Instruments** (85, multi-sampled, for the piano roll): Salamander Grand Piano, the VSCO 2 orchestra (strings, brass, woodwinds, harp, mallets) and a curated FluidR3 GM set (synth leads and basses, pads, cinematic FX, guitars, basses, organs, choirs, taiko/timpani, world).
  - Pick one from the Sound menu (top section) or the Library's Instruments folder. A new instrument channel opens straight in the piano roll.
  - Each note plays the nearest recorded note, re-pitched. Decay sets the release.
  - Credits and licences are in samples/LICENSES.md. Rebuild with tools/fetch_instruments.py.
- **Start**: double-click **Start Riffinery.bat**. It starts the server and the VST/MIDI bridge, then opens the app in its own Chrome/Edge window.
- **MIDI target** (🎹 chip in the top bar): choose what your keyboard plays.
  - **Selected channel**: whatever you clicked last.
  - **Under the mouse**: Blender style.
  - **Drum pads**: every key its own channel.
  - **Always one channel**: a locked channel.
  - The target row glows in the Channel Rack. REC writes held notes, with their length, into the target's piano roll.
- **Hotkeys follow the mouse** (Blender style): keys go to the panel under the cursor.
- **Piano roll tools**:
  - Mouse: Ctrl+drag box selects, Shift+drag copies, Alt+click cuts a note, Alt+drag cuts every note the line crosses.
  - Pitch: ↑/↓ semitone, Ctrl+↑/↓ octave, Shift+↑/↓ duplicates an octave up/down, Alt+↑/↓ velocity.
  - Time and length: ←/→ move, Ctrl+←/→ move a bar, Shift+←/→ length.
  - Editing: Ctrl+B duplicate, Ctrl+C/X/V (paste at the mouse), Q quantize, Ctrl+L legato, Ctrl+I invert selection.
  - The full list is in ⋯ → Mouse & keyboard shortcuts.
- **Playlist instrument tracks**: drag an instrument, VST or sample from the Library onto the playlist.
  - Dropping between tracks inserts a new track; dropping onto an empty track turns that track into the instrument's track.
  - Each track gets 4-bar parts, which are its own patterns. Draw repeats the last part, and double-clicking a part opens it in the piano roll.
  - Clicking the track header makes it the MIDI target. REC in song mode writes into the part under the playhead, and makes a new part where there is none.
- **Playlist editing**: Alt+click cuts clips (a red line shows where, snapped to the toolbar's Snap; every selected clip is cut). Drag a clip's top corners to fade it in or out (equal-power curves, also in the export).
- **Audio recording** from a microphone, a guitar or bass through a USB audio interface, a keyboard, anything Windows sees as an input.
  - It works in every browser: when the browser has no microphone access (Claude's built-in one never does), the input comes through the VST bridge instead. Settings → Audio → Recording input lists both kinds (the bridge ones under *Through the VST bridge*), with In 1 / In 2 level meters, a **Test input** button and an input gain (−12…+24 dB).
  - **+ Audio** adds an audio track. In its Properties pick the input: **In 1** (left, e.g. the guitar jack), **In 2** (right, e.g. the mic jack), **both mixed**, or **stereo**. Two tracks on In 1 and In 2 record two takes at once.
  - Arm it (● on the track header), then press REC + play in song mode. Toggling REC while playing punches in and out; nothing from before you pressed play (or the count-in) ends up in the take.
  - **🎧 Monitor** on a track plays the input live **through the track's effects** (an amp, delay and reverb on a guitar track, for example). Use headphones.
  - **Latency fix**: Settings → Audio → *Measure…* plays a few clicks into the input (hold the mic near the speaker, or loop an output back) and sets the offset, so takes land on the beat.
  - Takes are saved with the project (in the projects folder and in this browser). They can be cut, faded, trimmed and moved like other clips, and they are included in the export.
- **Effects on whole tracks**: every playlist track has its own chain of effects (the **fx** button on its header, or right-click → *Add an effect*): Amp, Drive, EQ, Compressor, Filter/Wobble, Chorus, Phaser, Tremolo, Delay, Reverb, Lo-fi and Utility, each with presets, plus 10 ready-made chains (Guitar crunch, Dub space, Industrial…).
  - The chain is in the track's Properties: switch effects on and off, reorder them, change presets. The compressor shows its gain reduction.
  - Every setting can be automated (right-click a slider → Automate, or **+ Lane** → *Track effect setting*). The track's volume and pan can be automated too.
- **FX lanes on playlist tracks**: the same Looperator-style lanes as in the channel rack, painted along the whole song. Click ▸ on a track header to show them, **+ FX lane** to add one.
  - Click or drag paints (snapped), clicking a painted part erases, right-drag erases, Ctrl+drag sets the intensity.
  - Right-click a lane for fills (last beat of every bar, every other beat…), settings, move and remove. They work on pattern clips and on audio clips (stutter a vocal take, tape-stop a guitar).
- **Solo** on tracks (S; Ctrl+click solos only that one).
  - Drop audio files from the desktop onto the playlist to add them as clips.
  - **● Record sample** (Properties panel, or the Sound menu) records straight into a channel, with silence trimmed.
- **Automation (Cubase-style R/W)**, in song mode.
  - **R** (top bar) reads: automation lanes move their controls while the song plays, and in the WAV export.
  - **W** writes: while the song plays, hold and move any volume, pan or master slider and the movement is recorded. When you let go, the old curve takes over again (touch mode).
  - Each lane has its own R and W. W on a lane writes that control even when the global W is off.
  - Right-click a slider → **Automate** to add its lane. Lanes sit at the bottom of the playlist: click or drag to draw, drag points (Shift for fine moves), right-click or right-drag to erase.
  - Automated sliders get an orange ring and move by themselves while the song plays.
- **More automation**:
  - **+ Lane** in the playlist toolbar adds a tempo, master, channel volume/pan or effect-setting lane.
  - **Tempo**: the BPM field moves while the song plays, and the WAV export follows it. Rows re-render at each new tempo (the last 8 per row are kept). VST parts render in the background at a new tempo the first time it plays.
  - **Effect settings**: right-click any slider in an effect lane's settings → Automate.
  - **VST knobs**: the Properties panel of a VST channel lists the plugin's knobs (with a filter box). Moving one changes the plugin. Right-click → Automate: the bridge then renders each automated part with the knob moving, a moment after every change. While a part is rendered this way, its effect lanes that rearrange audio (stutter and the like) are skipped.
- **Library panel** (left of the rack): Favorites with your own folders, the drum library, VST plugins, and **My sounds** (add your own sample folders: Chrome/Edge keep them linked, other browsers for the session).
  - Click to preview, and use ↑/↓ to browse while it previews.
  - Double-click or Enter loads into the selected channel. Drag onto a channel to replace its sound, or onto empty rack space for a new channel.
  - ☆ favourites; right-click for folders and more.
- **Settings** (⚙ in the top bar): audio output device and latency, MIDI source and devices, computer keyboard, VST folders and loaded plugins, export defaults (rate, 8/16/24-bit, mono, tail, normalize), and layout reset.
- **Computer keyboard as MIDI** (⌨ in the top bar): Z–M and Q–U rows play like a piano; − and = change the octave.
- **MIDI without browser permission**: when the browser blocks Web MIDI (Claude's built-in browser always does), MIDI comes through the VST bridge, which reads devices via Windows.
- **Samples**: drop any WAV/MP3/OGG on a row (e.g. a one-shot bounced from a VST).
- **Export WAV**: 44.1k, 48k, or 22.05k for TS/RA2.

- **Blender-style panels**: every panel is an area with an editor-type menu (Top Bar, Channel Rack, Master FX, Playlist, Piano Roll, Properties).
  - Drag an edge to resize; connected edges move together. Hold **Shift** to push the panels in the way.
  - Drag a corner inward to split, or outward to join (it carves a bigger neighbour, like Blender 4). Ctrl+drag a corner to swap two panels.
  - Right-click a header for Split / Maximize / Close; right-click an edge to join. Ctrl+Space maximizes. The wheel scrolls a header sideways.
  - The layout is saved.
- **Patterns + playlist**: channels (sounds) are shared, while each pattern has its own steps and FX lanes.
  - New, clone, rename and delete patterns.
  - Draw pattern clips in the playlist. Stretch a clip's edge and the pattern repeats.
  - Ctrl+drag clones a clip, and right-click deletes it. There's box select, snap and zoom.
  - PAT/SONG transport switch.
- **MIDI input** (Chrome/Edge): press MIDI in the top bar to list your devices.
  - Pads mode follows the General MIDI drum map (36 kick, 38 snare, 42 closed hat…).
  - Selected-channel mode plays the chosen sound pitched.
  - With **● REC** armed, hits played during playback are written into the current pattern.
- **VST3 plugins** through a small local bridge (see below):
  - Render instrument notes into channels, or a whole GM drum kit at once.
  - Open the real plugin window, tweak, and press Re-render.
  - Bake effect plugins into a channel's sound.
  - The plugin state is saved in the project.
- Loaded samples and VST renders are kept in the browser (IndexedDB) and in the project's folder, so they survive a reload.
- **Per-step pan** draw mode (up = left, down = right). **H** hears the selected channel, **T** taps the tempo.

## Comfort and music pack

- **Status bar**: the line at the bottom says what the mouse and keys do where you point (hold Ctrl, Alt or Shift to see what they change). Turn it off in Settings → Interface.
- **Key sheet**: **F1** (or hold **?**) shows every key for the panel under the mouse, with tabs for the others and a Print button.
- **Keys go to the panel under the mouse**, Blender style. **F2** renames what you point at (channel, track, clip, pattern, marker). **Ctrl+D** duplicates notes, clips, the channel under the mouse, the selected effect lane, or a pattern in the list. Over the rack, **Ctrl+C / Ctrl+V** copies the selected channel's row into another pattern (nothing selected: the whole pattern).
- **Moving around**: middle-drag pans any panel. In the playlist and piano roll, Ctrl+wheel zooms at the mouse and Alt+wheel changes the track / note height. **Home** shows the whole song (or every note), **Numpad .** zooms to the selection.
- **Sliders**: rest the mouse on one and roll the wheel (Shift: fine), Shift+drag for fine control, double-click resets, right-click → *Type a value…*. The value shows while you change it.
- **Undo toasts**: deleting a clip, pattern, channel, track or lane (and loading a kit, opening or restoring) shows a message with an **Undo** button.
- **Project name and saving**: the name sits in the top bar; click it for the project menu. See *Projects on disk* below. Without the app's server, Ctrl+S saves to a file instead (Chrome/Edge write the same file again; other browsers download a copy).
- **Automatic backups**: every few minutes (when something changed) the last 30 versions are kept in this browser. Project menu (click the name) → *Restore a backup…*; restoring can be undone.
- **Metronome**: the bell button in the top bar; right-click for volume, *only while recording* and the **count-in** (1 or 2 bars before recording, shown as COUNT-IN in the position box). The click never goes into the export.
- **Position box**: bar.beat.step, the time and the song length. Click it to go to a bar (`5` or `5.3`).
- **Markers**: right-click the playlist ruler (or press **M** over the playlist) to add one; click to jump, double-click or F2 to rename. Keys **1–9** over the playlist jump to them; the ⚑ button lists them.
- **Follow the playhead**: the ⇥ button in the playlist (also in the piano roll's ⋯ menu): off, page by page, or continuous. Scrolling by hand pauses it for a moment.
- **Pattern list** beside the playlist (☰ shows/hides it): click a pattern to draw with it, drag it onto a track, double-click to rename, right-click for colour, clone, delete and *Delete unused patterns*.
- **Split and glue**: **S** splits at the playhead (selected clips, else the selected track, else every track); **G** glues touching clips that continue the same pattern or recording.
- **Ghost notes**: the piano roll shows the other channels' notes of the pattern faintly (⋯ menu turns them off).
- **Meters**: a level bar on every channel and playlist track, and a master meter in the top bar with a clip light (red when the mix is pushed into the limiter).
- **Empty panels** say how to start.

## Projects on disk

The app's server keeps every project in `Riffinery/projects/<name>/`, so Claude's built-in browser, Chrome and the start .bat all see the same projects.

- **Autosave**: a second after every change the project is written to its folder. A new project gets its folder (`Untitled`, `Untitled (2)`…) as soon as you change something. **Ctrl+S** saves at once (and asks for a name the first time), **Ctrl+Shift+S** saves a copy under a new name and keeps the copy open.
- **Project browser** (**Ctrl+O**, or the project menu → *Projects…*): every project with its tempo, length, tracks, size and last change. Search by typing. Open (Enter or double-click), rename (F2), duplicate, export, show in Explorer, or move to the trash (Del). The trash keeps deleted projects until you empty `projects/.trash` yourself; restore them from the *Trash* button.
- **Two windows**: open the app in Chrome and in Claude's browser at the same time and they stay in step. Coming back to a window loads the newer version from the folder; if both windows changed the project, the app asks which version to keep (the other one stays in *Restore a backup*).
- **Everything in one file**: project menu → *Export as one file (.riffproj)…* (or *Export .riffproj* in the project browser) writes `exports/<name>.riffproj`: the project plus every recording, sample and VST setting it uses. Open it on any PC with *Open a file…* or by dropping it onto the app; it becomes a project in that PC's projects folder. A .riffproj is a zip, so any unzip tool can look inside.
- In a project folder: `project.json`, `meta.json`, `audio/*.wav` (32-bit float, any audio program opens them) and `vst/*.txt` (plugin states). Ctrl+S also tidies away audio the project no longer uses.
- Without the server (for example `index.html` opened some other way) the project stays in the browser, and Ctrl+S saves a file as before.

## VST plugins

Browsers can't load VST plugins, so `tools/vst_bridge.py` hosts them. It uses Spotify's *pedalboard* library.
- Double-click `tools\start_vst_bridge.bat`. The first run installs pedalboard; leave the window open.
- Then open the **VST Plugins** panel.
- Every plugin runs in its own process, so a plugin that crashes (e.g. MT-PowerDrumKit) only fails to load and takes nothing else down.
- The bridge listens only on 127.0.0.1:5178 and only answers this app's page.

## How the FX work

Each row is rendered into a loop buffer. Playback then plays that buffer slice by slice, so the slice FX rearrange real audio,
the same way Looperator works. Shape and throw FX are Web Audio nodes automated per step. The same engine renders the WAV export offline.

## Files

- `js/voices.js`: drum synthesis (ported from Tiberium Beats' C++ engine)
- `js/kits.js`: kits and starter patterns
- `js/fx.js`: effect lane types, presets, master patterns
- `js/engine.js`: scheduler, slice playback, lane nodes, offline export
- `js/ui.js`: channel rack, lanes, inspector, playlist
- `js/areas.js`: Blender-style panel system
- `js/midi.js`: Web MIDI input
- `js/vst.js`: VST bridge client + VST Plugins panel
- `js/store.js`: IndexedDB sample storage
- `js/sounds.js`: sound picker + sample library loader (`samples/library.js` is the catalogue)
- `js/pianoroll.js`: piano-roll rows + Piano Roll editor
- `js/automation.js`: automation lanes (read / write, targets)
- `js/comfort.js`: status bar, key sheet, slider comfort, panning, save / backups, metronome switch
- `js/trackfx.js`: whole-track effects (Amp, Drive, EQ, Compressor… and chains)
- `js/tracks.js`: playlist track settings, track effects editor, FX lanes on tracks
- `js/audioin.js`: recording input (browser or VST bridge), monitoring, takes, latency
- `js/projects.js`: projects on disk, the project browser, .riffproj bundles
- `tools/serve.js`: the app's web server and the projects folder
- `tools/vst_bridge.py`: local VST3 host (also MIDI and audio input when the browser blocks them)

## Roadmap

See **[ROADMAP.md](ROADMAP.md)**: the full plan of user-friendliness, QOL and new features. Every item has an ID (A1, D3, J4…), and the two quick-win bundles (QW1 comfort, QW2 music) are done.

License: GPL-3.0-or-later (it ports code from Tiberium Beats).
