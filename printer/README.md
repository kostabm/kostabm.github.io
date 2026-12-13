# Printer Watch

A web page for your FlashForge Adventurer 5M Pro. It lets you:

- watch the printer's camera live
- see progress, layer, time left, and nozzle, bed and chamber temperatures
- pause, resume or cancel a print
- turn the printer light on or off
- send a new file and print it, queue it, or just save it on the printer
- start any file already on the printer, or switch from the current print to another one
- line up a queue of prints, then start the next one once you've cleared the bed
- see a history of your prints, each with a photo of the finished print and a timelapse
  you can play or save as a video
- see a chart of nozzle and bed temperatures
- change print speed, temperatures and fans while printing
- send friends a watch-only link (the 👀 Share button); "Make a new link" turns off the old one
- get an "almost done" alert a few minutes before a print finishes (you pick how many)
- get a notification on your phone when a print finishes, pauses by itself (like running
  out of filament), or hits an error. On iPhone: add Printer Watch to your Home Screen,
  open it from there, and tap **Alerts**.

## Why it runs on your computer

The printer only talks to devices on your home Wi-Fi, so a website on the internet
(like kostabm.github.io) can't reach it. This small app runs on a computer at
home, talks to the printer, and shows the page to any phone, tablet or laptop on
the same Wi-Fi.

## Setup on Windows (easiest)

1. Press the **Windows key**, type `powershell`, and press **Enter**.
2. Paste this and press **Enter**:

   ```
   irm https://raw.githubusercontent.com/kostabm/kostabm.github.io/main/printer/install.ps1 | iex
   ```

   It installs Node.js if needed (click **Yes** if Windows asks), downloads Printer Watch to
   your user folder (`PrinterWatch`), and starts it in the background.
3. A setup page opens in your browser. It finds the printer by itself. You type in:
   - the **check code**: on the printer tap the gear, the Wi-Fi tab, then Network Mode.
     It's the code under **Printer ID**.
   - a **password** you make up.
4. Click **Save and connect**. Printer Watch now starts by itself whenever the computer
   turns on. To change settings later, open http://localhost:3999 on that computer.

## Setup by hand (Mac or anything else)

1. Install Node.js (version 18 or newer) from https://nodejs.org.
2. Download this `printer` folder.
3. Run `node server.js` in it (on a Mac, double-click `start-mac.command`).
4. Open http://localhost:3999 and fill in the setup page.

The settings are saved in `config.json`. You can also write it by hand from `config.example.json`.

## Use it from anywhere (kostabm.github.io/printer)

Your phone can open **https://kostabm.github.io/printer/** from anywhere: school,
a friend's house, or mobile data. That page connects to the app on your home computer
through Tailscale Funnel, which gives the computer a private, secure web address.
Your phone does not need Tailscale.

1. **Set a password** on the setup page. Printer Watch won't run without one, and it locks
   someone out for 15 minutes after 8 wrong guesses.
2. **Install Tailscale on the home computer** from https://tailscale.com/download and sign in.
3. **Turn on Funnel.** Open a terminal (Windows: Command Prompt; Mac: Terminal) and run:

   ```
   "C:\Program Files\Tailscale\tailscale.exe" funnel --bg 3000
   ```

   The first time, it prints a link to turn Funnel on for your account. Open the link,
   approve, and run the command again. When it works, it prints your address, like
   `https://kosta-pc.tail1a2b3c.ts.net`. You only do this once, and it keeps working
   after a restart.
4. **On your phone**, open https://kostabm.github.io/printer/, type in that address and
   your password, and tap Open. Your phone remembers both.
5. **Add it to your home screen** so it opens like an app:
   - iPhone: tap Share, then Add to Home Screen.
   - Android: tap the ⋮ menu, then Add to Home screen.

The home computer has to stay on and awake, with the Printer Watch window open, for
the page to work. Turn off sleep while you're printing.

## If something doesn't work

- **"Can't reach the printer":** check the IP address. It can change after the router
  restarts, so you can give the printer a fixed IP in your router's settings.
- **"bad check code" or similar:** LAN only mode must be on, and the check code and
  serial number must match what the printer shows.
- **No camera:** make sure the camera is turned on in the printer's settings. You can also
  try opening `http://<printer IP>:8080/?action=stream` in a browser. If your printer
  uses a different camera address, add `"cameraUrl": "..."` to `config.json`.
- **Phone says "Can't reach your home computer":** check that the computer is awake,
  Printer Watch is running, and `tailscale funnel status` shows port 3000.
- **Forgot the address on your phone:** tap Sign out at the top of the page, then
  type it in again.
- **Queue:** a print never starts on its own. The printer can't clear its own bed, so you
  press "Start next" after you've taken the last print off.
