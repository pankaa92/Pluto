# PLUTO Local Desktop Agent (v2.0.0)

Run this zero-dependency companion daemon on your laptop so **PLUTO** can work smoothly outside browser sandbox limits with real safety controls:

- Open real browser tabs and website searches directly in Chrome, Edge, Safari, Firefox, or your default OS browser
- Launch allowlisted laptop applications (VS Code, Notes, Calculator, Finder/Explorer, Spotify, Terminal)
- Capture real-time laptop screen snapshots for PLUTO Vision inspection
- **Approval-gated Mouse & Keyboard Control** (`gui_click`, `gui_move`, `gui_type`, `gui_hotkey`, `gui_scroll`) — every input action requires explicit user approval first
- **Global `Escape`×2 Kill Switch & Mouse-Movement Takeover** — press `Esc` twice (or move your mouse while PLUTO is controlling the cursor) to instantly pause all automation
- **Click-Through Screen Highlight Overlay** — PLUTO can highlight exact buttons/regions on your screen with a floating glowing label while talking you through them
- Optional Playwright Chromium automation when `playwright` is installed

## Quick Start (Node.js 18+)

```bash
node pluto-agent.mjs
```

Copy the **Pairing Token** printed in your terminal, open **PLUTO → Computer Control**, paste the token, and click **Pair Laptop**.

### OS Permissions Note
- **macOS**: Grant *Screen Recording* (for screen capture) and *Accessibility* (for mouse/keyboard control and global `Esc`×2 monitoring) to Terminal in *System Settings → Privacy & Security*.
- **Windows**: Works natively via PowerShell/WinForms with no extra packages.
- **Linux**: Uses `xdotool` (for mouse/keyboard control) and `grim`/`scrot`/`import` (for screen capture).
