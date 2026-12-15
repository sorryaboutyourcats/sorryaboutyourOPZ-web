# sorryaboutyourOPZ-web

Web conversion of [sorryaboutyourcats/sorryaboutyourOPZ](https://github.com/sorryaboutyourcats/sorryaboutyourOPZ) built with **Vite + TypeScript + Three.js + Web MIDI API + WebXR**.

Everything runs 100% client-side in the browser (WebGL2 post-processing shaders, Web MIDI input, `getUserMedia` webcam capture, and optional WebXR stereo stage).

## Quick Start

Use a Web MIDI-capable browser (**Brave**, **Chrome**, or **Edge**) with your OP-Z connected over USB (or test immediately with the built-in **Demo Groove** and virtual pads):

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in Brave/Chrome.

## Modes & Controls

| Key | Mode | Notes |
| --- | --- | --- |
| `1` | **Mario & The Gang** | Exact 1:1 port of `Assets/mario.unity` (all 10 pixel sprites + Ch 2 snare BG flash) |
| `2` | **sorryaboutyourwebcam** | Port of `Assets/webcam.unity` (`getUserMedia` camera feed + reactive test pattern) |
| `3` | **3D Stage (OP-Z Walls)** | Extensible 8-row spring-reactive 3D pillar stage + WebXR starting point |
| `4` | **Kira Polygraph** | Processing-inspired paper-and-ink generative geometry (homage to I Am Robot and Proud) |
| `5` | **Pebble Pilgrims** | Minimalist 3D folk-tale march inspired by Eran Hilleli's OP-Z Videolab *Z-Land* |
| `6` | **Tombola Vault** | Physics-driven 3D marble tombola drum inside a Lidelsen-style OP-Z projection chamber |
| `7` | **Mycelium Loom** | Original 3D bioluminescent mycorrhizal silk network woven from OP-Z track conversations |

### Other Shortcuts
- `Q W E R T Y U I` — Trigger OP-Z Track Channels **1–8**
- `A S D F G H J K L ; ' Enter` — Momentary Ch 13 Punch-In FX (**101–112** Drum / **113–124** Synth)
- `B` — Switch keyboard FX bank between Drum (`101–112`) and Synth (`113–124`)
- `Shift+Click` (or **Latch** button) — Hold/stack punch-in FX
- `Space` — Start / Stop 124 BPM **Demo Groove**
- `Tab` — Show / Hide HUD
- `Esc` — Panic / Clear all active FX

## OP-Z MIDI Mapping

### Track Channels (`Ch 1–8`, any note)
- **Ch 1 (Kick)**: Mario, Yoshi, Donkey Kong
- **Ch 2 (Snare)**: Samus + Background Light Flash
- **Ch 3 (Perc)**: Lakitu
- **Ch 4 (Sample)**: Link
- **Ch 5 (Bass)**: Kirby
- **Ch 6 (Lead)**: Mega Man
- **Ch 7 (Arp)**: Chun Li
- **Ch 8 (Chord)**: Rabite

### Punch-In FX (`Ch 13`, Notes `101–124`)
- **Drum Bank (`101–112`)**: Binary A (`101`), Tube A (`102`), Bloom A (`103`), Degrade A (`104`), Digital Glitch A (`105`), ASCII (`106`), Ramp A (`107`), Analog Glitch A (`108`), Mirror A (`109`), Glitch (`110`), Motion + Hue A (`111`), Vignette A (`112`).
- **Synth Bank (`113–124`)**: Binary B (`113`), Tube B (`114`), Bloom B (`115`), Degrade B (`116`), Digital Glitch B (`117`), Halftone (`118`), Ramp B (`119`), Analog Glitch B (`120`), Mirror B (`121`), Desaturation (`122`), Motion + Hue B (`123`), Vignette B (`124`, velocity-scaled).

## Extending the Visualizer

To add a new 2D, 3D, or WebXR scene:
1. Implement [`VisualizerScene`](src/scenes/VisualizerScene.ts) in `src/scenes/` (see [`Stage3DScene`](src/scenes/Stage3DScene.ts) as a template).
2. Register the scene in [`src/main.ts`](src/main.ts).

Any new scene automatically receives OP-Z MIDI events, all 14 post-processing passes, and WebXR cinema stage support.

## Credits
- Original Unity visualizer & OP-Z MIDI mapping by [sorryaboutyourcats](https://github.com/sorryaboutyourcats/sorryaboutyourOPZ).
- Original Kino / Klak / MidiJack shaders and wiring architecture by [Keijiro Takahashi](https://github.com/keijiro).
