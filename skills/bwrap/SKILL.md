---
name: bwrap
description: >-
  Control the per-command bubblewrap (bwrap) sandbox for Antigravity run_command
  executions: status, on, off, read-only, net on|off, run, and doctor.
---

# `/bwrap` — Bubblewrap Sandbox Control

When the `bwrap` plugin is enabled, every `run_command` tool call is wrapped in
a fresh `bwrap` jail with:

- A synthetic tmpfs `$HOME` (host credentials like `~/.ssh`, `~/.aws`, `~/.gnupg` are never mounted)
- Read-only host toolchains (`/nix`, `/run/current-system`, `/usr`, `/etc`, with `/etc/ssh` masked)
- Isolated sandbox-owned caches under `~/.local/state/agent-sandbox`
- Network disabled by default (`--unshare-all`, no `--share-net`)
- Nested user namespaces disabled (`--disable-userns`)

## Commands

- `/bwrap` or `/bwrap status` — show `bwrap` binary, jail state, network mode, and workspace
- `/bwrap on` — enable writable-workspace jail for `run_command`
- `/bwrap read-only` (or `/bwrap ro`) — enable read-only-workspace jail for `run_command`
- `/bwrap off` — disable `run_command` jailing for this conversation
- `/bwrap net on|off` — allow or block network access inside jailed commands
- `/bwrap run [--net] [--ro] <command>` — run a single command inside `bwrap` directly
- `/bwrap doctor` — check host `bwrap`, userns, overlayfs, DNS, and functional probe
- `/bwrap help` — show command usage
