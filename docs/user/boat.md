# Boat machines

Boat machines are throwaway cloud computers from [Boat](https://boat.dev) that run their own copy of
Talos. Create one when you want agents working somewhere other than your own computer. It can
stop when idle and wake when you use it again. You pay Boat per second while a machine runs.

## Set up

1. In Boat, create a scoped API key that can create, read, run commands on, host ports for, stop,
   resume and delete its own sandboxes (the `ci` preset covers this). Use a wallet that keeps stopped
   disks; Talos refuses to create machines when Boat reports zero data retention.
2. In Talos, open **Settings → Environments → Boat machines** on the server that should own the
   machines and paste the key. Enter it on that machine, over HTTPS or over T3 Connect; plain HTTP
   from another device is refused. The key never leaves that server, and it is never shown again.

## Create and connect

On web and desktop, choose an existing machine under **Boat machines** in the draft’s **Run on**
picker, or choose **New Boat machine…**. Once the new machine connects, a draft without a project
moves to it. For a Git project with a remote, Talos helps you add the project to the machine first.
Your draft stays in place while the machine starts.

You can also create one from **Add environment → Boat** in Settings. Give the machine a name,
pick a size, an idle timeout and a hard stop deadline, and choose **Create machine**. Under
**Boat machines**, you can see when the machine is ready.

The device that pressed Create connects on its own once the machine is running, as long as it stays
open. On another device, choose the machine in the picker or use **Connect** in Settings. Once
connected, you can open or clone a project on it and start threads as usual. Each device connects
separately; a code that is never used expires after five minutes.

## Wake, stop and delete

- Selecting a paired Boat environment, opening a project or thread for work, sending a message, or
  starting a terminal wakes a stopped machine. Reading cached history on its own doesn't. While
  **Waking…** is shown, a send waits for the same guest to reconnect before going through.
- A Boat machine stops after 15 minutes of inactivity by default. Change the timeout or choose
  **Off** on its row, which also shows the last reported activity. An agent turn, an open terminal
  or browser session, or recent interaction from a connected device keeps it from stopping early.
  Close terminal and browser sessions you no longer need; leaving one open keeps the machine busy.
  A machine still running an older guest uses its hard deadline until it next resumes on an update.
- **Stop** saves the disk and ends billing for machine time. Manual Stop and Boat's hard deadline
  can interrupt running work. The deadline still applies even with idle stop set to **Off**.
- **Resume** starts the same machine again with your projects, threads and files, and devices that
  were connected reconnect.
- **Delete** permanently erases the machine and everything on it.

## Things to know

- The machine's address is a public Boat URL. Only connected devices can use it, but anyone can see
  that a Talos server answers there.
- Agents on the machine need their own sign-in. Open a terminal on the machine in Talos and sign in
  to Claude, Codex or another provider there.
- If Talos cannot start on a new machine, the row shows **Needs attention** and the machine is
  stopped so it does not keep billing. Delete it and try again.
