import type {
  CapacitySummary,
  FullStatusSnapshot,
  HostGroupConfig,
  HostScope,
  MoveDirection,
  QueueConfig,
  QueueLane,
  SshHostConfig,
} from './core/types.ts'
import type { HookAgent, HookStatus } from './core/hooks.ts'

export type InstallState = {
  launcher: { installed: boolean; outdated: boolean; path: string }
  skill: { installed: boolean; path: string }
  hooks: HookStatus[]
  cliBundleExists: boolean
  brokerUrl: string | null
  brokerPort: number
}

export type PanelStatePayload = {
  status: FullStatusSnapshot
  config: QueueConfig
  capacity: CapacitySummary
  workspaces: { id: string; name: string; project: string | null }[]
  /** Why `workspaces` is not complete, one line for each list that Orca did not give. */
  workspaceErrors: string[]
  install: InstallState
  note: string | null
  focusTab?: 'queue' | 'priority' | 'hosts' | 'settings' | null
}

export type ActionResult = {
  ok: boolean
  message?: string
  state: PanelStatePayload
}

declare module 'orca' {
  interface PluginRequests {
    'state.get': { input?: undefined; output: PanelStatePayload }
    'state.refresh': { input?: undefined; output: PanelStatePayload }
    'scope.set': { input: { hostScope: HostScope }; output: ActionResult }
    'queue.stop': {
      input: {
        hostId: string
        queue: string
        slot: number
        expectedPid: number | null
        expectedCommand: string | null
        source: 'broker' | 'local-file'
      }
      output: ActionResult
    }
    'queue.move': {
      input: { ticket: string; where: MoveDirection; source: 'broker' | 'local-file' }
      output: ActionResult
    }
    'queue.cancel': { input: { ticket: string; source: 'broker' | 'local-file' }; output: ActionResult }
    'priority.set': { input: { workspaceId: string; prioritized: boolean }; output: ActionResult }
    'config.save': {
      input: {
        hostScope: HostScope
        minFreeMb: number
        stallMinutes: number
        timeoutMinutes: number
        autoRewriteClaude: boolean
        brokerBind: string
        brokerPort: number
      }
      output: ActionResult
    }
    'lane.save': { input: { lane: QueueLane }; output: ActionResult }
    'lane.remove': { input: { laneId: string }; output: ActionResult }
    'lane.addCommand': { input: { laneId: string; command: string }; output: ActionResult }
    'lane.removeCommand': { input: { laneId: string; command: string }; output: ActionResult }
    'light.add': { input: { command: string }; output: ActionResult }
    'light.remove': { input: { command: string }; output: ActionResult }
    'group.save': { input: { group: HostGroupConfig }; output: ActionResult }
    'group.remove': { input: { groupId: string }; output: ActionResult }
    'group.assignHost': { input: { hostId: string; groupId: string | null }; output: ActionResult }
    'ssh.discover': { input?: undefined; output: ActionResult }
    'ssh.save': { input: { host: SshHostConfig }; output: ActionResult }
    'ssh.remove': { input: { hostId: string }; output: ActionResult }
    'ssh.connect': { input: { hostId: string }; output: ActionResult }
    'ssh.disconnect': { input: { hostId: string }; output: ActionResult }
    'ssh.enable': { input: { hostId: string; hooks?: HookAgent[] }; output: ActionResult }
    'ssh.setup': { input: { hostId: string; installHooks: boolean }; output: ActionResult }
    'ssh.uninstall': { input: { hostId: string }; output: ActionResult }
    'install.launcher': { input?: undefined; output: ActionResult }
    'install.skill': { input?: undefined; output: ActionResult }
    'hooks.install': { input: { agent: HookAgent; target?: 'all' | 'local' | string }; output: ActionResult }
    'hooks.remove': { input: { agent: HookAgent; target?: 'all' | 'local' | string }; output: ActionResult }
    'uninstall.all': { input?: undefined; output: ActionResult }
  }

  interface PluginPanelEvents {
    'state.updated': PanelStatePayload
    'panel.focus': { tab: 'queue' | 'priority' | 'hosts' | 'settings' }
  }
}
