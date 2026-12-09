#!/usr/bin/env node
/**
 * Antigravity PreInvocation hook for `/bwrap` slash commands.
 *
 * Intercepts `/bwrap ...` on invocationNum === 0, updates per-conversation
 * state, renders markdown directly to the user via `metadata.user_markdown`,
 * and terminates the turn without spending a model call.
 */
import process from 'node:process'
import {
  buildBwrapArgs,
  doctorChecks,
  formatRun,
  parseRun,
  resolveBwrap,
  resolveWorkspace,
  runBwrap,
} from '../lib/bwrap.mjs'
import { loadState, saveState } from '../lib/state.mjs'

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

function reply(markdown) {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: markdown,
        },
      },
    ],
    terminationBehavior: 'terminate',
  }
}

function statusMarkdown(payload, state) {
  let bwrapLine
  try {
    const info = resolveBwrap()
    bwrapLine = `\`${info.version}\` (\`${info.path}\`)`
  } catch (error) {
    bwrapLine = `unavailable: ${error.message}`
  }
  const ws = resolveWorkspace(payload)
  const mode = !state.enabled
    ? 'off (unconfined)'
    : state.readOnly
      ? 'on (read-only workspace, fresh bwrap per command)'
      : 'on (workspace-write, fresh bwrap per command)'

  return [
    '### `/bwrap` status',
    `- **bwrap**: ${bwrapLine}`,
    `- **run_command jail**: ${mode}`,
    `- **network**: ${state.network ? 'on (`--share-net`)' : 'off (`--unshare-all`)'}`,
    `- **workspace**: ${ws ? `\`${ws}\`` : 'none / protected (will deny until a project workspace is active or `/bwrap off`)'}`,
    '- **commands**: `/bwrap on | off | read-only | net on|off | run [--net] [--ro] <cmd> | doctor | help`',
  ].join('\n')
}

export async function handlePreInvocation(payload) {
  // Protojson omits zero-valued int32 fields, so invocationNum === 0 arrives as undefined.
  if ((payload?.invocationNum ?? 0) !== 0) return {}
  const input = String(payload?.lastUserInput ?? '').trim()
  if (!/^\/bwrap(?:\s|$)/i.test(input)) return {}

  const restRaw = input.replace(/^\/bwrap\b/i, '').trim()
  const state = loadState(payload)

  if (restRaw.length === 0) return reply(statusMarkdown(payload, state))

  const [verbRaw, ...rest] = restRaw.split(/\s+/)
  const verb = verbRaw.toLowerCase()

  switch (verb) {
    case 'status':
      return reply(statusMarkdown(payload, state))

    case 'on':
    case 'workspace':
    case 'workspace-write':
      state.enabled = true
      state.readOnly = false
      saveState(payload, state)
      return reply('`bwrap`: **on** (`workspace-write`, fresh bubblewrap jail per `run_command`).')

    case 'off':
    case 'none':
    case 'full':
      state.enabled = false
      state.readOnly = false
      saveState(payload, state)
      return reply('`bwrap`: **off** (`run_command` passes through unconfined).')

    case 'read-only':
    case 'readonly':
    case 'ro':
      state.enabled = true
      state.readOnly = true
      saveState(payload, state)
      return reply('`bwrap`: **on** (`read-only` workspace, fresh bubblewrap jail per `run_command`).')

    case 'net': {
      const val = (rest[0] ?? '').toLowerCase()
      if (val !== 'on' && val !== 'off') {
        return reply('Usage: `/bwrap net on|off`')
      }
      state.network = val === 'on'
      saveState(payload, state)
      return reply(`\`bwrap\`: network **${val}**${state.network ? ' (`--share-net`)' : ' (`--unshare-all`)'}.`)
    }

    case 'doctor': {
      const rows = doctorChecks().map(r => `- ${r.ok ? 'OK' : 'FAIL'} **${r.label}**: ${r.detail}`)
      return reply(['### `/bwrap doctor`', ...rows].join('\n'))
    }

    case 'run': {
      const { command, network, readOnly } = parseRun(restRaw)
      if (!command) return reply('Usage: `/bwrap run [--net] [--ro] <command>`')
      const workspace = resolveWorkspace(payload)
      if (!workspace) {
        return reply('`bwrap run`: no safe project workspace active (refusing `$HOME` or protected root).')
      }
      try {
        const info = resolveBwrap()
        const args = buildBwrapArgs({
          workspace,
          network: network ?? state.network,
          readOnly: readOnly || state.readOnly,
          command,
        })
        const result = await runBwrap({ bwrapPath: info.path, args })
        return reply(`\`\`\`text\n${formatRun(result)}\n\`\`\``)
      } catch (error) {
        return reply(`\`bwrap run\` error: ${error.message}`)
      }
    }

    case 'help':
      return reply([
        '### `/bwrap` commands',
        '- `/bwrap` or `/bwrap status` — show jail state, binary, network, workspace',
        '- `/bwrap on` — jail every `run_command` (writable workspace)',
        '- `/bwrap read-only` (`ro`) — jail every `run_command` (read-only workspace)',
        '- `/bwrap off` — disable `run_command` jailing for this conversation',
        '- `/bwrap net on|off` — allow or block network inside jailed commands',
        '- `/bwrap run [--net] [--ro] <command>` — run one command directly in `bwrap`',
        '- `/bwrap doctor` — check host `bwrap`, userns, overlayfs, DNS, probe',
      ].join('\n'))

    default:
      return reply(`\`bwrap\`: unknown subcommand \`${verbRaw}\` (try \`/bwrap help\`).`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const raw = await readStdin()
  const payload = raw.trim() ? JSON.parse(raw) : {}
  const result = await handlePreInvocation(payload)
  process.stdout.write(JSON.stringify(result) + '\n')
}
