#!/usr/bin/env node
/**
 * Antigravity PreToolUse hook for `run_command`.
 *
 * When the conversation's bwrap jail is enabled, rewrites `CommandLine` via
 * `overwrite` so every command runs inside a fresh bubblewrap namespace.
 */
import process from 'node:process'
import { buildBwrapCommandLine, resolveBwrap, resolveWorkspace, shellQuote } from '../lib/bwrap.mjs'
import { loadState } from '../lib/state.mjs'

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

export function handlePreToolUse(payload) {
  if (payload?.toolCall?.name !== 'run_command') return { decision: 'allow' }
  const state = loadState(payload)
  if (!state.enabled) return { decision: 'ask' }

  const cmd = payload?.toolCall?.args?.CommandLine
  if (typeof cmd !== 'string' || cmd.trim().length === 0) return { decision: 'ask' }

  // Idempotency guard: do not double-wrap an already-jailed command line.
  try {
    const bwrap = resolveBwrap()
    if (cmd.startsWith(`${shellQuote(bwrap.path)} '--unshare-all'`)) return { decision: 'allow' }
  } catch (error) {
    return {
      decision: 'deny',
      reason: `bwrap jail is enabled, but ${error.message}. Install bubblewrap or run /bwrap off.`,
    }
  }

  const workspace = resolveWorkspace(payload)
  if (!workspace) {
    return {
      decision: 'deny',
      reason: 'bwrap jail refuses to mount $HOME or a protected root directory. Open a project workspace or run /bwrap off.',
    }
  }

  try {
    const wrapped = buildBwrapCommandLine({
      workspace,
      network: state.network,
      readOnly: state.readOnly,
      command: cmd,
    })
    return {
      decision: 'allow',
      overwrite: {
        CommandLine: wrapped,
      },
    }
  } catch (error) {
    return {
      decision: 'deny',
      reason: `bwrap jail failed to wrap command: ${error.message}`,
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const raw = await readStdin()
  const payload = raw.trim() ? JSON.parse(raw) : {}
  process.stdout.write(JSON.stringify(handlePreToolUse(payload)) + '\n')
}
