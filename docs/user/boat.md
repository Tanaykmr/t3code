# Boat machines

Boat machines are throwaway cloud computers from [Boat](https://boat.dev) that run their own copy of
T3 Code. Create one when you want agents working somewhere other than your own computer, then stop
or delete it when you are done. You pay Boat per second while a machine runs.

## Set up

1. In Boat, create a scoped API key that can create, read, run commands on, host ports for, stop,
   resume and delete its own sandboxes (the `ci` preset covers this). Use a wallet that keeps stopped
   disks; T3 Code refuses to create machines when Boat reports zero data retention.
2. In T3 Code, open **Settings → Environments → Boat machines** on the server that should own the
   machines and paste the key. Enter it on that machine, over HTTPS or over T3 Connect; plain HTTP
   from another device is refused. The key never leaves that server, and it is never shown again.

## Create and connect

Choose **Add environment → Boat**, give the machine a name, pick a size and a stop deadline, and
choose **Create machine**. The row under **Boat machines** shows progress: Boat allocates the machine,
then T3 Code installs and starts itself there, which takes a few minutes.

The device that pressed Create connects on its own once the machine is running, as long as it stays
open. Any other device, or the same one later, uses **Connect** on the machine's row. The new
environment then shows up in the environment picker, so you can open or clone a project on it and
start threads as usual. Each device connects separately; a code that is never used expires after
five minutes.

## Stop, resume and delete

- **Stop** saves the disk and ends billing for machine time. Running agents and terminals on it are
  interrupted. Boat also stops the machine by itself at the deadline you picked.
- **Resume** starts the same machine again with your projects, threads and files, and devices that
  were connected reconnect.
- **Delete** permanently erases the machine and everything on it.

## Things to know

- The machine's address is a public Boat URL. Only connected devices can use it, but anyone can see
  that a T3 Code server answers there.
- Agents on the machine need their own sign-in. Open a terminal on the machine in T3 Code and sign in
  to Claude, Codex or another provider there.
- If T3 Code cannot start on a new machine, the row shows **Needs attention** and the machine is
  stopped so it does not keep billing. Delete it and try again.
