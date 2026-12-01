# A350 Simulator

A low-resolution, retro-styled browser flight simulator for the Airbus A350 — visually inspired by early-2000s stand-alone Microsoft Flight Simulator titles (FS98/FS2000 era: low-poly terrain and buildings, simply textured). Real building and runway data for Frankfurt Airport (EDDF), pulled from open map data. Free-roam flying plus simple missions. One hand-drawn 2D cockpit panel with agent-built instrument logic behind it.

**Play it:** https://lieponis.github.io/A350-Simulator/ (live once the first build finishes — see section 1)

This project is built the same way as Lazy Flight: a lead chat plans the work and writes self-contained instructions, separate "agent" chat sessions do focused chunks of building, and the results get pushed here.

Words you will see: **GitHub** stores the project files online. **GitHub Desktop** is the program on your computer that sends your changes to GitHub ("commit" = save a change, "push" = send it). **GitHub Actions** builds the simulator and publishes it on **GitHub Pages** (the free website). **Node.js** runs the build tools on your computer. **Terminal** is a text window where you type commands.

---

## 1. Publish a change (no terminal needed)

The site updates by itself every time a change reaches GitHub.

1. Put the changed files into your `A350-Simulator` folder (replace the old ones).
2. Open **GitHub Desktop**. The changed files are listed on the left.
3. Type a short summary at the bottom left (for example "Milestone 1: scene bootstrap") and click **Commit to main**.
4. Click **Push origin** at the top.
5. On https://github.com/Lieponis/A350-Simulator click the **Actions** tab. Wait for the newest run to show a **green tick** (about 1 minute). A **red cross** means something failed — paste the error into your next agent session and ask it to fix it.
6. Open https://lieponis.github.io/A350-Simulator/ and refresh with Ctrl+Shift+R (Cmd+Shift+R on Mac).

## 2. Run it on your own computer (optional)

You do not need this to publish. It is useful for seeing a milestone immediately, without waiting for the live link.

1. Install **Node.js** (the "LTS" button) from https://nodejs.org. Restart your computer if asked.
2. Open **VS Code** (or any editor), click **File > Open Folder** and choose the `A350-Simulator` folder.
3. Click **Terminal > New Terminal**.
4. Type `npm install` and press Enter (first time only, a minute or two).
5. Type `npm run dev` and press Enter. Hold Ctrl (Cmd on Mac) and click the link it prints. To stop: click the terminal and press Ctrl+C.

## 3. Project scope (v1, locked)

- Location: Frankfurt Airport (EDDF) and real surrounding city buildings. One location only for v1.
- Visual style: early-2000s MS Flight Sim look — low-poly, simply textured.
- Camera: free/orbit exterior view around the aircraft in flight.
- Day/night lighting cycle: in scope. Weather: not in v1.
- Cockpit: one 2D panel, hand-drawn by Andy; agents only build the instrument logic that reads from the flight model.
- Navigation aids in v1: only real-life visual approach aids (PAPI glide-slope lights, ILS approach/runway lighting) as positioned light objects in the 3D world. No electronic nav instruments yet.
- Gameplay: free flight, plus simple route/delivery and takeoff/landing "lesson" missions.
- Flight model: arcade-style, believable feel — not a systems-accurate study sim.
- Platform: standalone in-browser, no backend/server unless something genuinely requires one.

Renderer: Three.js (WebGL). World data: OpenStreetMap (Overpass API) for buildings, OurAirports/OSM aeroway tags for EDDF's runway/taxiway/gate layout.

## 4. Status

**Milestone 1 — scene bootstrap:** done. Flat textured ground plane, a box-mesh placeholder standing in for the A350, sunlight with shadows, and a free orbit camera. Proved the Three.js/Vite pipeline works end to end.

**Milestone 2 — real runway layout:** done. The placeholder grey "hint" stripe is now Frankfurt's real runway layout — three parallel east-west runways (07L/25R, 07C/25C, 07R/25L) plus the north-south runway (18/36) — correctly positioned, sized and oriented using real coordinates. Taxiways are wired up in code but need a live fetch from OpenStreetMap to populate (see below); they render automatically once that data is present. Still no buildings and nothing flies yet — later milestones.

Where the runway data comes from: `npm run fetch:eddf` (also run automatically by GitHub Actions on every push, since that runner has normal internet access) queries OpenStreetMap's Overpass API for EDDF's real runway/taxiway/apron shapes and bakes them into `src/data/eddf-aeroways.json`. If Overpass can't be reached when that command runs, it falls back to a small set of hard-coded real runway coordinates (from the OurAirports open database) so the build never breaks — but that fallback has no taxiways. Run `npm run fetch:eddf` yourself (with a normal internet connection) any time to refresh this file, including to pick up taxiways once Overpass is reachable.
