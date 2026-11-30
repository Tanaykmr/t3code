# TK Code: run my fork on Mac, iPhone and VPS

A plain step-by-step guide for running this fork (Tanaykmr/t3code) on my own devices.

**The big picture:** the VPS is the kitchen where the agents cook. The Mac app and the iPhone app are windows you look through. Tailscale is a private hallway that joins all three, so nothing has to be open to the internet.

Checked against this repo on 29 Nov 2026 (commit `41291be`). If a command fails later, the source of truth is:

- [docs/operations/00_development.md](./operations/00_development.md) (Mac build)
- [apps/mobile/README.md](../apps/mobile/README.md) (iPhone build)
- [docs/user/remote-access.md](./user/remote-access.md) (Tailscale and pairing)

---

## 0. What you need first

On the **Mac**:

1. **Xcode** from the App Store. Open it once and accept the license. Then run `xcode-select --install`.
2. **Rust** (only needed for the DMG build): `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`
3. **Vite+** (`vp`). It also brings the right Node version, so you don't install Node yourself:
   ```sh
   curl -fsSL https://vite.plus | bash
   ```
   Open a new terminal after this so `vp` is on your PATH.
4. **GitHub CLI** (optional but handy): `brew install gh`, then `gh auth login`.
5. **Tailscale** app from the Mac App Store. Sign in.

On the **iPhone**:

6. **Tailscale** app from the App Store. Sign in with the same account.

On the **VPS**:

7. **Tailscale**, signed in to the same account (`tailscale status` should list your Mac and iPhone).
8. **Vite+** (same `curl -fsSL https://vite.plus | bash` command).
9. At least one agent CLI the server can drive, like **Claude Code** (`claude`) or Codex. Check with `command -v claude codex`.

In the **Tailscale admin page** (login.tailscale.com, DNS tab):

10. Turn on **MagicDNS** and **HTTPS Certificates**. Without these, `--tailscale-serve` refuses to start.

---

## 1. Clone the fork on the Mac

```sh
cd ~/code          # or wherever you keep repos
git clone https://github.com/Tanaykmr/t3code.git tk-code
cd tk-code
git remote add upstream https://github.com/pingdotgg/t3code.git
```

Now `origin` is your fork and `upstream` is the real T3. To pull in new T3 changes later:

```sh
git fetch upstream
git merge upstream/main
git push origin main
```

---

## 2. Install the project's packages

From the repo folder:

```sh
vp i
```

Think of this as filling the toolbox. It can take a few minutes the first time.

---

## 3. Run the desktop app on the Mac

### Quick way (for trying it out)

```sh
vp run dev:desktop
```

This opens a dev copy of the app. It keeps its data in `~/.t3/dev`, so it does **not** touch your real T3 Code's data. It is safe to run next to the real app.

### Keep-it way (a real app you install)

```sh
vp run dist:desktop:dmg:arm64
```

The `.dmg` lands in the `release/` folder.

**Careful:** until you do the rename in step 8, this DMG uses the same app ID (`com.t3tools.t3code`) as the real T3 Code. Installing it would fight with the real app. So use the quick way until you rename.

---

## 4. Build the iPhone app (with Xcode)

The iPhone app has native parts, so **Expo Go does not work**. You build it on the Mac with the phone plugged in by cable.

1. Plug in the iPhone. Unlock it and tap **Trust this computer**.
2. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode** (it asks to restart).
3. In Xcode, go to **Settings → Accounts** and add your Apple ID.
4. In the terminal:

   ```sh
   cd apps/mobile
   ```

5. Build a standalone app that doesn't need the Mac running afterwards:

   **If you have a free Apple account (Personal Team):**

   ```sh
   T3CODE_IOS_PERSONAL_TEAM=1 \
   T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.tanaykmr.tkcode \
   vp run ios:release
   ```

   **If you have a paid Apple Developer account:**

   ```sh
   vp run ios:release
   ```

   (You'll likely need to set your own team and bundle ID in Xcode the first time.)

6. If it complains about CocoaPods, run `brew install cocoapods` and try again.
7. The first time it opens, the iPhone may say the developer isn't trusted. Go to **Settings → General → VPN & Device Management**, tap your Apple ID, then **Trust**.

**What the free account costs you:** no push notifications, no widgets, no share extension, no Sign in with Apple. Apple also makes the app **stop working after 7 days**, so you re-run step 5 each week. A paid account ($99/year) lasts a year and keeps those features.

---

## 5. Build the server on the VPS

The VPS already has this fork at `/home/cto/t3code`. SSH in, then:

```sh
cd /home/cto/t3code
git pull origin main
vp i
vp run build:desktop
```

This builds the server into `apps/server/dist/bin.mjs`. Below, that file is your `t3` command for the fork. To save typing, add a shortcut to `~/.bashrc`:

```sh
alias tk='node /home/cto/t3code/apps/server/dist/bin.mjs'
```

Then `source ~/.bashrc`.

---

## 6. Start the fork's server without clashing with real T3

The real T3 on the VPS uses:

- data folder `~/.t3`
- port `3773`
- Tailscale HTTPS port `443`

So give the fork its **own data folder, own port and own Tailscale port**:

```sh
tk serve \
  --base-dir ~/.tk-code \
  --port 3873 \
  --tailscale-serve \
  --tailscale-serve-port 8443
```

Like two shops in one building: different door numbers, different storerooms.

If Tailscale says this user isn't its operator, run once:

```sh
sudo tailscale set --operator=$USER
```

Never run the server as `root`.

To keep it running after you log out, run it inside `tmux` (or `screen`), or set up a systemd service later.

---

## 7. Pair the Mac and iPhone with the VPS

In a **second** terminal on the VPS:

```sh
tk pair --base-dir ~/.tk-code --tailscale --tailscale-serve-port 8443
```

It prints a **QR code** and a **pairing link**. Treat both like passwords. Don't screenshot or paste them anywhere public.

- **Mac:** open the pairing link. It opens in the desktop app (or add the environment in **Settings → Environments**).
- **iPhone:** in the app, add an environment and scan the QR code.

Then pick the VPS environment in each app. Run `tk pair ...` again for each new device; each link works once.

Paired devices stay signed in while you use them. If one sits unused for 30 days, pair it again.

### Why not T3 Connect?

T3 Connect is the official "link my devices" service. In a fresh clone it is **off**. Turning it on means either copying `.env.example` to `.env` (which points your build at the real T3 sign-in and relay servers) or running your own. Tailscale does the same job privately, so it's the simpler choice here.

---

## 8. Later: rename it to TK Code so it can sit next to real T3

Dev builds already install next to the real app as **"T3 Code Dev"**, with their own data. For a lasting **TK Code**, change these six things so nothing clashes:

| # | What | Where | Real T3 value | Example TK value |
| - | ---- | ----- | ------------- | ---------------- |
| 1 | App name | `productName` in `apps/desktop/package.json`, and `appName` in `apps/mobile/app.config.ts` | `T3 Code (Beta)` / `T3 Code` | `TK Code` |
| 2 | Desktop app ID | `DESKTOP_APP_ID` in `scripts/build-desktop-artifact.ts` | `com.t3tools.t3code` | `com.tanaykmr.tkcode` |
| 3 | iPhone bundle ID | `iosBundleIdentifier` in `apps/mobile/app.config.ts` (each variant) | `com.t3tools.t3code` | `com.tanaykmr.tkcode` |
| 4 | Link scheme | `t3code://` (`scheme` in `apps/mobile/app.config.ts`, plus the desktop's protocol handler) | `t3code` | `tkcode` |
| 5 | Data folder | `~/.t3` (see `apps/server/src/os-jank.ts`) | `~/.t3` | `~/.tk` |
| 6 | Default port | `DEFAULT_PORT` in `apps/server/src/config.ts` | `3773` | `3873` |

Search the repo for each old value before changing it (`rg 'com.t3tools.t3code'`, `rg 't3code://'`, `rg '\.t3'`), because they show up in more than one place. Do the rename on its own branch so pulling from upstream stays manageable.

Until then, the `--base-dir` and `--port` flags in step 6 already keep the VPS server separate.

---

## Quick cheat sheet

| I want to... | Run |
| ------------ | --- |
| Get the code on the Mac | `git clone https://github.com/Tanaykmr/t3code.git tk-code && cd tk-code && vp i` |
| Try the Mac app | `vp run dev:desktop` |
| Build a Mac DMG | `vp run dist:desktop:dmg:arm64` (after renaming) |
| Put it on the iPhone | `cd apps/mobile && T3CODE_IOS_PERSONAL_TEAM=1 T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.tanaykmr.tkcode vp run ios:release` |
| Build the VPS server | `cd /home/cto/t3code && git pull && vp i && vp run build:desktop` |
| Start the VPS server | `tk serve --base-dir ~/.tk-code --port 3873 --tailscale-serve --tailscale-serve-port 8443` |
| Pair a device | `tk pair --base-dir ~/.tk-code --tailscale --tailscale-serve-port 8443` |
| Get new T3 changes | `git fetch upstream && git merge upstream/main && git push origin main` |
