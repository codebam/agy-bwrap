/**
 * Bubblewrap profile builder, command-line wrapper, and diagnostics for
 * Antigravity (`agy-bwrap`).
 */
import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'
import process from 'node:process'

const GIB = 1024 ** 3
const MAX_TMP_BYTES = 4 * GIB
const MAX_HOME_BYTES = 2 * GIB

const PROTECTED_WORKSPACES = new Set([
  '/', '/nix', '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64',
  '/proc', '/sys', '/dev', '/tmp', '/run', '/var', '/boot', '/home',
])

const STATE_BINDS = [
  ['cache', '.cache'],
  ['npm', '.npm'],
  ['cargo', '.cargo'],
  ['go', 'go'],
  ['config', '.config'],
  ['data', '.local/share'],
]

export const DEFAULT_STATE_DIR = join(homedir(), '.local/state/agent-sandbox')

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function canonicalDir(value, label) {
  if (typeof value !== 'string' || value.length === 0 || !isAbsolute(value)) {
    throw new Error(`bwrap: ${label} must be an absolute path`)
  }
  let resolved
  try {
    resolved = realpathSync(value)
  } catch (error) {
    throw new Error(`bwrap: ${label} does not exist: ${value}`, { cause: error })
  }
  if (!statSync(resolved).isDirectory()) {
    throw new Error(`bwrap: ${label} is not a directory: ${value}`)
  }
  return resolved
}

function findOnPath(name) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir.length === 0) continue
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // continue searching
    }
  }
  return undefined
}

export function resolveBwrap(bwrapPath = 'bwrap') {
  const candidates = isAbsolute(bwrapPath)
    ? [bwrapPath]
    : [findOnPath(bwrapPath), '/run/current-system/sw/bin/bwrap', '/usr/bin/bwrap'].filter(Boolean)

  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK)
    } catch {
      continue
    }
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 3000 })
    if (probe.status === 0) {
      const version = (probe.stdout || probe.stderr || '').trim() || 'bubblewrap'
      return { path: candidate, version }
    }
  }
  throw new Error('bwrap binary not found (install bubblewrap)')
}

function findBash() {
  for (const candidate of [findOnPath('bash'), '/run/current-system/sw/bin/bash', '/bin/bash', '/usr/bin/bash']) {
    if (!candidate) continue
    try {
      accessSync(candidate, constants.X_OK)
      return realpathSync(candidate)
    } catch {
      // continue
    }
  }
  throw new Error('bwrap: bash not found on host')
}

function addOptionalBind(args, source, target = source) {
  if (existsSync(source)) args.push('--ro-bind', source, target)
}

function ensureStateDirs(stateDir) {
  for (const [sub] of STATE_BINDS) {
    mkdirSync(join(stateDir, sub), { recursive: true })
  }
}

export function resolveWorkspace(payload) {
  const candidates = [
    ...(Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : []),
    payload?.cwd,
  ].filter(v => typeof v === 'string' && v.length > 0)

  const homePath = canonicalDir(homedir(), 'home')
  for (const candidate of candidates) {
    try {
      const ws = canonicalDir(candidate, 'workspace')
      if (PROTECTED_WORKSPACES.has(ws)) continue
      if (ws === homePath || homePath.startsWith(ws + sep)) continue
      return ws
    } catch {
      continue
    }
  }
  return undefined
}

export function buildBwrapArgs({
  workspace,
  home = homedir(),
  stateDir = DEFAULT_STATE_DIR,
  network = false,
  readOnly = false,
  allowUserNamespaces = false,
  gpu = false,
  command,
}) {
  if (typeof command !== 'string' || command.trim().length === 0) {
    throw new Error('bwrap: command must be a non-empty string')
  }
  const ws = canonicalDir(workspace, 'workspace')
  const homePath = canonicalDir(home, 'home')
  if (PROTECTED_WORKSPACES.has(ws)) {
    throw new Error(`bwrap: refusing to use ${ws} as a workspace`)
  }
  if (ws === homePath || homePath.startsWith(ws + sep)) {
    throw new Error('bwrap: workspace must not be the home directory or an ancestor of it')
  }
  const resolvedStateDir = resolve(stateDir)
  ensureStateDirs(resolvedStateDir)
  const bash = findBash()

  const args = [
    '--unshare-all', '--unshare-user', '--cap-drop', 'ALL',
    '--die-with-parent', '--new-session', '--hostname', 'agent-sandbox',
    '--ro-bind', '/nix', '/nix',
  ]
  addOptionalBind(args, '/run/current-system', '/run/current-system')
  addOptionalBind(args, '/usr', '/usr')
  args.push('--ro-bind', '/etc', '/etc')
  if (existsSync('/etc/ssh')) args.push('--tmpfs', '/etc/ssh')
  args.push('--tmpfs', '/bin', '--symlink', bash, '/bin/bash', '--symlink', bash, '/bin/sh')
  args.push('--proc', '/proc', '--dev', '/dev')
  args.push('--size', String(MAX_TMP_BYTES), '--tmpfs', '/tmp')
  args.push('--dir', '/run')
  if (network) addOptionalBind(args, '/run/systemd/resolve', '/run/systemd/resolve')
  args.push('--size', String(MAX_HOME_BYTES), '--tmpfs', homePath)
  for (const [sub, target] of STATE_BINDS) {
    args.push('--bind', join(resolvedStateDir, sub), join(homePath, target))
  }
  args.push(readOnly ? '--ro-bind' : '--bind', ws, ws)
  if (gpu) {
    if (existsSync('/dev/dri')) args.push('--dev-bind', '/dev/dri', '/dev/dri')
    if (existsSync('/dev/kfd')) args.push('--dev-bind', '/dev/kfd', '/dev/kfd')
    addOptionalBind(args, '/run/opengl-driver', '/run/opengl-driver')
  }
  if (!allowUserNamespaces) args.push('--disable-userns')
  if (network) args.push('--share-net')

  const pathEnv = [
    '/run/current-system/sw/bin',
    `/etc/profiles/per-user/${process.env.USER ?? ''}/bin`,
    '/usr/bin', '/bin', process.env.PATH ?? '',
  ].filter(Boolean).join(delimiter)
  const cert = ['/etc/ssl/certs/ca-bundle.crt', '/etc/ssl/certs/ca-certificates.crt'].find(p => existsSync(p))

  args.push(
    '--clearenv',
    '--setenv', 'HOME', homePath,
    '--setenv', 'USER', process.env.USER ?? 'agent',
    '--setenv', 'LOGNAME', process.env.USER ?? 'agent',
    '--setenv', 'SHELL', '/bin/bash',
    '--setenv', 'TERM', process.env.TERM ?? 'xterm-256color',
    '--setenv', 'LANG', process.env.LANG ?? 'C.UTF-8',
    '--setenv', 'PATH', pathEnv,
    '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'XDG_CACHE_HOME', join(homePath, '.cache'),
    '--setenv', 'XDG_CONFIG_HOME', join(homePath, '.config'),
    '--setenv', 'XDG_DATA_HOME', join(homePath, '.local/share'),
  )
  if (cert) {
    args.push('--setenv', 'SSL_CERT_FILE', cert, '--setenv', 'NIX_SSL_CERT_FILE', cert)
  }
  args.push('--chdir', ws, '--', 'bash', '-c', command)
  return args
}

export function buildBwrapCommandLine(options) {
  const bwrap = resolveBwrap(options.bwrapPath)
  const args = buildBwrapArgs(options)
  return [bwrap.path, ...args].map(shellQuote).join(' ')
}

export function runBwrap({ bwrapPath, args, timeoutMs = 25000, maxOutputChars = 30000 }) {
  return new Promise((resolvePromise) => {
    const child = spawn(bwrapPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let truncated = false
    let settled = false
    const capAt = Math.max(maxOutputChars * 2, 4096)

    const append = (cur, chunk) => {
      const next = cur + chunk
      if (next.length <= capAt) return next
      truncated = true
      return next.slice(-maxOutputChars)
    }
    child.stdout?.on('data', chunk => { stdout = append(stdout, chunk.toString()) })
    child.stderr?.on('data', chunk => { stderr = append(stderr, chunk.toString()) })

    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch { /* already exited */ }
    }, timeoutMs)

    const finish = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(payload)
    }

    child.on('error', (error) => {
      finish({ stdout, stderr: `${stderr}\n${error.message}`.trim(), exitCode: 127, signal: null, timedOut, truncated, timeoutMs })
    })
    child.on('close', (code, sig) => {
      if (stdout.length > maxOutputChars) { stdout = stdout.slice(-maxOutputChars); truncated = true }
      if (stderr.length > maxOutputChars) { stderr = stderr.slice(-maxOutputChars); truncated = true }
      finish({ stdout, stderr, exitCode: code, signal: sig, timedOut, truncated, timeoutMs })
    })
  })
}

export function formatRun(result) {
  const parts = []
  if (result.stdout) parts.push(result.stdout.trimEnd())
  if (result.stderr) parts.push(`[stderr]\n${result.stderr.trimEnd()}`)
  if (parts.length === 0) parts.push('(no output)')
  if (result.truncated) parts.push('[output truncated]')
  if (result.timedOut) parts.push(`[timed out after ${result.timeoutMs}ms]`)
  else if (result.signal) parts.push(`[killed by ${result.signal}]`)
  else if (result.exitCode !== 0) parts.push(`[exit code: ${result.exitCode}]`)
  return parts.join('\n')
}

export function parseRun(rawInput) {
  let rest = String(rawInput ?? '').replace(/^\s*run\b/, '').trimStart()
  let network
  let readOnly = false
  for (;;) {
    const match = rest.match(/^(--net|--offline|--ro|--read-only)(?:\s+|$)/)
    if (match === null) break
    if (match[1] === '--net') network = true
    else if (match[1] === '--offline') network = false
    else readOnly = true
    rest = rest.slice(match[0].length)
  }
  return { command: rest.trim(), network, readOnly }
}

function readFact(path) {
  try { return readFileSync(path, 'utf8').trim() } catch { return undefined }
}

export function doctorChecks(stateDir = DEFAULT_STATE_DIR) {
  const checks = []
  let info
  try {
    info = resolveBwrap()
    checks.push({ ok: true, label: 'bwrap binary', detail: `${info.version} (${info.path})` })
  } catch (error) {
    checks.push({ ok: false, label: 'bwrap binary', detail: error.message })
    return checks
  }

  const usernsClone = readFact('/proc/sys/kernel/unprivileged_userns_clone')
  const maxUserns = readFact('/proc/sys/user/max_user_namespaces')
  checks.push({
    ok: usernsClone === undefined ? Number(maxUserns ?? 0) > 0 : usernsClone === '1',
    label: 'user namespaces',
    detail: usernsClone === undefined ? `max_user_namespaces=${maxUserns ?? '?'}` : `unprivileged_userns_clone=${usernsClone}`,
  })

  const fs = readFact('/proc/filesystems') ?? ''
  checks.push({ ok: fs.split('\n').some(l => l.trim().endsWith('overlay')), label: 'kernel overlayfs', detail: 'host supports overlay mounts' })
  checks.push({ ok: existsSync('/nix/store'), label: 'nix store', detail: '/nix ro mount source' })
  checks.push({ ok: existsSync('/run/systemd/resolve'), label: 'dns files', detail: '/run/systemd/resolve for networked runs' })

  const probe = spawnSync(info.path, [
    '--unshare-all', '--unshare-user',
    '--ro-bind', '/nix', '/nix',
    '--ro-bind', '/bin', '/bin',
    '--proc', '/proc', '--dev', '/dev',
    '--', '/bin/sh', '-c', 'true',
  ], { encoding: 'utf8', timeout: 5000 })
  checks.push({
    ok: probe.status === 0,
    label: 'functional probe',
    detail: probe.status === 0 ? 'bwrap can build a namespace' : (probe.stderr || `exit ${probe.status}`).trim(),
  })

  try {
    ensureStateDirs(stateDir)
    checks.push({ ok: true, label: 'state dir', detail: stateDir })
  } catch (error) {
    checks.push({ ok: false, label: 'state dir', detail: error.message })
  }
  return checks
}
