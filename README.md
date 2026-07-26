# CoreConvert

iPhone file converter — HEIC/MOV/M4V to JPG/PNG/MP4 and more.
100% in-browser. No uploads. No server.

## Quick Start

1. Unzip the folder
2. Serve the files with any static server:
   - **VS Code**: install "Live Server" extension → right-click index.html → Open with Live Server
   - **Python**: `python3 -m http.server 8080`
   - **Node**: `npx serve .`
3. Open `http://localhost:8080` in Chrome or Edge

> ⚠️ Do NOT open index.html directly as a file:// URL — FFmpeg.wasm
> requires an HTTP server to load correctly.

## Deployment

### Netlify (recommended — easiest)
1. Drag the folder into netlify.com/drop
2. Done. coi-serviceworker.js handles all required headers automatically.

### GitHub Pages
1. Push folder to a repo
2. Enable Pages in repo Settings → Pages
3. coi-serviceworker.js handles SharedArrayBuffer automatically.

### Apache / Nginx
Add these response headers for FFmpeg.wasm to work: