import test from 'node:test'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handlePreInvocation } from '../hooks/pre_invocation.mjs'
import { handlePreToolUse } from '../hooks/pre_tool_use.mjs'

const withEnv = async (fn) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-bwrap-test-'))
  const workspace = join(root, 'workspace')
  const pluginData = join(root, 'plugin-data')
  mkdirSync(workspace)
  mkdirSync(pluginData)
  const prev = process.env.PLUGIN_DATA
  process.env.PLUGIN_DATA = pluginData
  try {
    return await fn({ root, workspace, pluginData })
  } finally {
    if (prev === undefined) delete process.env.PLUGIN_DATA
    else process.env.PLUGIN_DATA = prev
    rmSync(root, { recursive: true, force: true })
  }
}

test('PreToolUse rewrites run_command into a live offline bwrap jail by default', async () => withEnv(async ({ workspace }) => {
  const payload = {
    conversationId: 'conv-1',
    workspacePaths: [workspace],
    cwd: workspace,
    toolCall: {
      name: 'run_command',
      args: { CommandLine: 'test ! -e "$HOME/.ssh" && printf jailed' },
    },
  }
  const res = handlePreToolUse(payload)
  assert.equal(res.decision, 'allow')
  assert.equal(typeof res.overwrite?.CommandLine, 'string')
  assert.match(res.overwrite.CommandLine, /--unshare-all/)
  assert.doesNotMatch(res.overwrite.CommandLine, /--share-net/)

  // Execute the rewritten command line directly via sh -c (as Antigravity does).
  const out = execSync(res.overwrite.CommandLine, { encoding: 'utf8' })
  assert.equal(out, 'jailed')

  // Idempotency: running PreToolUse again on the rewritten command does not double-wrap.
  const second = handlePreToolUse({
    ...payload,
    toolCall: { name: 'run_command', args: { CommandLine: res.overwrite.CommandLine } },
  })
  assert.deepEqual(second, { decision: 'allow' })
}))

test('PreToolUse denies protected workspace when jail is enabled', async () => withEnv(async () => {
  const res = handlePreToolUse({
    conversationId: 'conv-protected',
    workspacePaths: ['/'],
    cwd: '/',
    toolCall: { name: 'run_command', args: { CommandLine: 'echo hi' } },
  })
  assert.equal(res.decision, 'deny')
  assert.match(res.reason, /refuses to mount/)
}))

test('PreInvocation /bwrap commands toggle state and affect PreToolUse', async () => withEnv(async ({ workspace }) => {
  const base = {
    conversationId: 'conv-2',
    workspacePaths: [workspace],
    cwd: workspace,
    invocationNum: 0,
  }

  // Non-/bwrap message passes through untouched.
  assert.deepEqual(await handlePreInvocation({ ...base, lastUserInput: 'hello world' }), {})

  // Protojson omits invocationNum when it is 0; undefined must still be treated as 0.
  const { invocationNum: _omitted, ...baseNoInvNum } = base
  const statusNoInv = await handlePreInvocation({ ...baseNoInvNum, lastUserInput: '/bwrap status' })
  assert.equal(statusNoInv.terminationBehavior, 'terminate')

  // /bwrap net on enables --share-net.
  const netOn = await handlePreInvocation({ ...base, lastUserInput: '/bwrap net on' })
  assert.equal(netOn.terminationBehavior, 'terminate')
  const withNet = handlePreToolUse({
    ...base,
    toolCall: { name: 'run_command', args: { CommandLine: 'true' } },
  })
  assert.match(withNet.overwrite.CommandLine, /--share-net/)

  // /bwrap read-only mounts workspace with --ro-bind.
  await handlePreInvocation({ ...base, lastUserInput: '/bwrap read-only' })
  const ro = handlePreToolUse({
    ...base,
    toolCall: { name: 'run_command', args: { CommandLine: 'touch blocked 2>&1 || printf ro-ok' } },
  })
  assert.match(ro.overwrite.CommandLine, /--ro-bind/)
  assert.match(execSync(ro.overwrite.CommandLine, { encoding: 'utf8' }), /ro-ok/)

  // /bwrap off disables rewriting and delegates to normal permission policy (`ask`).
  await handlePreInvocation({ ...base, lastUserInput: '/bwrap off' })
  assert.deepEqual(
    handlePreToolUse({ ...base, toolCall: { name: 'run_command', args: { CommandLine: 'echo hi' } } }),
    { decision: 'ask' },
  )

  // /bwrap on re-enables writable workspace.
  await handlePreInvocation({ ...base, lastUserInput: '/bwrap on' })
  const rw = handlePreToolUse({
    ...base,
    toolCall: { name: 'run_command', args: { CommandLine: 'touch allowed && printf rw-ok' } },
  })
  assert.equal(execSync(rw.overwrite.CommandLine, { encoding: 'utf8' }), 'rw-ok')

  // /bwrap doctor returns markdown diagnostics.
  const doc = await handlePreInvocation({ ...base, lastUserInput: '/bwrap doctor' })
  assert.equal(doc.terminationBehavior, 'terminate')
  assert.match(doc.injectSteps[0].systemMessage.systemMessage, /functional probe/)
}))
