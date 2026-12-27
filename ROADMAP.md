# Riffinery — Roadmap: user-friendliness, QOL and new features

**Done so far:** drum sequencer with FX lanes, patterns and playlist, piano roll, 85 instruments, the library, VST plugins through the bridge, MIDI (Web MIDI and the bridge), MIDI target, instrument and audio tracks, clip cutting and fades, audio recording from any input (also in Claude's browser, through the bridge), effects and FX lanes on every playlist track, automation (volume, pan, master, tempo, FX settings, track effects, VST knobs), both quick-win bundles (**QW1 comfort pack**, **QW2 music pack**) and **projects on disk** (A1–A3). Done items are marked ✅ below.

**How to use this plan:** say **"Start QW1"** for a bundle, **"Start A1"** for one item, or **"Start phase D"** for a whole phase. Items are built one at a time and tested in the browser, like before.

**Legend:**
- Size: **S** = quick, **M** = about one session, **L** = big, several sessions.
- **★** = my top picks.

---

## Recommended order

1. ✅ **QW1, comfort pack** (done): B2 status-bar hints, B3 cheat sheet, B7 empty-panel hints, C1 middle-mouse pan and consistent zoom, C2 frame all, C3 slider comfort, C4 Ctrl+D everywhere, C12 F2 rename, A6 undo toasts, A7 Ctrl+S and an unsaved warning.
2. ✅ **QW2, music pack** (done): D1 metronome, D2 count-in, D4 position display, D5 markers, D7 follow playhead, E1 pattern picker, E2 split and glue, F4 ghost notes, G2 meters, A4 automatic backups.
3. ✅ **Never lose work** (done): A1 projects on disk, A2 project browser, A3 one-file bundles. Also done along the way: G3-style effects on every playlist track, FX lanes on tracks, track solo/volume/pan (part of E5), and recording from any input.
4. **Arranging:** D3 loop range and locators, E5 track features, C16 Properties for everything.
5. **Finding things:** B1 command search (F3), C8 workspaces, C9 interface size and themes.
6. **Mixing:** G1 mixer, G3 insert effects on channels (tracks have them now), G7 loudness meter.
7. **Samples:** H1 sample editor, H2 beat slicer.
8. **Your MiniLab:** I1 MIDI learn, I2 Quick Controls.
9. **Game export pack:** J1 game formats, J2 theme.ini helper, J4 seamless loops, J6 in-game preview.
10. **Composing helpers:** F1 key and scale, F2 chords, F9 MIDI files, F14 variations.

After that, anything below in any order.

---

## Phase A — Never lose work, open it anywhere

Projects now live in `Riffinery/projects/` with all their audio, so every browser sees the same work, and a `.riffproj` file carries a whole project to another PC.

- **A1 ★ Projects on disk** · M · ✅ done — The local server keeps your projects in `Riffinery/projects/`. Claude's browser, Chrome and the start .bat then all see the same projects, and autosave goes there too. Two windows stay in step; if both changed the project, the app asks which version to keep.
- **A2 ★ Project browser** · M · ✅ done — A list of your projects showing tempo, length and last change. Open, rename, duplicate, search, or delete them (deleted ones go to a trash folder first). Ctrl+O.
- **A3 ★ Everything in one file** · M · ✅ done — "Export as one file" writes one `.riffproj` file holding the project plus every sample, recording and VST setting it uses. Opening it brings all the audio back, on any PC.
- **A4 ★ Automatic backups** · S · ✅ done — A backup every few minutes, with the last 30 kept. "Restore a backup…" lists them by time ("12 minutes ago").
- **A5 Undo history** · M — A list of named actions ("Moved 3 notes", "Cut clip"); click any line to go back to that point. Undo also covers things that can't be undone today (arming tracks, lane R/W, panel changes).
- **A6 Undo toasts** · S · ✅ done — After a delete or a big change, a small "Deleted Pattern 3 · Undo" message appears in the corner.
- **A7 Save comfort** · S · ✅ done — The project name and an unsaved dot in the title, Ctrl+S to save, Ctrl+Shift+S to save as, and a warning before closing with unsaved work.
- **A8 Missing audio finder** · S — A channel whose sample can't be found shows a warning and a "Find file…" button, which can also search a folder for matching names.
- **A9 Clean up audio** · S — Shows how much space a project uses and removes takes and samples that nothing uses (you can undo it for a while). Half done: the project browser shows each project's size, and Ctrl+S already removes unused audio files from the project's folder.
- **A10 Templates** · S — Save any project as a template, then start new ones from it. Comes with Empty, Drum sketch, Industrial, March and Orchestral.
- **A11 Project info** · S — Title, author, key and a notes field, shown in the project browser and used in export file names.

## Phase B — Easy to learn, easy to find

- **B1 ★ Search every command (F3)** · M — Like Blender's F3: type "quantize", "new pattern" or "export" to see the matching commands, where they work and their hotkeys. Enter runs one.
- **B2 ★ Status bar hints** · S · ✅ done — A line at the bottom says what the mouse and keys do in the panel you're hovering, Blender style: "Click: draw · Right-click: erase · Alt+click: cut · Ctrl+drag: box select".
- **B3 ★ Shortcut cheat sheet** · S · ✅ done — Hold **?** or press F1 for an overlay of every key for the hovered panel. It can also be printed.
- **B4 Hotkey editor** · M — Change any shortcut in Settings, with presets "Riffinery", "FL Studio-like" and "Cubase-like".
- **B5 ★ Welcome screen** · S — On start: recent projects, new from template, the 2-minute tour, and what's new.
- **B6 Guided tour** · M — Highlights that walk you through making a beat, adding a bassline in the piano roll, arranging and exporting. You can replay it from Help.
- **B7 Empty-panel hints** · S · ✅ done — Empty panels tell you how to start, e.g. the playlist says "Drag a pattern here, or click to draw".
- **B8 Better tooltips and menus** · S — Every tooltip shows the shortcut plus one line on what it's for. Right-click menus show keys everywhere, and tooltips can be turned off.
- **B9 Help panel** · M — The manual inside the app as its own panel type, with search. Its links light up the button they talk about.
- **B10 What's new** · S — After an update, a short list of new features, each with a "show me" button.
- **B11 Friendly errors** · S — Every problem says what to do next, e.g. "The VST bridge isn't running — click to start it", instead of raw error text.

## Phase C — Faster everyday editing

- **C1 ★ Middle-mouse pan, same zoom everywhere** · S · ✅ done — Middle-drag pans in every editor (Blender). Ctrl+wheel zooms sideways, Alt+wheel zooms vertically and Shift+wheel scrolls sideways, the same in every panel.
- **C2 ★ Frame all / frame selection** · S · ✅ done — Home shows the whole song or pattern, and Numpad . zooms to the selection (Blender keys).
- **C3 ★ Slider comfort** · S · ✅ done — The mouse wheel over a slider changes it, Shift-drag is fine control, double-click resets it, and right-click → "Type a value…". The value shows while you drag.
- **C4 ★ Ctrl+D duplicates everywhere** · S · ✅ done — Notes, clips, channels, lanes and patterns. Ctrl+C/V also works between patterns.
- **C5 Edit several channels at once** · M — Shift/Ctrl+click channel names, then volume, sound settings, mute, colour or length changes apply to all of them.
- **C6 Arrow-key nudging** · S — Arrow keys move selected clips, notes or steps by the snap amount; Shift moves them in fine steps.
- **C7 Snap bypass** · S — Hold a key while dragging to place things freely. The current snap shows as a small chip.
- **C8 ★ Workspaces** · M — Tabs at the top, like Blender: Compose, Arrange, Mix, Record and Sound design. Each is a saved panel layout, and you can add your own.
- **C9 Interface size and themes** · M — A UI scale slider (90–150%), a font size setting, and colour themes: Dark, High contrast, plus faction themes (GDI gold, Nod red, Allied blue, Soviet red, Yuri purple).
- **C10 Drag to reorder** · S — Channels in the rack, tracks in the playlist, lanes, and patterns in the pattern list.
- **C11 Colours that carry through** · S — A channel's colour shows on its track, clips and piano-roll notes. Optionally colour by type (drums, bass, instruments, audio).
- **C12 F2 renames anything** · S · ✅ done — The hovered or selected channel, pattern, track, clip or lane (Blender's F2).
- **C13 Pie menus** · M — Hold a key for a round menu of common tools in the hovered editor (Blender's pie menus). Optional.
- **C14 Remembered views** · S — Piano roll zoom and scroll, and rack scroll, are kept per pattern and come back when you return.
- **C15 Simple mode** · S — Hides advanced controls (chance, ratchet, nudge, extra columns) until you need them. One switch brings everything back.
- **C16 ★ Properties for everything** · M — Select a clip, track, automation lane or pattern and the Properties panel shows its settings (gain, fades, offset, colour, length…), not just for channels.

## Phase D — Transport, timing and recording

- **D1 ★ Metronome** · S · ✅ done — Click on/off with an accent on each bar, its own volume and sound, and an "only while recording" option.
- **D2 ★ Count-in** · S · ✅ done — One or two bars of clicks before recording starts.
- **D3 ★ Loop range and locators** · M — Drag in the playlist ruler to set a range that loops while playing, and export just that range if you like. Cubase keys: 1 and 2 jump to the left and right locator, / turns looping on and off.
- **D4 ★ Position display** · S · ✅ done — Bars:beats:steps and min:sec in the top bar, plus the song length. Click it to type a position.
- **D5 ★ Markers** · S · ✅ done — Named markers (Intro, Break, Drop…) on the ruler. Jump to them with number keys or from a marker list.
- **D6 Return to start on stop** · S — An option like Cubase's, plus double-click the ruler to play from there, and Home/End.
- **D7 Follow playhead** · S · ✅ done — The playlist and piano roll scroll along with the song: off, page by page, or continuous.
- **D8 Cubase numpad transport** · S — Optional: Enter plays, 0 stops, * records, / loops, + and − wind, 1 and 2 go to the locators, 3–9 jump to markers.
- **D9 Punch in/out** · M — Record only inside the loop range, with pre-roll and post-roll.
- **D10 Loop recording with takes** · L — While looping, each pass becomes a take, stacked in lanes under the track. Pick the best one, or cut and combine the best parts (comping).
- **D11 ★ Retrospective MIDI record** · M — Played something great without recording? Shift+R puts the last minute of your playing into the pattern (a Cubase feature).
- **D12 MIDI record modes** · S — Overdub or replace, auto-quantize while recording, or a new pattern on each pass.
- **D13 Hands-free sample recording** · S — "Record sample" waits until sound comes in and stops after silence. It warns when the level is too low or clipping.
- **D14 Time signatures** · L — 3/4, 6/8, 7/8 and others per pattern and song. The grid and metronome follow.
- **D15 Tempo tools** · S — Half and double tempo, nudge by ±0.1 BPM, and detect the BPM of a dropped loop.

## Phase E — Playlist and arrangement

- **E1 ★ Pattern picker** · S · ✅ done — A pattern list beside the playlist. Drag a pattern in to place it, click to pick it for drawing, and rename, colour, clone or delete it there. Also "Delete unused patterns".
- **E2 ★ Split and glue** · S · ✅ done — S splits the clips under the playhead on the selected tracks. G glues touching clips of the same pattern.
- **E3 Make unique** · S — Gives a clip that shares its pattern with other clips its own copy to edit (FL's "make unique"). Shared clips get a small badge.
- **E4 Clip mute and clip gain** · S — Mute single clips, and drag a line on a clip to set its volume, which shows on the clip.
- **E5 ★ Track features** · M — Colour, icon and height for every track (drag the border to resize) and collapsing. Done already: solo, volume and pan for every track kind, and a Properties view per track.
- **E6 Track folders** · M — Fold tracks into a folder (Drums, Bass, Orchestra) and mute or solo the whole folder.
- **E7 ★ Arranger (song sections)** · L — Name sections (Intro, Main A, Break…) and move, repeat or delete whole sections with everything in them (Cubase's Arranger track).
- **E8 Sticky notes** · S — Text notes on the timeline: "add choir here", "too loud?".
- **E9 Song overview** · S — A thin bar above the playlist showing the whole song. Drag it to scroll.
- **E10 Audio clip tools** · M — Reverse, normalize, fade presets, pitch up/down, stretch to the project tempo, and tempo detection.
- **E11 Bounce to audio** · M — Render selected tracks or clips to a new audio clip, to save CPU or to edit them as audio.
- **E12 Selection tools** · S — Select everything on a track, everything after the playhead, or everything with the same pattern or colour.
- **E13 Insert and delete time** · S — Insert empty bars at the playhead so everything after moves right, or remove a range and close the gap.
- **E14 Loop check** · S — Shows whether the end of the song lines up with the start, for songs the game repeats (see J4).

## Phase F — Piano roll and step sequencer power tools

- **F1 ★ Key and scale** · M — Set the song's key and scale. The piano roll highlights notes in the scale, can snap to it, and can transpose by scale steps.
- **F2 ★ Chords and progressions** · M — Place chords by name (Cm, Fsus4…) or from the key (i, iv, V…), with inversions and one-click progression ideas.
- **F3 Arpeggiator and strum** · M — Turn chords into arpeggios (up, down or random, with rate and gate), or strum them like a guitar.
- **F4 ★ Ghost notes** · S · ✅ done — Faint notes from the other channels in the same pattern, so new parts fit around them.
- **F5 Fold view** · S — Show only the rows that have notes (great for drums and drum VSTs).
- **F6 Paint tool and glue** · S — Drag to paint repeating notes (like FL's paint tool), and glue notes back together.
- **F7 Humanize and groove** · M — Random timing and velocity, groove templates (MPC swing, shuffle), and swing per channel.
- **F8 Step input** · S — Enter notes one by one from a keyboard while the cursor steps forward by the snap, with no timing needed.
- **F9 ★ MIDI files** · M — Drop a .mid file to get patterns and tracks, and export a pattern or the whole song as .mid for Cubase or FL.
- **F10 CC lanes** · M — Mod wheel, pitch bend and expression lanes under the piano roll, sent along when VST parts are rendered.
- **F11 Note repeat** · S — Hold a pad or key and it repeats at 1/8, 1/16 or 1/32 (MPC style), also while recording.
- **F12 Step graph editor** · M — An FL-style lane under the rack where you draw velocity, pan, pitch or filter per step.
- **F13 Pitch per step** · S — Drum steps get their own tuning (for 808 basses and toms) without the piano roll.
- **F14 ★ Variations** · M — Generate a variation of a pattern (fills, drops, ghost hits) from a seed, or "make 4 variations", so long game tracks don't repeat.
- **F15 Fills and build-ups** · M — One click adds a snare roll, riser and filter sweep leading into the next section.
- **F16 Row tools** · S — Shift a row left/right, reverse it, double or halve its length, and copy/paste rows between patterns.
- **F17 Channel filter groups** · S — Show only drums, only instruments, or your own group in the rack (like FL's filter groups).
- **F18 Triplets** · S — Triplet snap (1/12, 1/24) in the piano roll, and triplet rows in the rack.

## Phase G — Mixer and sound

- **G1 ★ Mixer panel** · L — A new panel type with a strip per channel and track: fader, pan, mute/solo, meter and effect slots, plus a master strip.
- **G2 ★ Meters everywhere** · S · ✅ done — Small level meters in the rack and on tracks, and a master meter with a clip light in the top bar.
- **G3 Insert effects** · L — An effect chain per channel: EQ, compressor, reverb, delay, chorus, distortion, filter and bitcrusher, with presets. Everything can be automated. **Playlist tracks have this now** (12 effects, presets, 10 chains, automatable); channels in the rack are next, reusing the same effects.
- **G3b Track FX lanes** · M · ✅ done — The Looperator-style lanes on whole playlist tracks, painted along the song, on pattern clips and audio clips alike.
- **G3c Recording from anything** · M · ✅ done — Microphone, guitar through a USB interface, keyboard: In 1 / In 2 / stereo per track, several tracks at once, monitoring through the track's effects, input gain, and a latency measurement. Works in Claude's browser through the VST bridge.
- **G4 Buses and sends** · M — Shared reverb and delay buses with a send knob per channel, and grouping channels into a "Drums" bus.
- **G5 Sidechain ducking** · M — Make any channel or bus duck when the kick hits (the pumping sound), with amount and release.
- **G6 Master chain controls** · M — Open up the master compressor and limiter that already run, add an EQ, with presets "Clean", "Loud" and "Game-ready".
- **G7 ★ Loudness meter** · S — Loudness (LUFS) and true peak, with a target for game music (see J5).
- **G8 Spectrum and scope** · S — A frequency analyzer on the master and per channel.
- **G9 Reference track A/B** · S — Load a reference song and switch between it and your mix at matched loudness.
- **G10 VST effects** · M — Run a VST effect over a channel, clip or sample through the bridge (rendered, like VST instruments now).
- **G11 Freeze a channel** · S — Render a heavy channel (VST, lots of FX) to audio, and unfreeze it to edit again.
- **G12 Mono check** · S — A mono button on the master to check how the mix sounds summed to mono.

## Phase H — Samples, kits and instruments

- **H1 ★ Sample editor** · L — A waveform editor like FL's Edison: trim, fades, normalize, reverse, gain, cut/copy/paste, silence and loop points, with undo. Works on channel samples and audio clips.
- **H2 ★ Beat slicer** · M — Drop a drum loop and it's cut at each hit. Every slice becomes a channel, plus a pattern that replays the loop, so you can re-sequence it.
- **H3 Kits you can save** · S — Save your channels as a kit (sounds, volumes, FX) and load it into any project, from a kit browser with preview.
- **H4 Library upgrades** · M — Waveform thumbnails, tags, star ratings, recently used, preview at the song's tempo and key, and a preview volume.
- **H5 Drop from Windows Explorer anywhere** · S — Files or folders onto the rack (new channels), the playlist (audio clips) or the library (add a folder).
- **H6 Instrument settings** · M — Envelope, filter, velocity response, glide and legato for the 85 instruments, with presets.
- **H7 Layer channel** · S — One channel plays several sounds together (kick + sub, choir + strings).
- **H8 Built-in synth** · L — A simple synth for basses, leads and pads with presets. It needs no bridge and plays live.
- **H9 Drum synth editor** · M — Design your own kicks, snares and hats (pitch sweep, noise, click), extending the 7 synthesized kits.
- **H10 Pitch and time tools** · M — Change pitch without changing speed, and stretch without changing pitch.
- **H11 Sample export** · S — Save a channel's (edited) sample as a WAV.
- **H12 ★ Live VST playing** · L · experimental — Hear the real plugin while you play, instead of the rendered one-shot: the bridge plays it straight to your speakers in real time.

## Phase I — MIDI controller (your MiniLab mkII) and hands-on control

- **I1 ★ MIDI learn** · M — Right-click any slider or button → "Learn MIDI", then turn a knob. Mappings are saved, with a list to manage them.
- **I2 ★ Quick Controls** · M — 8 knobs follow the selected channel (volume, pan, decay, tone, filter, FX amounts), like Cubase's Quick Controls. A small panel shows what each knob does.
- **I3 Record knob moves** · S — With W on, turning a hardware knob writes automation (uses the R/W you already have).
- **I4 Pad setup** · S — Choose which channels the 8 pads play, with banks and a velocity curve.
- **I5 Transport from the controller** · S — Map play, stop, record and loop to pads or buttons.
- **I6 Sustain pedal, pitch and mod** · M — Sustain pedal for instruments; pitch bend and mod wheel recorded into CC lanes (F10).
- **I7 Velocity curves** · S — Soft, normal or hard response, or a fixed velocity.
- **I8 Controller presets** · S — A ready-made MiniLab mkII map. Other controllers can be learned.

## Phase J — Export and the C&C game workflow

- **J1 ★ Game-ready export** · M — Export straight to the games' formats: Westwood AUD for Tiberian Sun and IMA-ADPCM WAV for Red Alert 2, at 22,050 Hz. I'll check the exact format details against your game files first.
- **J2 ★ theme.ini helper** · S — Writes the music entry (name, file, length, repeat, side) ready to paste into theme.ini or thememd.ini.
- **J3 MIX packing / mod install** · M — Packs the exported music into a MIX for your mod, or copies it into your mod folder after you confirm. Reuses what TS Voice Forge already does.
- **J4 ★ Seamless loop export** · M — Renders the song so reverb and echo tails at the end continue into the start: no click or gap when the game repeats it.
- **J5 Game loudness match** · S — Normalizes to a loudness close to the original game music, with presets for TS and RA2, so your track sits right next to the others.
- **J6 ★ In-game sound preview** · S — A master switch that imitates the game's playback (22 kHz plus ADPCM compression), so you hear how it will sound before exporting.
- **J7 Sound effects mode** · M — Make unit, weapon or EVA-style sound effects: one-shot export to AUD/WAV with trim, fades and normalize, and batch export of a whole kit.
- **J8 Style starters** · M — Original starter templates in typical C&C-era styles (industrial, electro march, ambient tension, breakbeat), with matching kits and FX patterns, ready to make your own.
- **J9 Sounds from your own game** · M — Browse the MIX files of your installed TS/RA2 and use their sounds as samples for your mods. They stay EA's: personal mod use only.
- **J10 Mod music list** · S — Keep every track for one mod together and export them all at once, with the theme.ini block.
- **J11 Stem export** · S — Each channel or track as its own WAV, for mixing elsewhere.
- **J12 MP3 / OGG export** · M — Smaller files for sharing.
- **J13 Export queue and naming** · S — Song, stems and game files in one go, with automatic names like `Title_112bpm_v3`.

## Phase K — Speed, reliability and setup

- **K1 ★ Render in the background** · M — Sounds are built in a background worker, so tempo changes, VST imports and big projects never stutter the screen or playback.
- **K2 Health meter** · S — A CPU meter in the top bar. It warns when audio runs late and suggests a bigger latency setting.
- **K3 ★ Bridge auto-restart** · S — The app notices when the VST/MIDI bridge is outdated or stopped and offers "Restart bridge", so there's no restarting by hand after updates.
- **K4 Install as an app** · S — Its own icon, window and Start-menu/taskbar shortcut. The .bat starts the server quietly in the background.
- **K5 Safety net** · S — Unexpected errors show a friendly message with Undo and save a crash log. Autosave runs right before.
- **K6 Storage manager** · S — Shows how much space projects, samples and VST renders use, and lets you clear caches.
- **K7 Big-project mode** · M — Only what's visible is drawn, waveforms are lighter, and freezing is suggested for heavy channels.
- **K8 Self-tests** · M — Automatic checks for playback, export, automation and recording, so updates don't break things.

---

## Fixes and leftovers from earlier steps

- Audio recorded while the tempo is automated lands slightly off: recording assumes a fixed tempo.
- Recording through the VST bridge (Claude's browser) adds a short delay to monitoring; takes are still placed on the beat. Chrome/Edge read the input directly, with less delay.
- VST parts with automated knobs skip their slice FX (stutter, loop roll, reverse…).
- Moving a VST knob while recording automation is heard from the next pass, after the re-render.
- The playlist doesn't scroll along with the playhead (D7 fixes it).
- Settings → Interface only has "Reset panel layout" (C8, C9 and C15 fill it).
