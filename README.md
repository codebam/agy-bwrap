# agy-bwrap

Bubblewrap (`bwrap`) sandbox plugin for Antigravity.

## What it does

- **`PreToolUse` hook (`run_command`)**: Automatically wraps every `run_command` call in a fresh `bwrap` namespace when enabled — synthetic tmpfs `$HOME`, read-only host toolchains (`/nix`, `/usr`, `/etc`, `/etc/ssh` masked), sandbox-owned caches (`~/.local/state/agent-sandbox`), and network disabled by default (`--unshare-all`).
- **`PreInvocation` hook (`/bwrap`)**: Handles `/bwrap` commands locally with zero model tokens:
  - `/bwrap` or `/bwrap status`
  - `/bwrap on` (workspace-write)
  - `/bwrap read-only` (`ro`)
  - `/bwrap off` (unconfined)
  - `/bwrap net on|off`
  - `/bwrap run [--net] [--ro] <command>`
  - `/bwrap doctor`
  - `/bwrap help`
- **Skill & Rule**: Bundles `skills/bwrap/SKILL.md` and `rules/AGENTS.md`.

## Install

Prerequisite: `bubblewrap` (`bwrap`) and `node` on `PATH`.

```bash
agy plugin install https://github.com/codebam/agy-bwrap
# or from a local clone:
git clone https://github.com/codebam/agy-bwrap.git
agy plugin install ./agy-bwrap
```

Or copy/symlink into `~/.gemini/config/plugins/bwrap`.

## License

MIT
