# Printer Watch

A web page for your FlashForge Adventurer 5M Pro. It lets you:

- watch the printer's camera live
- see progress, layer, time left, and nozzle, bed and chamber temperatures
- pause, resume or cancel a print
- turn the printer light on or off
- send a new file and print it, queue it, or just save it on the printer
- start any file already on the printer, or switch from the current print to another one
- line up a queue of prints, then start the next one once you've cleared the bed

## Why it runs on your computer

The printer only talks to devices on your home Wi-Fi, so a website on the internet
(like kostabm.github.io) can't reach it. This small app runs on a computer at
home, talks to the printer, and shows the page to any phone, tablet or laptop on
the same Wi-Fi.

## Setup (one time)

1. **Install Node.js** (version 18 or newer) from https://nodejs.org. Pick the "LTS" download.
2. **Download this folder** (`printer`) onto a computer on the same Wi-Fi as the printer.
3. **Get three things from the printer's touchscreen:**
   - **IP address:** tap Settings, then the Wi-Fi/network icon. It looks like `192.168.1.50`.
   - **Check code:** on that same network screen, turn on **LAN only mode**
     ("Only LAN"). The printer then shows an 8-digit check code.
   - **Serial number:** Settings, then About (the "i" icon). It starts with `SN`.
4. **Make your config:** copy `config.example.json` to a new file called `config.json`
   in the same folder, and put your three values in it.
   You can also set `"password"` so other people on your Wi-Fi need a password to
   control the printer. When the browser asks, leave the username blank or type anything.

## Starting it

- **Windows:** double-click `start-windows.bat`
- **Mac:** double-click `start-mac.command` (the first time, right-click it and choose Open)
- **Anything else:** open a terminal in this folder and run `node server.js`

The window prints the address to open, for example:

```
On this computer:   http://localhost:3000
On your phone/other: http://192.168.1.23:3000
```

Open the second one on your phone to watch from anywhere in the house. Keep the
window open while you use it.

## Watching when you're away from home

The page only works on your home Wi-Fi. To check on prints from somewhere else, install
Tailscale (free) on the computer running this app and on your phone. Then open
`http://<the computer's Tailscale name>:3000` on your phone. Set a `password` first.

## If something doesn't work

- **"Can't reach the printer":** check the IP address. It can change after the router
  restarts, so you can give the printer a fixed IP in your router's settings.
- **"bad check code" or similar:** LAN only mode must be on, and the check code and
  serial number must match what the printer shows.
- **No camera:** make sure the camera is turned on in the printer's settings. You can also
  try opening `http://<printer IP>:8080/?action=stream` in a browser. If your printer
  uses a different camera address, add `"cameraUrl": "..."` to `config.json`.
- **Queue:** a print never starts on its own. The printer can't clear its own bed, so you
  press "Start next" after you've taken the last print off.
