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
| `1` | **Mario & Friends** | Exact 1:1 port of `Assets/mario.unity` (all 10 pixel sprites + Ch 2 snare BG flash) |
| `2` | **Mow Meow** | Low-poly cats pushing wide mowers through Chord-warped catnip beds beneath a dreamy Arp aurora sky (Native VR & AR) |
| `3` | **Tunnel** | Seamless 360° Panoramical-inspired crossing tunnel, Perc shards, Sample monoliths, Arp outer rails & 3D Lead ribbons (Native VR & AR) |
| `4` | **Kirapoly** | Processing-inspired paper-and-ink 16-step MIDI-clock-synced polygraph (homage to I Am Robot and Proud) |
| `5` | **Tombola** | Physics-driven 3D marble tombola drum inside a Lidelsen-style OP-Z projection chamber (Native VR & AR) |
| `6` | **Lines** | Extensible 8-row spring-reactive 3D pillar stage (Native VR & AR passthrough) |
| `7` | **Webcam** | Port of `Assets/webcam.unity` (`getUserMedia` camera feed + reactive test pattern) |

### Other Shortcuts
- `Q W E R T Y U I` — Trigger OP-Z Track Channels **1–8**
- `A S D F G H J K L ; ' Enter` — Momentary Ch 13 Punch-In FX (**101–112** Drum / **113–124** Synth)
- `B` — Switch keyboard FX bank between Drum (`101–112`) and Synth (`113–124`)
- `Shift+Click` (or **Latch** button) — Hold/stack punch-in FX
- `Space` — Start / Stop 124 BPM **Demo Groove**
- `Tab` — Show / Hide HUD
- `Esc` — Panic / Clear all active FX & reset Tape (`Ch 11`)

## OP-Z MIDI Mapping

### Track Channels (`Ch 1–8`, any note)
- **Ch 1 (Kick)**: Mario, Yoshi, Donkey Kong
- **Ch 2 (Snare)**: Samus + Background Light Flash
- **Ch 3 (Perc)**: Lakitu
- **Ch 4 (Sample)**: Link
- **Ch 5 (Bass)**: Kirby
- **Ch 6 (Lead)**: Mega Man (Kira Polygraph primary trace)
- **Ch 7 (Arp)**: Chun Li (Kira Polygraph companion counterpoint trace)
- **Ch 8 (Chord)**: Rabite

### Tape Track (`Ch 11`)
- **Notes (loop trigger)**: Holds micro-loop stutter around the active phrase while key is held
- **CC 1 (Speed Coarse)** & **CC 2 (Speed Fine)** & **Pitch Bend (`0xE0`)**: Modulate playback speed, reverse/moonwalk direction, and tape stop freeze across all scenes + analog tape flutter shader pass
- **CC 3 (Filter)** & **CC 4 (Resonance)**: Shape warm tape wow/flutter, saturation, and resonance haze
- Virtual Tape test buttons (**Loop**, **0.5×**, **2.0×**, **Stop**, **Rev**, **Reset**) are built right into the HUD

### Punch-In FX (`Ch 13`, Notes `101–124`)
- **Drum Bank (`101–112`)**: Binary A (`101`), Tube A (`102`), Bloom A (`103`), Degrade A (`104`), Digital Glitch A (`105`), ASCII (`106`), Ramp A (`107`), Analog Glitch A (`108`), Mirror A (`109`), Glitch (`110`), Motion + Hue A (`111`), Vignette A (`112`).
- **Synth Bank (`113–124`)**: Binary B (`113`), Tube B (`114`), Bloom B (`115`), Degrade B (`116`), Digital Glitch B (`117`), Halftone (`118`), Ramp B (`119`), Analog Glitch B (`120`), Mirror B (`121`), Desaturation (`122`), Motion + Hue B (`123`), Vignette B (`124`, velocity-scaled).

## VR & AR (Steam Frame & Meta Quest 3)
> **Note:** WebXR VR and AR passthrough support for **Steam Frame** and **Meta Quest 3** is built in, **but `sorryaboutyourcats` has not tested it on hardware yet** — feedback/bug reports are welcome!

- **Enter VR (`immersive-vr`)**: Renders native stereo 3D scenes directly around you (with Bardo Crossing surrounding you 360° and Catnip Brigade / Tombola Vault / 3D Stage in full spatial scale) or projects 2D scenes onto a curved WebXR cinema screen flanked by 8 OP-Z pillars.
- **Enter AR (`immersive-ar`)**: Enables mixed-reality passthrough (`alpha: true`) so solid room walls/floors hide automatically, placing the cats pushing mowers, floating marble tombola, 3D walls, or dimensional Bardo portal directly into your physical room.
- **XR: 3D / XR: Screen toggle**: Switch at any time between native stereo 3D and the spatial curved screen, or use VR/AR controller triggers/grips/thumbsticks (`Next`/`Prev` mode, `Squeeze`/`B` toggle screen, thumbstick click toggle Demo).

## Extending the Visualizer

To add a new 2D, 3D, or WebXR scene:
1. Implement [`VisualizerScene`](src/scenes/VisualizerScene.ts) in `src/scenes/` (see [`Stage3DScene`](src/scenes/Stage3DScene.ts) or [`CatnipBrigadeScene`](src/scenes/CatnipBrigadeScene.ts) as templates).
2. Register the scene in [`src/main.ts`](src/main.ts).

Any new scene automatically receives OP-Z MIDI events, Tape track modulation, all 15 post-processing passes, and WebXR VR/AR stage support.

## Credits
- Original Unity visualizer & OP-Z MIDI mapping by [sorryaboutyourcats](https://github.com/sorryaboutyourcats/sorryaboutyourOPZ).
- Original Kino / Klak / MidiJack shaders and wiring architecture by [Keijiro Takahashi](https://github.com/keijiro).
