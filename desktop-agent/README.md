# PLUTO Local Desktop Agent

Run this companion service on your laptop so **PLUTO** can bypass browser sandbox limits safely and perform real local actions:

- Open real browser tabs and website searches directly in Chrome, Edge, Safari, Firefox, or your default OS browser
- Launch allowlisted laptop applications (VS Code, Notes, Calculator, Finder/Explorer, Spotify, Terminal)
- Capture real-time laptop screen snapshots for PLUTO Vision inspection
- Optional Playwright Chromium automation when `playwright` is installed

## Quick Start (Node.js 18+)

```bash
node pluto-agent.mjs
```

Copy the **Pairing Token** printed in your terminal, open **PLUTO → Computer Control (or Devices)**, paste the token, and click **Pair Laptop**.
