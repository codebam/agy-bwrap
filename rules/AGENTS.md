# Bubblewrap Sandbox (`bwrap` plugin)

When the `bwrap` plugin is active for this conversation, `run_command` calls are
automatically wrapped in a fresh `bwrap` jail:

- `$HOME` is a synthetic tmpfs (host credentials are inaccessible).
- Host toolchains (`/nix`, `/usr`, `/etc`) are read-only; only the active
  workspace is writable (or read-only in `/bwrap read-only` mode).
- Network access is disabled by default (`--unshare-all`).
- The user can toggle or inspect the jail with `/bwrap status`, `/bwrap on`,
  `/bwrap off`, `/bwrap read-only`, `/bwrap net on|off`, and `/bwrap doctor`.
- Do not attempt to bypass or escape the sandbox; if a command requires network
  or host access, ask the user to toggle `/bwrap net on` or `/bwrap off`.
