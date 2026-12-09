/**
 * Per-conversation state storage for the Antigravity `bwrap` plugin.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { DEFAULT_STATE_DIR } from './bwrap.mjs'

export const DEFAULT_STATE = Object.freeze({
  enabled: true,
  readOnly: false,
  network: false,
})

function sanitizeId(value) {
  return String(value || 'default').replace(/[^a-zA-Z0-9._-]/g, '_')
}

export function stateFilePath(payload) {
  const id = sanitizeId(payload?.conversationId)
  if (process.env.PLUGIN_DATA) {
    return join(process.env.PLUGIN_DATA, 'sessions', `${id}.json`)
  }
  if (typeof payload?.artifactDirectoryPath === 'string' && payload.artifactDirectoryPath.length > 0) {
    return join(payload.artifactDirectoryPath, 'scratch', '.bwrap_state.json')
  }
  return join(DEFAULT_STATE_DIR, 'agy-sessions', `${id}.json`)
}

export function loadState(payload) {
  const path = stateFilePath(payload)
  if (!existsSync(path)) return { ...DEFAULT_STATE }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_STATE.enabled,
      readOnly: typeof parsed.readOnly === 'boolean' ? parsed.readOnly : DEFAULT_STATE.readOnly,
      network: typeof parsed.network === 'boolean' ? parsed.network : DEFAULT_STATE.network,
    }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

export function saveState(payload, state) {
  const path = stateFilePath(payload)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({
    enabled: Boolean(state.enabled),
    readOnly: Boolean(state.readOnly),
    network: Boolean(state.network),
  }, null, 2) + '\n')
  return path
}
