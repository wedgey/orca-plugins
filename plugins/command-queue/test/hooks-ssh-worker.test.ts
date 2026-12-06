import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { inspectHook, installHook, removeHook } from '../src/core/hooks.ts'
import { checkLauncher, installLauncher, removeLauncher } from '../src/core/launcher.ts'
import { resolvePaths } from '../src/core/paths.ts'
import {
  buildRemoteInstallScript,
  buildTunnelArgs,
  collectDirectBrokerUrls,
  hostUsesDirectConnection,
  isDirectUrlStale,
  isGitRemoteSshAlias,
  normalizeSshHostId,
  parseAllocatedRemotePort,
  parseSshConfig,
  resolveOrcaCli,
  splitSshTargetArgs,
} from '../src/core/ssh.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('hooks, launcher, SSH helpers, and manifest', () => {
  it('installs and surgically removes Claude & Codex hooks while preserving existing hooks', () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'hq-hooks-'))
    try {
      const paths = resolvePaths({ HOME: tmp }, tmp, 'linux')
      mkdirSync(join(tmp, '.claude'), { recursive: true })
      writeFileSync(
        join(tmp, '.claude', 'settings.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'echo other' }] }],
          },
        }),
      )

      const bin = installLauncher(paths, { cliPath: join(ROOT, 'dist', 'cli.mjs'), platform: 'linux' })
      assert.equal(checkLauncher(paths, join(ROOT, 'dist', 'cli.mjs'), 'linux').installed, true)

      const claudeInstalled = installHook(paths, 'claude', bin, 'linux')
      assert.equal(claudeInstalled.installed, true)
      assert.equal(inspectHook(tmp, 'claude', bin, 'linux').installed, true)

      // Windows Codex hook uses PowerShell `& ` prefix
      const codexWin = installHook(paths, 'codex', 'C:/Users/me/.agents/bin/command-queue.cmd', 'win32')
      assert.equal(codexWin.installed, true)
      const codexJson = readFileSync(join(tmp, '.codex', 'hooks.json'), 'utf8')
      assert.ok(codexJson.includes('& \\"C:/Users/me/.agents/bin/command-queue.cmd\\" hook codex'))

      // Removing our Claude hook preserves the unrelated Read hook
      removeHook(paths, 'claude')
      const after = JSON.parse(readFileSync(join(tmp, '.claude', 'settings.json'), 'utf8')) as {
        hooks: { PreToolUse: { matcher: string }[] }
      }
      assert.equal(after.hooks.PreToolUse.length, 1)
      assert.equal(after.hooks.PreToolUse[0]?.matcher, 'Read')

      // Antigravity hook installs under top-level "command-queue" key and preserves unrelated hooks
      mkdirSync(join(tmp, '.gemini', 'config'), { recursive: true })
      writeFileSync(
        join(tmp, '.gemini', 'config', 'hooks.json'),
        JSON.stringify({ 'other-hook': { PreToolUse: [{ matcher: 'view_file', hooks: [{ command: 'echo ok' }] }] } }),
      )
      const agyInstalled = installHook(paths, 'antigravity', bin, 'linux')
      assert.equal(agyInstalled.installed, true)
      assert.equal(inspectHook(tmp, 'antigravity', bin, 'linux').installed, true)
      removeHook(paths, 'antigravity')
      assert.equal(inspectHook(tmp, 'antigravity', bin, 'linux').installed, false)
      const agyAfter = JSON.parse(readFileSync(join(tmp, '.gemini', 'config', 'hooks.json'), 'utf8')) as Record<string, unknown>
      assert.ok('other-hook' in agyAfter)
      assert.equal('command-queue' in agyAfter, false)

      removeLauncher(paths)
      assert.equal(existsSync(bin), false)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('validates SSH target args, reverse tunnel flags, and remote bootstrap script', () => {
    assert.deepEqual(splitSshTargetArgs('ubuntu@10.0.0.5 -p 2222'), ['ubuntu@10.0.0.5', '-p', '2222'])
    assert.throws(() => splitSshTargetArgs('devbox; rm -rf /'), /disallowed/)
    const args = buildTunnelArgs('devbox', 47831, 55000)
    assert.ok(args.includes('-R'))
    assert.ok(args.includes('ClearAllForwardings=yes'))
    assert.ok(args.includes('127.0.0.1:47831:127.0.0.1:55000'))
    assert.equal(args.at(-1), 'devbox')

    // Dynamic remote port (0) avoids collisions on reload and parses OpenSSH allocated port output
    const dynArgs = buildTunnelArgs('devbox', 0, 55000)
    assert.ok(dynArgs.includes('127.0.0.1:0:127.0.0.1:55000'))
    assert.equal(parseAllocatedRemotePort('Allocated port 51923 for remote forward to 127.0.0.1:47830\n'), 51923)
    assert.equal(parseAllocatedRemotePort('Warning: remote port forwarding failed'), null)

    // Direct broker URL candidates prioritize container aliases and Tailscale over LAN
    const candidates = collectDirectBrokerUrls(47830, {
      interfaces: {
        lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }],
        en0: [{ address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:01', internal: false, cidr: '192.168.1.42/24' }],
        utun4: [{ address: '100.88.12.5', netmask: '255.192.0.0', family: 'IPv4', mac: '00:00:00:00:00:02', internal: false, cidr: '100.88.12.5/10' }],
      },
    })
    assert.equal(candidates[0], 'http://host.docker.internal:47830')
    assert.ok(candidates.indexOf('http://100.88.12.5:47830') < candidates.indexOf('http://192.168.1.42:47830'))
    assert.equal(
      hostUsesDirectConnection({ id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 0, enabled: true, directUrl: 'http://host.docker.internal:47830' }),
      true,
    )
    assert.equal(
      hostUsesDirectConnection({ id: 'ssh:box', name: 'box', sshTarget: 'box', remotePort: 0, enabled: true, connectionMode: 'tunnel', directUrl: 'http://host.docker.internal:47830' }),
      false,
    )

    const script = buildRemoteInstallScript({
      cliSourceBase64: Buffer.from('console.log("ok")').toString('base64'),
      brokerUrl: 'http://127.0.0.1:47831',
      brokerToken: 'tok',
      hostId: 'ssh:devbox',
      hostName: 'devbox',
      installHooks: true,
      candidateDirectUrls: ['http://host.docker.internal:47830'],
    })
    assert.ok(script.includes('broker.json'))
    assert.ok(script.includes('install-hooks'))
    assert.ok(script.includes('host.docker.internal:47830'))
    assert.ok(script.includes('/v1/health'))

    const targetedScript = buildRemoteInstallScript({
      cliSourceBase64: Buffer.from('console.log("ok")').toString('base64'),
      brokerUrl: 'http://127.0.0.1:47831',
      brokerToken: 'tok',
      hostId: 'ssh:devbox',
      hostName: 'devbox',
      installHooks: ['antigravity'],
      removeHooks: ['codex'],
    })
    assert.ok(targetedScript.includes('"hookAgents":["antigravity"]'))
    assert.ok(targetedScript.includes('"removeHookAgents":["codex"]'))
    assert.ok(targetedScript.includes('uninstall-hooks'))

    // Cross-platform Orca CLI resolution
    assert.equal(
      resolveOrcaCli({
        env: {},
        platform: 'darwin',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
        home: '/Users/me',
        exists: (p) => p === '/Applications/Orca.app/Contents/Resources/bin/orca',
      }).command,
      '/Applications/Orca.app/Contents/Resources/bin/orca',
    )
    assert.equal(
      resolveOrcaCli({
        env: {},
        platform: 'linux',
        execPath: '/usr/bin/node',
        home: '/home/me',
        exists: (p) => p === '/home/me/.orca/cli/bin/orca',
      }).command,
      '/home/me/.orca/cli/bin/orca',
    )
    assert.equal(
      resolveOrcaCli({
        env: {},
        platform: 'win32',
        execPath: 'C:/Program Files/Orca/orca.exe',
        home: 'C:/Users/me',
        exists: (p) => p.endsWith('orca.exe') && p.includes('Programs'),
      }).command.includes('orca.exe'),
      true,
    )

    // SSH config parsing and ID normalization
    const parsed = parseSshConfig(`
      Host *
        ServerAliveInterval 60
      Host build-box dev2
        HostName 10.0.0.5
        User ubuntu
        Port 2222
    `)
    assert.equal(parsed.length, 2)
    assert.equal(parsed[0]?.alias, 'build-box')
    assert.equal(parsed[0]?.hostName, '10.0.0.5')
    assert.equal(parsed[0]?.user, 'ubuntu')
    assert.equal(parsed[0]?.port, 2222)
    assert.equal(normalizeSshHostId('abc123'), 'ssh:abc123')
    assert.equal(normalizeSshHostId('ssh:abc123'), 'ssh:abc123')
    assert.equal(isGitRemoteSshAlias('github.com'), true)
    assert.equal(isGitRemoteSshAlias('github.com-copilotai'), true)
    assert.equal(isGitRemoteSshAlias('git@gitlab.com'), true)
    assert.equal(isGitRemoteSshAlias('my-workspace.devpod'), false)
    assert.equal(isGitRemoteSshAlias('ubuntu@10.0.0.5'), false)

    // Direct URL staleness detection catches broker port changes and Mac Wi-Fi/LAN IP changes
    const mockIfaces = {
      en0: [{ address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4' as const, mac: '00:00:00:00:00:00', internal: false, cidr: '192.168.1.42/24' }],
    }
    assert.equal(isDirectUrlStale('http://192.168.1.42:47830', 47830, mockIfaces), false)
    assert.equal(isDirectUrlStale('http://host.docker.internal:47830', 47830, mockIfaces), false)
    assert.equal(isDirectUrlStale('http://192.168.1.42:47830', 51234, mockIfaces), true)
    assert.equal(isDirectUrlStale('http://192.168.0.8:47830', 47830, mockIfaces), true)
    const freshUrls = collectDirectBrokerUrls(47830, { preferredUrl: 'http://192.168.0.8:47830', interfaces: mockIfaces })
    assert.equal(freshUrls.includes('http://192.168.0.8:47830'), false)
    assert.equal(freshUrls[0], 'http://host.docker.internal:47830')
    assert.ok(freshUrls.includes('http://192.168.1.42:47830'))
  })

  it('ships a valid Orca manifest v2 without reserved prefixes or deprecated publisher', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'orca-plugin.json'), 'utf8')) as Record<string, unknown>
    assert.equal(manifest.manifestVersion, 2)
    assert.equal(manifest.execution, 'trusted-worker')
    assert.equal(manifest.pluginApi, 1)
    assert.equal(manifest.publisher, undefined)
    assert.equal(String(manifest.id).startsWith('orca-'), false)
    assert.ok(existsSync(join(ROOT, String(manifest.main))))
    const contributes = manifest.contributes as { panels: { entry: string }[]; statusBarItems: { id: string }[]; hooks: { event: string }[] }
    assert.ok(existsSync(join(ROOT, contributes.panels[0]!.entry)))
    assert.ok(contributes.statusBarItems.length >= 1)
    assert.ok(contributes.hooks.some((h) => h.event === 'agent.tool.before'))
    assert.ok(contributes.hooks.some((h) => h.event === 'agent.launch.before'))
  })
})
