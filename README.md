# LumaPrism Studio — Universal Projection Mapping

Cross-platform glassmorphic projection mapping application designed for **PC, Laptop, Android phones, iPhones (iOS)**, and **any projector** (HDMI, DisplayPort, USB-C, VGA, AirPlay, Chromecast, Miracast, or Wireless LAN Host).

## Quick Start

### Windows
Double-click **`Launch Studio.bat`** (or run `node server.js` in this folder), then open `http://localhost:3180`.

### macOS / Linux
Run `./start.sh` (or `node server.js`), then open `http://localhost:3180`.

> **Offline / Standalone:** Opening `index.html` directly in any browser also works immediately for single-device mapping and projection. Running `node server.js` unlocks **Wireless iPhone/Android Remote Control**, **QR pairing**, **Dual-Window Sync**, **LAN video/image relay**, and **PWA Install**.

## Connecting to Any Projector

1. **Dual-Display Mode (PC / Laptop + HDMI/USB-C/VGA Projector):**
   - Click **Projector Window** in the top bar (opens `projector.html`).
   - Drag the Projector Window onto your extended projector display and click **Fullscreen Projector** (or double-click).
   - Adjust corners in the main Studio window — changes update live at 60fps.
2. **Single-Device Fullscreen Mode (iPhone, Android, or Mirroring via AirPlay / Chromecast / Cable):**
   - Connect your phone or laptop to the projector (USB-C to HDMI, Lightning to HDMI, AirPlay, Smart View, or Cast).
   - Tap **Project Here** for pure borderless black projection output (double-tap or press `Esc` to return).
3. **Wireless Phone Remote (iPhone / Android -> PC / Laptop Projector):**
   - Start `node server.js` on the PC/Laptop connected to the projector and open `projector.html` fullscreen on the projector.
   - Click **Phone Remote** on the Studio toolbar and scan the QR code with your iPhone or Android camera on the same Wi-Fi network.
   - Walk right up to the wall, sculpture, or stage and drag corners with the touch magnifier loupe!

## Features

- **Glassmorphic Dark-Room Studio UI** tailored for desktop & mobile touchscreens (with bottom sheets and precision touch magnifier loupe).
- **True Analytical Perspective Homography (Quad)** + **Bicubic Catmull-Rom Curved Mesh (`3×3`, `4×4`, `5×5`)** + **Triangles**, **Perspective Circles**, and **Blackout Occlusion Masks**.
- **Built-In GPU Visual Generators** (Prism Aurora, Edge Scanner, Neon Grid, Cyber Voronoi, Liquid Plasma, Starfield Sparks, Audio Rings, Live Signage/Clock `{TIME}`).
- **Local Video, Image, Live Camera & Screen Share** support with IndexedDB persistence and LAN media relay.
- **Universal Projector Calibration**: `16:9`, `16:10`, `4:3`, `9:16`, `Fill`, Alignment Grid, Focus Checkerboard, Ceiling Mount (Flip V), Rear Projection (Flip H), Overscan, RGB Gain, Soft Edge Feathering, and Cues.
