# Talos: run my fork on Mac, iPhone and VPS

A plain step-by-step guide for running this fork (Tanaykmr/t3code) on my own devices.

**The big picture:** the VPS is the kitchen where the agents cook. The Mac app and the iPhone app are windows you look through. Tailscale is a private hallway that joins all three, so nothing has to be open to the internet.

For upstream build and connection details, see:

- [docs/operations/00_development.md](./operations/00_development.md) (Mac build)
- [apps/mobile/README.md](../apps/mobile/README.md) (iPhone build)
- [docs/user/remote-access.md](./user/remote-access.md) (Tailscale and pairing)

---

## 0. What you need first

On the **Mac**:

1. **macOS Tahoe 26 and Xcode 27** with the iOS 27 SDK. Open Xcode once, then run `sudo xcodebuild -license accept` and `sudo xcodebuild -runFirstLaunch`. Run `xcodebuild -version` to check that the full Xcode installation is selected.
2. **Rust** (DMG only): `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`. Install [Homebrew](https://brew.sh/) and run `brew install cocoapods` for the iPhone build.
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

This opens **T3 Code (Dev)** from source. It uses `~/.t3/dev` by default (or the worktree's own `.t3`), not the official app's `~/.t3/userdata`. It is separate from both installed apps.

### Keep-it way (a real app you install)

```sh
T3CODE_NATIVE_BRAND=talos vp run dist:desktop:dmg:arm64
```

Use `dist:desktop:dmg:x64` on an Intel Mac. Open `release/Talos-*.dmg` and drag **Talos.app** to Applications. This local build does not need a paid Apple developer account and has no update feed.

Keep `T3CODE_NATIVE_BRAND=talos` in the command. Without it, the DMG still builds T3 Code and may replace the official app.

---

## 4. Build the iPhone app (with Xcode)

The iPhone app has native parts, so **Expo Go does not work**. You build it on the Mac with the phone plugged in by cable.

1. Plug in the iPhone. Unlock it and tap **Trust this computer**.
2. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode** (it asks to restart).
3. In Xcode, go to **Settings → Accounts** and add your Apple ID. If you don't have an **Apple Development** certificate, create one under **Manage Certificates** for your Personal Team. No project or target needs to be opened. The 10-character Team ID is the `OU` in that certificate's subject. If you have one development certificate, print it with:

   ```sh
   security find-certificate -c 'Apple Development' -p | openssl x509 -noout -subject -nameopt RFC2253
   ```

   If you have multiple certificates, inspect the one for your Personal Team in Keychain Access instead.

4. Run `xcrun xctrace list devices` and copy your physical iPhone's UDID from the **Devices** section, not a simulator identifier.
5. From the repo root, replace the two values below and build and install the standalone app:

   ```sh
   cd apps/mobile
   T3CODE_IOS_TEAM_ID=YOURTEAMID T3CODE_MOBILE_UPDATES_ENABLED=0 vp run ios:talos YOUR_IPHONE_UDID
   ```

6. The first time it opens, the iPhone may say the developer isn't trusted. Go to **Settings → General → VPN & Device Management**, tap your Apple ID, then **Trust**.

The command uses `com.tanaykmr.talos` by default. If Apple says that ID isn't available to your team, set `T3CODE_IOS_BUNDLE_ID` to your own reverse-DNS ID on the same command. Use the same ID every time to update the installed app rather than creating a new one. The command works with a paid team's ID too, but still builds the Personal Team configuration; the upstream `ios:release` command is for T3's own identity.

This build has no push notifications, widgets, share extension or Sign in with Apple, and cannot receive T3's Expo updates. Personal Team provisioning expires after **7 days**; repeat step 5 to keep using the app.

---

## 5. Build the server on the VPS

The VPS already has this fork at `/home/cto/t3code`. SSH in, then:

```sh
cd /home/cto/t3code
git pull origin main
vp i
vp run --filter t3 build
```

This builds the server into `apps/server/dist/bin.mjs`. Below, that file is your `t3` command for the fork. To save typing, add a shortcut to `~/.bashrc`:

```sh
alias tk='node /home/cto/t3code/apps/server/dist/bin.mjs'
```

Then `source ~/.bashrc`.

---

## 6. Start the fork's server without clashing with real T3

The real T3 on lily runs as the `t3code.service` user service at `127.0.0.1:3773`, uses `~/.t3`, and is reachable through T3 Connect (`cloudflared`), not Tailscale. Install and sign in to Tailscale on lily before running the fork command below.

So give the fork its **own data folder, own port and own Tailscale port**:

```sh
T3CODE_TELEMETRY_ENABLED=false tk serve \
  --base-dir ~/.tk-code \
  --port 3873 \
  --no-browser \
  --tailscale-serve \
  --tailscale-serve-port 8443
```

Like two shops in one building: different door numbers, different storerooms.

If Tailscale says this user isn't its operator, run once:

```sh
sudo tailscale set --operator=$USER
```

Never run the server as `root`.

Never run `tk up` or `tk service` (or the fork's `t3 up` / `t3 service`) on lily: they use the official app's `t3code.service` unit name. To keep the foreground fork server running after logout, use `tmux` or `screen`.

---

## 7. Pair the Mac and iPhone with the VPS

In a **second** terminal on the VPS:

```sh
tk pair --base-dir ~/.tk-code --tailscale --tailscale-serve-port 8443
```

It prints a **QR code** and a **pairing link**. Treat both like passwords. Don't screenshot or paste them anywhere public.

- **Mac:** paste the pairing link into **Settings → Environments** in Talos. Clicking a `t3code://` link is still handled by the official app, not Talos.
- **iPhone:** in the app, add an environment and scan the QR code.

Then pick the VPS environment in each app. Run `tk pair ...` again for each new device; each link works once.

Paired devices stay signed in while you use them. If one sits unused for 30 days, pair it again.

### Why not T3 Connect?

T3 Connect is the official "link my devices" service. In a fresh clone it is **off**. Turning it on means either copying `.env.example` to `.env` (which points your build at the real T3 sign-in and relay servers) or running your own. Tailscale does the same job privately, so it's the simpler choice here.

---

## 8. What stays separate

|                                               | Official T3 Code                                           | Talos                                                           |
| --------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------- |
| Mac app and bundle ID                         | T3 Code (Beta), `com.t3tools.t3code`                       | Talos, `com.tanaykmr.talos`                                     |
| Mac state, Electron profile and Keychain name | `~/.t3/userdata`, `t3code-v2`, `T3 Code Beta Safe Storage` | `~/.talos/userdata`, `talos`, `Talos Safe Storage`              |
| Mac CLI                                       | Official `t3` on PATH                                      | `~/.talos/bin/t3`; Talos does not install a shared `t3` on PATH |
| iPhone app and default bundle ID              | T3 Code, `com.t3tools.t3code`                              | Talos, `com.tanaykmr.talos`                                     |
| iPhone signing team                           | T3's team                                                  | Your `T3CODE_IOS_TEAM_ID`                                       |
| OS pairing links                              | `t3code://`                                                | `talos://` on iPhone; paste the server pairing link on Mac      |

Talos keeps its own local backend state and picks another available port if the default is busy. On Mac the internal Electron origin is still `t3code://app`, but Talos does not register that scheme with macOS. Browser-based Clerk callback sign-in is not supported in local Talos builds; use direct pairing instead.

Talos disables usage analytics for its Mac backend and turns off native diagnostics uploads on iPhone. A separately hosted server still controls its own analytics; use `T3CODE_TELEMETRY_ENABLED=false` as in step 6.

These commands are for personal builds. The icons still belong to T3. Before distributing a build, see [TRADEMARK.md](../TRADEMARK.md) and replace the protected branding.

---

## Quick cheat sheet

| I want to...            | Run                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Get the code on the Mac | `git clone https://github.com/Tanaykmr/t3code.git tk-code && cd tk-code && vp i`                                                       |
| Try the Mac app         | `vp run dev:desktop`                                                                                                                   |
| Build a Mac DMG         | `T3CODE_NATIVE_BRAND=talos vp run dist:desktop:dmg:arm64`                                                                              |
| Put it on the iPhone    | `cd apps/mobile && T3CODE_IOS_TEAM_ID=YOURTEAMID T3CODE_MOBILE_UPDATES_ENABLED=0 vp run ios:talos YOUR_IPHONE_UDID`                    |
| Build the VPS server    | `cd /home/cto/t3code && git pull && vp i && vp run --filter t3 build`                                                                  |
| Start the VPS server    | `T3CODE_TELEMETRY_ENABLED=false tk serve --base-dir ~/.tk-code --port 3873 --no-browser --tailscale-serve --tailscale-serve-port 8443` |
| Pair a device           | `tk pair --base-dir ~/.tk-code --tailscale --tailscale-serve-port 8443`                                                                |
| Get new T3 changes      | `git fetch upstream && git merge upstream/main && git push origin main`                                                                |
