import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Code,
  Collapsible,
  Grid,
  Heading,
  IconButton,
  Input,
  KeyValue,
  type PanelContext,
  plugin,
  Progress,
  RadioGroup,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Toolbar,
  update,
} from 'orca'
import type {
  HostGroupConfig,
  HostScope,
  MoveDirection,
  QueueGroupSnapshot,
  QueueHolder,
  QueueLane,
  QueueWaiter,
  SshHostConfig,
} from '../core/types.ts'
import type { PanelStatePayload } from '../protocol.ts'

// Persisted state survives panel remounts without flashing "Connecting..."
const panelState = atom<PanelStatePayload | null>('panelState', null, { persist: 'plugin', version: 1 })
const dismissedHostNudge = atom<boolean>('dismissedHostNudge', false, { persist: 'plugin' })
const activeTab = atom<string>('queue', 'queue', { persist: 'plugin' })

// Transient UI state
const busyAction = atom<string | null>(null)
const errorBanner = atom<string | null>(null)
const dismissedNote = atom<string | null>(null)
const dismissedHostAlertKey = atom<string | null>(null)
const expandedRows = atom<string[]>([])

// Unified two-step inline confirmation keys
const confirmStopKey = atom<string | null>(null)
const confirmDeleteLane = atom<string | null>(null)
const confirmHostAction = atom<{ hostId: string; kind: 'uninstall' | 'remove' } | null>(null)
const confirmDeleteGroup = atom<string | null>(null)
const confirmUninstall = atom<boolean>(false)

// Lanes tab form state
const openPrefixInputLane = atom<string | null>(null)
const laneCmdDrafts = atom<Record<string, string>>({})
const newLaneId = atom<string>('')
const newLaneSlots = atom<string>('1')
const newLaneCommands = atom<string>('')
const newLaneDesc = atom<string>('')
const newLightCmd = atom<string>('')

// Host groups form state
const newGroupName = atom<string>('')
const newGroupHosts = atom<string[]>([])
const newGroupOverrides = atom<string>('')

// SSH host form & drawer draft state
const newHostName = atom<string>('')
const newHostTarget = atom<string>('')
const newHostPort = atom<string>('0')
const newHostOverrides = atom<string>('')
const hostTargetDrafts = atom<Record<string, string>>({})
const hostModeDrafts = atom<Record<string, 'auto' | 'direct' | 'tunnel'>>({})

// Settings hook install target ('active' | 'local' | 'all' | ssh hostId)
const hookInstallTarget = atom<string>('active')

// Settings policy draft state
const draftMinFreeMb = atom<string | null>(null)
const draftStallMinutes = atom<string | null>(null)
const draftTimeoutMinutes = atom<string | null>(null)
const draftAutoRewrite = atom<boolean | null>(null)
const draftBrokerBind = atom<string | null>(null)
const draftBrokerPort = atom<string | null>(null)

function clearPolicyDrafts(): void {
  set(draftMinFreeMb, null)
  set(draftStallMinutes, null)
  set(draftTimeoutMinutes, null)
  set(draftAutoRewrite, null)
  set(draftBrokerBind, null)
  set(draftBrokerPort, null)
}

function clearHostDraft(hostId: string): void {
  update(hostTargetDrafts, (prev) => {
    const next = { ...prev }
    delete next[hostId]
    return next
  })
  update(hostModeDrafts, (prev) => {
    const next = { ...prev }
    delete next[hostId]
    return next
  })
}

function formatMemoryKb(kb: number | null): string | null {
  if (kb === null) return null
  return kb < 1024 * 1024 ? `${Math.round(kb / 1024)} MB` : `${(kb / 1024 / 1024).toFixed(1)} GB`
}

function shortHostName(name: string): string {
  return name.replace(/\.local$/i, '')
}

function stripOuterQuotes(s: string): string {
  const t = s.trim()
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1).trim()
  }
  return t
}

/** Strips command-queue/shell wrappers and leading `cd <dir> &&` so lane rows show the actual command cleanly. */
function formatCommandSummary(raw: string | null): { summary: string; cdDir: string | null } {
  if (!raw?.trim()) return { summary: '(unknown command)', cdDir: null }
  let s = raw.trim()
  let cdDir: string | null = null

  const hq = /^(?:&\s+)?(?:'[^']*'|[^ ]*?)command-queue(?:\.cmd)?\s+run\b[\s\S]*?\s--\s+([\s\S]+)$/.exec(s)
  if (hq?.[1]) s = hq[1].trim()

  for (let i = 0; i < 2; i += 1) {
    const sh = /^(?:(?:ba|z|da)?sh|pwsh(?:\.exe)?|powershell(?:\.exe)?)\s+(?:-[a-z]*c|-Command)\s+([\s\S]+)$/i.exec(s)
    if (!sh?.[1]) break
    s = stripOuterQuotes(sh[1])
  }

  const cd = /^(?:cd|Set-Location)\s+(?:'([^']+)'|"([^"]+)"|([^\s&;|'"]+))\s*(?:&&|;)\s*([\s\S]+)$/i.exec(s)
  if (cd?.[4]) {
    cdDir = cd[1] ?? cd[2] ?? cd[3] ?? null
    s = cd[4].trim()
  }

  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/.test(s)) {
    s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+/, '')
  }

  return { summary: s || raw.trim(), cdDir }
}

function deriveWorkspaceLabel(workspaceName: string | null, cwd: string | null, cdDir: string | null): string {
  if (workspaceName?.trim()) return workspaceName.trim()
  const pathStr = (cdDir || cwd || '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (!pathStr || pathStr === '?') return 'unknown workspace'
  const parts = pathStr.split('/').filter(Boolean)
  return parts.at(-1) ?? pathStr
}

function parseSlotOverrides(text: string): Record<string, number> | undefined {
  const out: Record<string, number> = {}
  for (const part of text.split(/[,\n]+/)) {
    const clean = part.trim()
    if (!clean) continue
    const eq = clean.indexOf('=')
    if (eq <= 0) continue
    const k = clean.slice(0, eq).trim()
    const n = Number.parseInt(clean.slice(eq + 1).trim(), 10)
    if (/^[A-Za-z0-9_-]+$/.test(k) && Number.isFinite(n) && n >= 1 && n <= 64) {
      out[k] = n
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function computeFleetSummary(data: PanelStatePayload) {
  const configuredSsh = data.config.sshHosts.filter((h) => Boolean(h.remoteSetupAt) || h.enabled)
  const availableSsh = data.config.sshHosts.filter((h) => h.sshTarget.trim().length > 0 && !h.remoteSetupAt && !h.enabled)
  const erroredHosts: { host: SshHostConfig; error: string }[] = []
  let onlineSsh = 0
  for (const host of configuredSsh) {
    const live = data.status.hosts.find((h) => h.hostId === host.id)
    const isDirect = live?.connectionMode === 'direct' && Boolean(host.directUrl)
    const isError = !isDirect && live?.tunnelState === 'error'
    const isOnline = isDirect ? Boolean(live?.connected) : live?.tunnelState === 'connected'
    if (isOnline) onlineSsh += 1
    if (isError && live?.tunnelError) {
      erroredHosts.push({ host, error: live.tunnelError })
    }
  }
  const fleetTotal = 1 + configuredSsh.length
  const fleetOnline = 1 + onlineSsh
  return { configuredSsh, availableSsh, erroredHosts, fleetOnline, fleetTotal }
}

function hasAnyInstalledHook(data: PanelStatePayload): boolean {
  return (
    data.install.hooks.some((h) => h.installed) ||
    data.config.sshHosts.some((h) => Boolean(h.installedHooks && h.installedHooks.length > 0))
  )
}

function toggleExpanded(key: string): void {
  update(expandedRows, (prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
}

function isValidPanelState(value: unknown): value is PanelStatePayload {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return Boolean(
    v.status && typeof v.status === 'object' && v.config && typeof v.config === 'object' && v.install && typeof v.install === 'object',
  )
}

async function runAction(
  label: string,
  fn: () => Promise<PanelStatePayload | { state: PanelStatePayload; ok: boolean; message?: string }>,
): Promise<void> {
  set(busyAction, label)
  set(errorBanner, null)
  set(dismissedNote, null)
  try {
    const res = await fn()
    if ('state' in res) {
      if (isValidPanelState(res.state)) set(panelState, res.state)
      if (!res.ok && res.message) set(errorBanner, res.message)
    } else if (isValidPanelState(res)) {
      set(panelState, res)
    }
  } catch (err) {
    set(errorBanner, err instanceof Error ? err.message : String(err))
  } finally {
    set(busyAction, null)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('state.updated', (payload) => {
      if (isValidPanelState(payload)) {
        set(panelState, payload)
      }
    }),
    plugin.on('panel.focus', (payload) => {
      if (payload && typeof payload === 'object' && typeof payload.tab === 'string') {
        set(activeTab, payload.tab)
      }
    }),
  )
  void plugin
    .request('state.get')
    .then((payload) => {
      if (isValidPanelState(payload)) {
        set(panelState, payload)
        if (payload.focusTab) set(activeTab, payload.focusTab)
      }
    })
    .catch((err) => {
      set(errorBanner, err instanceof Error ? err.message : String(err))
    })
}

/** Shared notice strip rendered inside each tab so notices stay visible without shifting top Tabs. */
function SharedNotice({ data }: { data: PanelStatePayload }) {
  const err = read(errorBanner)
  const showNote = Boolean(data.note && data.note !== read(dismissedNote))

  if (!err && !showNote) return null

  return (
    <Stack gap="xs">
      {err ? (
        <Callout tone="danger" title="Action failed" icon="error">
          <Stack gap="xs">
            <Text size="xs">{err}</Text>
            <Row gap="xs">
              <Button size="xs" variant="ghost" onPress={() => set(errorBanner, null)}>
                Dismiss
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {showNote ? (
        <Box
          direction="row"
          justify="between"
          align="center"
          paddingX="sm"
          paddingY="xs"
          radius="md"
          background="muted"
          border
          gap="xs"
        >
          <Box grow minWidth={0}>
            <Text size="xs" muted truncate>
              {data.note}
            </Text>
          </Box>
          <IconButton
            size="xs"
            variant="ghost"
            icon="close"
            label="Dismiss notice"
            onPress={() => set(dismissedNote, data.note)}
          />
        </Box>
      ) : null}
    </Stack>
  )
}

/** Consistent inline confirmation strip: Cancel on left, destructive action on right. */
function ConfirmStrip({
  prompt,
  confirmLabel,
  busy,
  onCancel,
  onConfirm,
}: {
  prompt: string
  confirmLabel: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Box
      direction="row"
      justify="between"
      align="center"
      gap="xs"
      paddingX="sm"
      paddingY="xs"
      radius="sm"
      background="danger"
      border="danger"
      wrap
    >
      <Text size="xs" tone="danger" weight="medium">
        {prompt}
      </Text>
      <Row gap="xs" align="center">
        <Button size="xs" variant="ghost" disabled={busy} onPress={onCancel}>
          Cancel
        </Button>
        <Button size="xs" variant="solid" tone="danger" disabled={busy} onPress={onConfirm}>
          {confirmLabel}
        </Button>
      </Row>
    </Box>
  )
}

function HolderRow({ holder, group }: { holder: QueueHolder; group: QueueGroupSnapshot }) {
  const rowKey = `holder:${holder.id}`
  const isOpen = read(expandedRows).includes(rowKey)
  const isConfirming = read(confirmStopKey) === rowKey
  const busy = read(busyAction) !== null
  const mem = formatMemoryKb(holder.memKb)
  const { summary: cleanCmd, cdDir } = formatCommandSummary(holder.command)
  const titleCmd = holder.matchedCommand?.trim() || cleanCmd
  const workspaceLabel = deriveWorkspaceLabel(holder.workspaceName, holder.cwd, cdDir)

  const confirmStop = () => {
    set(confirmStopKey, null)
    void runAction(`stop:${rowKey}`, () =>
      plugin.request('queue.stop', {
        hostId: holder.hostId,
        queue: holder.queue,
        slot: holder.slot,
        expectedPid: holder.pid,
        expectedCommand: holder.command,
        source: holder.source,
      }),
    )
  }

  const metricParts: string[] = []
  if (holder.cpuPct !== null) metricParts.push(`${holder.cpuPct}% CPU`)
  if (mem) metricParts.push(mem)
  const passed = holder.output?.passed ?? null
  const failed = holder.output?.failed ?? 0
  const showPassFail = passed !== null || failed > 0

  const content = (
    <Stack gap="xs">
      {/* Row 1: Clean command + Gate priority + elapsed + details/stop */}
      <Row justify="between" align="center" gap="xs">
        <Box grow minWidth={0}>
          <Row gap="xs" align="center">
            <Box grow minWidth={0}>
              <Text size="sm" weight="semibold" truncate>
                {titleCmd}
              </Text>
            </Box>
            {holder.priority === 'gate' ? <Badge tone="accent">Gate</Badge> : null}
          </Row>
        </Box>
        <Box shrink={false}>
          <Row gap="xs" align="center">
            {holder.acquiredAt ? <RelativeTime at={holder.acquiredAt} format="duration" muted /> : null}
            <IconButton
              size="xs"
              variant={isOpen ? 'outline' : 'ghost'}
              icon={isOpen ? 'collapse' : 'expand'}
              label={isOpen ? 'Hide details' : 'Show details'}
              onPress={() => toggleExpanded(rowKey)}
            />
            {!holder.stalled ? (
              <IconButton
                size="xs"
                variant="ghost"
                tone="neutral"
                icon="stop"
                label="Stop command"
                disabled={busy}
                onPress={() => set(confirmStopKey, isConfirming ? null : rowKey)}
              />
            ) : null}
          </Row>
        </Box>
      </Row>

      {/* Row 2: Calm workspace · branch · host identity (no loud pill clutter) */}
      <Row gap="xs" align="center" wrap>
        <Text size="xs" weight="medium">
          {workspaceLabel}
        </Text>
        {holder.branch ? (
          <Text size="xs" muted>
            {holder.branch}
          </Text>
        ) : null}
        <Text size="xs" muted>
          · {shortHostName(holder.hostName)}
        </Text>
      </Row>

      {/* Row 3: Live diagnostic lastLine inline */}
      {holder.output?.lastLine ? (
        <Box
          background={holder.stalled ? 'card' : 'muted'}
          border={holder.stalled ? 'warning' : true}
          radius="sm"
          paddingX="sm"
          paddingY="xs"
        >
          <Text size="xs" tone={holder.stalled ? 'warning' : 'neutral'} truncate>
            {holder.output.lastLine}
          </Text>
        </Box>
      ) : null}

      {/* Row 4: Stalled recovery bar OR slim progress bar */}
      {holder.stalled || holder.state === 'orphan' ? (
        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="xs" align="center">
            {holder.state === 'orphan' ? (
              <Badge tone="danger">Orphan process</Badge>
            ) : (
              <Badge tone="warning">Stalled · no output</Badge>
            )}
          </Row>
          <Button
            size="xs"
            variant="outline"
            tone="danger"
            icon="stop"
            disabled={busy}
            onPress={() => set(confirmStopKey, isConfirming ? null : rowKey)}
          >
            Stop run
          </Button>
        </Row>
      ) : holder.output?.pct !== null && holder.output?.pct !== undefined ? (
        <Progress
          value={holder.output.pct}
          label={
            holder.output.total
              ? `${holder.output.done ?? 0}/${holder.output.total} (${holder.output.pct}%)`
              : `${holder.output.pct}%`
          }
          labelHidden
        />
      ) : null}

      {/* Row 5: Compact telemetry footer without dangling middots */}
      {metricParts.length > 0 || showPassFail || holder.output?.pct != null ? (
        <Row justify="between" align="center" gap="xs" wrap>
          <Row gap="sm" align="center" wrap>
            {metricParts.length > 0 ? (
              <Text size="xs" muted>
                {metricParts.join(' · ')}
              </Text>
            ) : null}
            {showPassFail ? (
              <Row gap="xs" align="center">
                {passed !== null ? (
                  <Text size="xs" muted>
                    {passed} pass
                  </Text>
                ) : null}
                {failed > 0 ? (
                  <Text size="xs" tone="danger" weight="semibold">
                    {failed} fail
                  </Text>
                ) : null}
              </Row>
            ) : null}
          </Row>
          {holder.output?.pct !== null && holder.output?.pct !== undefined ? (
            <Text size="xs" muted>
              {holder.output.total
                ? `${holder.output.done ?? 0}/${holder.output.total} (${holder.output.pct}%)`
                : `${holder.output.pct}%`}
            </Text>
          ) : null}
        </Row>
      ) : null}

      {/* Zero-teleport inline confirmation strip at the bottom of the row */}
      {isConfirming ? (
        <ConfirmStrip
          prompt="Stop running command?"
          confirmLabel="Stop"
          busy={busy}
          onCancel={() => set(confirmStopKey, null)}
          onConfirm={confirmStop}
        />
      ) : null}

      {/* Expanded Details Drawer */}
      {isOpen ? (
        <Box background="muted" radius="sm" padding="sm">
          <KeyValue
            items={[
              { label: 'Full cmd', value: holder.command ?? '-', code: true },
              { label: 'Directory', value: cdDir ?? holder.cwd ?? '-', code: true },
              { label: 'Host ID', value: holder.hostId, code: true },
              { label: 'Lane', value: `${group.queue} · slot ${holder.slot + 1}` },
              {
                label: 'PID · Lines',
                value: `${holder.pid ?? '-'} · ${holder.output ? holder.output.lines : 0} lines`,
              },
            ]}
          />
        </Box>
      ) : null}
    </Stack>
  )

  if (holder.stalled) {
    return (
      <Box key={rowKey} background="warning" border="warning" radius="sm" padding="sm">
        {content}
      </Box>
    )
  }

  return <Box key={rowKey}>{content}</Box>
}

function WaiterRow({ waiter, totalWaiters }: { waiter: QueueWaiter; totalWaiters: number }) {
  const busy = read(busyAction) !== null
  const { summary: cleanCmd, cdDir } = formatCommandSummary(waiter.command)
  const titleCmd = waiter.matchedCommand?.trim() || cleanCmd
  const workspaceLabel = deriveWorkspaceLabel(waiter.workspaceName, waiter.cwd, cdDir)
  const move = (where: MoveDirection) => () =>
    void runAction(`move:${waiter.ticket}:${where}`, () =>
      plugin.request('queue.move', { ticket: waiter.ticket, where, source: waiter.source }),
    )

  const meta = [workspaceLabel, waiter.branch, shortHostName(waiter.hostName)].filter(Boolean).join(' · ')

  return (
    <Stack key={`waiter:${waiter.ticket}`} gap="none">
      <Row justify="between" align="center" gap="xs">
        <Box grow minWidth={0}>
          <Row gap="xs" align="center">
            <Text size="xs" muted>
              #{waiter.rank + 1}
            </Text>
            <Box grow minWidth={0}>
              <Text size="xs" weight="semibold" truncate>
                {titleCmd}
              </Text>
            </Box>
            {waiter.priority === 'gate' ? <Badge tone="accent">Gate</Badge> : null}
          </Row>
        </Box>
        <Box shrink={false}>
          <Row gap="xs" align="center">
            <RelativeTime at={waiter.enqueuedAt} format="duration" muted />
            {totalWaiters > 1 ? (
              <Toolbar label="Reorder queued command" gap="none">
                <Button
                  size="xs"
                  variant="ghost"
                  tooltip="Move to front"
                  disabled={busy || waiter.rank === 0}
                  onPress={move('top')}
                >
                  Top
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  tooltip="Move up"
                  disabled={busy || waiter.rank === 0}
                  onPress={move('up')}
                >
                  ↑
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  tooltip="Move down"
                  disabled={busy || waiter.rank >= totalWaiters - 1}
                  onPress={move('down')}
                >
                  ↓
                </Button>
              </Toolbar>
            ) : null}
          </Row>
        </Box>
      </Row>
      <Text size="xs" muted truncate>
        {meta}
      </Text>
    </Stack>
  )
}

function QueueTab({ data }: { data: PanelStatePayload }) {
  const { status, config } = data
  const busy = read(busyAction) !== null
  const freeRam = formatMemoryKb(status.machine.memAvailKb)
  const hostCpuPct = status.machine.cpuPct ?? null
  const highCpu = hostCpuPct !== null ? hostCpuPct >= 85 : status.machine.load1 > status.machine.cores * 1.5
  const lowRam =
    status.machine.memAvailKb !== null &&
    config.minFreeMb > 0 &&
    status.machine.memAvailKb < config.minFreeMb * 1024

  const activeGroups = status.queues.filter((q) => q.holders.length + q.waiters.length > 0)
  const totalBusy = status.queues.reduce((sum, q) => sum + q.holders.length, 0)
  const totalWaiting = status.queues.reduce((sum, q) => sum + q.waiters.length, 0)
  const totalConfiguredSlots = config.lanes.reduce((sum, l) => sum + l.slots, 0)

  const { configuredSsh, availableSsh, erroredHosts, fleetOnline, fleetTotal } = computeFleetSummary(data)
  const hasAnyHook = hasAnyInstalledHook(data)
  const showSshStep = configuredSsh.length === 0 && availableSsh.length > 0 && !read(dismissedHostNudge)

  const firstHostError = erroredHosts[0] ?? null
  const hostAlertKey = firstHostError ? `${firstHostError.host.id}:${firstHostError.error}` : null
  const showHostAlert = Boolean(firstHostError && hostAlertKey !== read(dismissedHostAlertKey))

  const bucketSubtitle = (g: QueueGroupSnapshot) => {
    if (g.poolKind === 'group') return `Group · ${g.poolName}`
    if (g.poolKind === 'host') return shortHostName(g.poolName)
    return null
  }

  return (
    <Stack gap="sm">
      <SharedNotice data={data} />

      {/* Actionable host degradation callout with direct recovery CTA */}
      {showHostAlert && firstHostError ? (
        <Callout tone="danger" title="Host connection degraded" icon="error">
          <Stack gap="xs">
            <Text size="xs">
              {firstHostError.host.name}: {firstHostError.error}
            </Text>
            <Row gap="xs" align="center">
              <Button size="xs" variant="outline" onPress={() => set(activeTab, 'hosts')}>
                View host →
              </Button>
              <Button size="xs" variant="ghost" onPress={() => set(dismissedHostAlertKey, hostAlertKey)}>
                Dismiss
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {/* Unified single-row calm telemetry strip (monochrome when healthy) */}
      <Box border radius="md" background="card" padding="sm">
        <Grid columns={3} gap="xs">
          <Stack gap="none">
            <Text size="xs" muted weight="medium">
              SLOTS
            </Text>
            <Text size="md" weight="semibold" tone={totalBusy > 0 ? 'accent' : 'neutral'}>
              {totalBusy} / {totalConfiguredSlots}
            </Text>
            <Text size="xs" muted truncate>
              {totalWaiting > 0 ? `${totalWaiting} waiting` : totalBusy > 0 ? 'Active' : 'All clear'}
            </Text>
          </Stack>

          <Box
            background={highCpu || lowRam ? 'warning' : 'none'}
            radius="sm"
            paddingX={highCpu || lowRam ? 'xs' : 'none'}
            gap="none"
          >
            <Text size="xs" muted weight="medium">
              CPU
            </Text>
            <Text size="md" weight="semibold" tone={highCpu ? 'warning' : 'neutral'}>
              {hostCpuPct !== null ? `${hostCpuPct}%` : `${status.machine.load1.toFixed(1)} load`}
            </Text>
            <Text size="xs" muted={!lowRam} tone={lowRam ? 'warning' : 'neutral'} truncate>
              {freeRam ? `${freeRam} free` : `${status.machine.cores} cores`}
            </Text>
          </Box>

          <Stack gap="none">
            <Text size="xs" muted weight="medium">
              HOSTS
            </Text>
            <Text size="md" weight="semibold" tone={fleetOnline < fleetTotal ? 'danger' : 'neutral'}>
              {fleetOnline} / {fleetTotal}
            </Text>
            <Text size="xs" muted={fleetOnline >= fleetTotal} tone={fleetOnline < fleetTotal ? 'danger' : 'neutral'} truncate>
              {fleetOnline < fleetTotal
                ? `${fleetTotal - fleetOnline} offline`
                : configuredSsh.length > 0
                  ? `${configuredSsh.length} SSH ready`
                  : 'Local only'}
            </Text>
          </Stack>
        </Grid>
      </Box>

      {/* Primary Hero: Active lanes OR Honest onboarding + Lanes ready */}
      {activeGroups.length > 0 ? (
        <Stack gap="sm">
          {activeGroups.map((group) => {
            const sub = bucketSubtitle(group)
            return (
              <Box key={group.bucket} border radius="md" padding="sm" background="card" gap="sm">
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs" align="center">
                    <Text size="sm" weight="semibold">
                      {group.queue}
                    </Text>
                    {sub ? (
                      <Text size="xs" muted>
                        · {sub}
                      </Text>
                    ) : null}
                  </Row>
                  <Row gap="xs" align="center">
                    <Text size="xs" muted>
                      {group.holders.length} / {group.slots} active
                    </Text>
                    {group.waiters.length > 0 ? <Badge tone="neutral">+{group.waiters.length}</Badge> : null}
                  </Row>
                </Row>

                <Stack gap="sm">
                  {group.holders.map((h, idx) => (
                    <Stack key={h.id} gap="sm">
                      {idx > 0 ? <Separator /> : null}
                      <HolderRow holder={h} group={group} />
                    </Stack>
                  ))}
                </Stack>

                {group.waiters.length > 0 ? (
                  <Stack gap="xs">
                    <Separator />
                    <Text size="xs" muted weight="medium">
                      Up next ({group.waiters.length})
                    </Text>
                    <Stack gap="xs">
                      {group.waiters.map((w, idx) => (
                        <Stack key={w.ticket} gap="xs">
                          {idx > 0 ? <Separator /> : null}
                          <WaiterRow waiter={w} totalWaiters={group.waiters.length} />
                        </Stack>
                      ))}
                    </Stack>
                  </Stack>
                ) : null}
              </Box>
            )
          })}
        </Stack>
      ) : (
        <Stack gap="sm">
          {/* Honest first-time onboarding when no agent hook is installed */}
          {!hasAnyHook ? (
            <Box border radius="md" padding="sm" background="card" gap="sm">
              <Row justify="between" align="start" gap="xs">
                <Stack gap="none">
                  <Text size="sm" weight="semibold">
                    Set up automatic queueing
                  </Text>
                  <Text size="xs" muted>
                    Heavy commands bypass the queue until a hook is installed.
                  </Text>
                </Stack>
                <Box shrink={false}>
                  <Text size="xs" muted>
                    0 of {showSshStep ? 2 : 1}
                  </Text>
                </Box>
              </Row>

              <Separator />

              <Row justify="between" align="center" gap="xs">
                <Box grow minWidth={0}>
                  <Stack gap="none">
                    <Text size="xs" weight="semibold">
                      1. Install an agent hook
                    </Text>
                    <Text size="xs" muted>
                      Claude Code, Codex, or Antigravity
                    </Text>
                  </Stack>
                </Box>
                <Box shrink={false}>
                  <Button size="xs" variant="solid" tone="accent" onPress={() => set(activeTab, 'settings')}>
                    Install →
                  </Button>
                </Box>
              </Row>

              {showSshStep ? (
                <Stack gap="sm">
                  <Separator />
                  <Row justify="between" align="center" gap="xs">
                    <Box grow minWidth={0}>
                      <Stack gap="none">
                        <Text size="xs" weight="semibold">
                          2. Connect SSH hosts
                        </Text>
                        <Text size="xs" muted>
                          Optional · {availableSsh.length} discovered from Orca
                        </Text>
                      </Stack>
                    </Box>
                    <Box shrink={false}>
                      <Row gap="xs" align="center">
                        <Button size="xs" variant="ghost" onPress={() => set(dismissedHostNudge, true)}>
                          Not now
                        </Button>
                        <Button size="xs" variant="outline" disabled={busy} onPress={() => set(activeTab, 'hosts')}>
                          Set up
                        </Button>
                      </Row>
                    </Box>
                  </Row>
                </Stack>
              ) : null}
            </Box>
          ) : showSshStep ? (
            /* Hooks already installed: calm dismissible SSH host nudge */
            <Box border radius="md" padding="sm" background="muted" gap="xs">
              <Row justify="between" align="center" gap="xs">
                <Box grow minWidth={0}>
                  <Stack gap="none">
                    <Text size="xs" weight="semibold">
                      Connect {availableSsh.length === 1 ? availableSsh[0]!.name : `${availableSsh.length} SSH hosts`}?
                    </Text>
                    <Text size="xs" muted>
                      Optional · share this queue with agents running over SSH.
                    </Text>
                  </Stack>
                </Box>
                <Box shrink={false}>
                  <Row gap="xs" align="center">
                    <Button size="xs" variant="ghost" onPress={() => set(dismissedHostNudge, true)}>
                      Not now
                    </Button>
                    <Button size="xs" variant="outline" disabled={busy} onPress={() => set(activeTab, 'hosts')}>
                      Set up
                    </Button>
                  </Row>
                </Box>
              </Row>
            </Box>
          ) : null}

          {/* Lanes ready overview */}
          <Box border radius="md" padding="sm" background="card" gap="sm">
            <Row justify="between" align="center" gap="xs">
              <Text size="sm" weight="semibold">
                Lanes ready
              </Text>
              <Button size="xs" variant="ghost" onPress={() => set(activeTab, 'lanes')}>
                Configure →
              </Button>
            </Row>

            <Stack gap="xs">
              {config.lanes.map((lane, idx) => {
                const ruleHint = lane.builtin
                  ? lane.commands.length > 0
                    ? `built-in + ${lane.commands.length} custom`
                    : 'built-in'
                  : lane.commands.length > 0
                    ? lane.commands.slice(0, 2).join(', ')
                    : 'no commands mapped'
                return (
                  <Stack key={lane.id} gap="xs">
                    {idx > 0 ? <Separator /> : null}
                    <Row justify="between" align="center" gap="xs">
                      <Box grow minWidth={0}>
                        <Row gap="xs" align="center">
                          <Text size="xs" weight="semibold">
                            {lane.id}
                          </Text>
                          <Text size="xs" muted truncate>
                            {ruleHint}
                          </Text>
                        </Row>
                      </Box>
                      <Box shrink={false}>
                        <Text size="xs" muted>
                          0 / {lane.slots} {lane.slots === 1 ? 'slot' : 'slots'}
                        </Text>
                      </Box>
                    </Row>
                  </Stack>
                )
              })}
            </Stack>

            {hasAnyHook ? (
              <Stack gap="xs">
                <Separator />
                <Text size="xs" muted>
                  Heavy commands queue automatically across{' '}
                  {fleetOnline === 1 ? 'this machine' : `${fleetOnline} connected hosts`}.
                </Text>
              </Stack>
            ) : null}
          </Box>
        </Stack>
      )}
    </Stack>
  )
}

const BUILTIN_LANE_PREFIXES: Record<'tests' | 'e2e', { prefixes: readonly string[]; note: string }> = {
  tests: {
    prefixes: [
      'npm/pnpm/yarn/bun test|build|typecheck|check|verify|ci',
      'vitest',
      'jest',
      'mocha',
      'node --test',
      'tsc',
      'next build',
      'pytest',
      'cargo test|build|check|clippy|nextest',
      'go test|build|vet',
      'turbo / nx / make',
      'gradle / mvn / dotnet / swift / rspec / phpunit',
    ],
    note: 'Auto-exempts watch/ui modes, --help/--version, and single-file or name-filtered runs.',
  },
  e2e: {
    prefixes: [
      'playwright test',
      'cypress run',
      'npm/pnpm/yarn/bun *e2e*',
      'turbo / nx / make *e2e*',
    ],
    note: 'Matches any test/build script containing e2e, playwright, or cypress (excludes :ui/:headed/:open).',
  },
}

function LanesTab({ data }: { data: PanelStatePayload }) {
  const busy = read(busyAction) !== null
  const cmdDrafts = read(laneCmdDrafts)
  const openAddLane = read(openPrefixInputLane)
  const deletingLaneId = read(confirmDeleteLane)

  const adjustSlots = (lane: QueueLane, delta: number) => {
    const next = Math.max(1, Math.min(64, lane.slots + delta))
    if (next === lane.slots) return
    void runAction(`lane.slots:${lane.id}`, () =>
      plugin.request('lane.save', { lane: { ...lane, slots: next } }),
    )
  }

  const addCmdToLane = (laneId: string, raw: string) => {
    const clean = raw.trim()
    if (!clean) return
    void runAction(`lane.addCmd:${laneId}`, async () => {
      const res = await plugin.request('lane.addCommand', { laneId, command: clean })
      if (res.ok) {
        update(laneCmdDrafts, (prev) => ({ ...prev, [laneId]: '' }))
        set(openPrefixInputLane, null)
      }
      return res
    })
  }

  const onCreateLane = () => {
    const id = read(newLaneId)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
    const slots = Number.parseInt(read(newLaneSlots).trim(), 10)
    if (!id) {
      set(errorBanner, 'Enter a lane name (for example: db-migrate or docker-build).')
      return
    }
    if (!Number.isFinite(slots) || slots < 1 || slots > 64) {
      set(errorBanner, 'Lane slots must be an integer between 1 and 64.')
      return
    }
    const commands = read(newLaneCommands)
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const description = read(newLaneDesc).trim() || undefined
    const lane: QueueLane = { id, slots, commands, ...(description ? { description } : {}) }
    void runAction(`lane.save:${id}`, async () => {
      const res = await plugin.request('lane.save', { lane })
      if (res.ok) {
        set(newLaneId, '')
        set(newLaneSlots, '1')
        set(newLaneCommands, '')
        set(newLaneDesc, '')
      }
      return res
    })
  }

  const addLight = (raw: string) => {
    const clean = raw.trim()
    if (!clean) return
    void runAction('light.add', async () => {
      const res = await plugin.request('light.add', { command: clean })
      if (res.ok) set(newLightCmd, '')
      return res
    })
  }

  return (
    <Stack gap="sm">
      <SharedNotice data={data} />

      {/* Single unified Queue lanes card with hairline-divided rows */}
      <Box border radius="md" padding="sm" background="card" gap="sm">
        <Row justify="between" align="center" gap="xs">
          <Text size="sm" weight="semibold">
            Queue lanes
          </Text>
          <Text size="xs" muted>
            Longer prefixes win
          </Text>
        </Row>

        <Stack gap="sm">
          {data.config.lanes.map((lane, idx) => {
            const cmdVal = cmdDrafts[lane.id] ?? ''
            const isAddingPrefix = openAddLane === lane.id
            const isConfirmingDelete = deletingLaneId === lane.id

            return (
              <Stack key={lane.id} gap="xs">
                {idx > 0 ? <Separator /> : null}

                {/* Lane header: name + kind on left, stepper + optional delete on right */}
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs" align="center">
                    <Text size="sm" weight="semibold">
                      {lane.id}
                    </Text>
                    <Badge tone="neutral">{lane.builtin ? 'built-in' : 'custom'}</Badge>
                  </Row>
                  <Row gap="xs" align="center">
                    <IconButton
                      size="xs"
                      variant="outline"
                      icon="remove"
                      label={`Decrease ${lane.id} slots`}
                      disabled={busy || lane.slots <= 1}
                      onPress={() => adjustSlots(lane, -1)}
                    />
                    <Text size="xs" weight="semibold">
                      {lane.slots} {lane.slots === 1 ? 'slot' : 'slots'}
                    </Text>
                    <IconButton
                      size="xs"
                      variant="outline"
                      icon="add"
                      label={`Increase ${lane.id} slots`}
                      disabled={busy || lane.slots >= 64}
                      onPress={() => adjustSlots(lane, 1)}
                    />
                    {!lane.builtin ? (
                      <Row gap="xs" align="center">
                        <Separator orientation="vertical" />
                        <IconButton
                          size="xs"
                          variant={isConfirmingDelete ? 'outline' : 'ghost'}
                          tone={isConfirmingDelete ? 'danger' : 'neutral'}
                          icon="delete"
                          label={`Delete ${lane.id} lane`}
                          disabled={busy}
                          onPress={() => set(confirmDeleteLane, isConfirmingDelete ? null : lane.id)}
                        />
                      </Row>
                    ) : null}
                  </Row>
                </Row>

                {lane.description ? (
                  <Text size="xs" muted>
                    {lane.description}
                  </Text>
                ) : null}

                {/* Built-in rules for tests / e2e lanes */}
                {lane.builtin ? (
                  <Stack gap="xs">
                    <Text size="xs" muted weight="medium">
                      Built-in prefixes
                    </Text>
                    <Row gap="xs" wrap>
                      {BUILTIN_LANE_PREFIXES[lane.builtin].prefixes.map((rule) => (
                        <Badge key={rule} tone="neutral">
                          {rule}
                        </Badge>
                      ))}
                    </Row>
                    <Text size="xs" muted>
                      {BUILTIN_LANE_PREFIXES[lane.builtin].note}
                    </Text>
                  </Stack>
                ) : null}

                {/* Custom prefix chips + inline Add prefix toggle */}
                <Stack gap="xs">
                  {lane.builtin ? (
                    <Text size="xs" muted weight="medium">
                      Custom prefixes
                    </Text>
                  ) : null}
                  <Row gap="xs" align="center" wrap>
                    {lane.commands.map((cmd) => (
                      <Box
                        key={cmd}
                        direction="row"
                        align="center"
                        gap="xs"
                        paddingX="xs"
                        radius="sm"
                        background="muted"
                        border
                      >
                        <Code>{cmd}</Code>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          icon="close"
                          label={`Remove ${cmd}`}
                          disabled={busy}
                          onPress={() =>
                            void runAction(`lane.rmCmd:${lane.id}`, () =>
                              plugin.request('lane.removeCommand', { laneId: lane.id, command: cmd }),
                            )
                          }
                        />
                      </Box>
                    ))}
                    {!isAddingPrefix ? (
                      <Button
                        size="xs"
                        variant="outline"
                        icon="add"
                        disabled={busy}
                        onPress={() => set(openPrefixInputLane, lane.id)}
                      >
                        Add prefix
                      </Button>
                    ) : null}
                  </Row>
                </Stack>

                {/* On-demand prefix input row — only rendered for the lane being edited */}
                {isAddingPrefix ? (
                  <Row gap="xs" align="center">
                    <Box grow minWidth={0}>
                      <Input
                        label={`Add command to ${lane.id}`}
                        labelHidden
                        placeholder="e.g. pnpm verify — Enter"
                        value={cmdVal}
                        onChange={(v) => update(laneCmdDrafts, (prev) => ({ ...prev, [lane.id]: v }))}
                        onSubmit={(v) => addCmdToLane(lane.id, v)}
                      />
                    </Box>
                    <Button
                      size="xs"
                      variant="solid"
                      tone="accent"
                      disabled={busy || !cmdVal.trim()}
                      onPress={() => addCmdToLane(lane.id, cmdVal)}
                    >
                      Add
                    </Button>
                    <Button size="xs" variant="ghost" onPress={() => set(openPrefixInputLane, null)}>
                      Cancel
                    </Button>
                  </Row>
                ) : null}

                {/* Two-step inline delete confirmation for custom lane */}
                {isConfirmingDelete ? (
                  <ConfirmStrip
                    prompt={`Delete lane "${lane.id}"?`}
                    confirmLabel="Delete"
                    busy={busy}
                    onCancel={() => set(confirmDeleteLane, null)}
                    onConfirm={() => {
                      set(confirmDeleteLane, null)
                      void runAction(`lane.remove:${lane.id}`, () => plugin.request('lane.remove', { laneId: lane.id }))
                    }}
                  />
                ) : null}
              </Stack>
            )
          })}
        </Stack>
      </Box>

      <Collapsible
        title="Create custom lane"
        description="Isolate migrations, Docker builds, or deploys into their own queue."
      >
        <Stack gap="xs">
          <Grid columns={2} gap="xs">
            <Input label="Lane name" placeholder="db-migrate" value={read(newLaneId)} onChange={(v) => set(newLaneId, v)} />
            <Input label="Slots" placeholder="1" value={read(newLaneSlots)} onChange={(v) => set(newLaneSlots, v)} />
          </Grid>
          <Input
            label="Commands (comma-separated)"
            placeholder="pnpm db:migrate, supabase db reset"
            value={read(newLaneCommands)}
            onChange={(v) => set(newLaneCommands, v)}
          />
          <Input
            label="Description (optional)"
            placeholder="Serialize schema migrations"
            value={read(newLaneDesc)}
            onChange={(v) => set(newLaneDesc, v)}
          />
          <Button size="sm" variant="solid" tone="accent" disabled={busy} onPress={onCreateLane}>
            Create lane
          </Button>
        </Stack>
      </Collapsible>

      <Collapsible
        title={`Light exemptions (${data.config.lightCommands.length})`}
        description="Command prefixes that always bypass the queue."
      >
        <Stack gap="xs">
          {data.config.lightCommands.length > 0 ? (
            <Row gap="xs" wrap>
              {data.config.lightCommands.map((cmd) => (
                <Box
                  key={cmd}
                  direction="row"
                  align="center"
                  gap="xs"
                  paddingX="xs"
                  radius="sm"
                  background="muted"
                  border
                >
                  <Code>{cmd}</Code>
                  <IconButton
                    size="xs"
                    variant="ghost"
                    icon="close"
                    label={`Remove ${cmd}`}
                    disabled={busy}
                    onPress={() => void runAction(`light.rm:${cmd}`, () => plugin.request('light.remove', { command: cmd }))}
                  />
                </Box>
              ))}
            </Row>
          ) : null}
          <Row gap="xs" align="center">
            <Box grow minWidth={0}>
              <Input
                label="Exempt command prefix"
                labelHidden
                placeholder="e.g. pnpm build:docs — Enter"
                value={read(newLightCmd)}
                onChange={(v) => set(newLightCmd, v)}
                onSubmit={(v) => addLight(v)}
              />
            </Box>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !read(newLightCmd).trim()}
              onPress={() => addLight(read(newLightCmd))}
            >
              Exempt
            </Button>
          </Row>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

function HostsTab({ data }: { data: PanelStatePayload }) {
  const busy = read(busyAction) !== null
  const brokerPort = data.install.brokerPort
  const localSnap = data.status.hosts.find((h) => h.hostId === 'local')
  const localLabel = shortHostName(localSnap?.hostName ?? 'This machine')

  const { configuredSsh: configuredHosts, availableSsh: availableHosts, fleetOnline, fleetTotal } =
    computeFleetSummary(data)

  const expanded = read(expandedRows)
  const pendingHostAction = read(confirmHostAction)
  const pendingDeleteGroup = read(confirmDeleteGroup)

  const allHostChoices = [
    { id: 'local', name: `${localLabel} (local)` },
    ...data.config.sshHosts.map((h) => ({ id: h.id, name: h.name })),
  ]
  const groupSelectOptions = [
    { value: '', label: 'No group (independent)' },
    ...data.config.hostGroups.map((g) => ({ value: g.id, label: g.name })),
  ]

  const onCreateGroup = () => {
    const name = read(newGroupName).trim()
    if (!name) {
      set(errorBanner, 'Enter a group name (for example: staging-db or ci-cluster).')
      return
    }
    const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
    const hostIds = read(newGroupHosts)
    const slots = parseSlotOverrides(read(newGroupOverrides))
    const group: HostGroupConfig = { id, name, hostIds, ...(slots ? { slots } : {}) }
    void runAction(`group.save:${id}`, async () => {
      const res = await plugin.request('group.save', { group })
      if (res.ok) {
        set(newGroupName, '')
        set(newGroupHosts, [])
        set(newGroupOverrides, '')
      }
      return res
    })
  }

  const onAddHost = () => {
    const name = read(newHostName).trim()
    const sshTarget = read(newHostTarget).trim()
    const portNum = Number.parseInt(read(newHostPort).trim(), 10)
    if (!name || !sshTarget) {
      set(errorBanner, 'Enter both a display name and an SSH target (for example: devbox or ubuntu@10.0.0.5).')
      return
    }
    const id = `ssh:${name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`
    const slots = parseSlotOverrides(read(newHostOverrides))
    const host: SshHostConfig = {
      id,
      name,
      sshTarget,
      remotePort: Number.isFinite(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : 0,
      connectionMode: 'auto',
      enabled: false,
      ...(slots ? { slots } : {}),
    }
    void runAction('ssh.save', async () => {
      const res = await plugin.request('ssh.save', { host })
      if (res.ok) {
        set(newHostName, '')
        set(newHostTarget, '')
        set(newHostOverrides, '')
      }
      return res
    })
  }

  const localGroup = data.config.hostGroups.find((g) => g.hostIds.includes('local'))

  return (
    <Stack gap="sm">
      <SharedNotice data={data} />

      {/* Single unified Connected fleet card */}
      <Box border radius="md" padding="sm" background="card" gap="sm">
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            <Text size="sm" weight="semibold">
              Connected fleet
            </Text>
            <Text size="xs" muted>
              {fleetOnline}/{fleetTotal} online
            </Text>
          </Row>
          <Button
            size="xs"
            variant="ghost"
            icon="refresh"
            tooltip="Discover Orca SSH hosts (also restores hidden hosts)"
            disabled={busy}
            onPress={() => void runAction('ssh.discover', () => plugin.request('ssh.discover'))}
          >
            Discover
          </Button>
        </Row>

        <Separator />

        {/* Local coordinator row */}
        <Stack gap="xs">
          <Row justify="between" align="center" gap="xs">
            <Row gap="xs" align="center" wrap>
              <Text size="sm" weight="medium">
                {localLabel}
              </Text>
              <Badge tone="success">Local broker</Badge>
              {localGroup && data.config.hostScope === 'grouped' ? (
                <Badge tone="neutral">{localGroup.name}</Badge>
              ) : null}
            </Row>
            {brokerPort > 0 ? (
              <Text size="xs" muted>
                :{brokerPort}
              </Text>
            ) : null}
          </Row>
          <Text size="xs" muted>
            Coordinator · {data.config.brokerBind}
          </Text>
          {data.config.hostScope === 'grouped' && data.config.hostGroups.length > 0 ? (
            <Select
              label="Host group"
              value={localGroup?.id ?? ''}
              options={groupSelectOptions}
              onChange={(gid) =>
                void runAction('group.assign:local', () =>
                  plugin.request('group.assignHost', { hostId: 'local', groupId: gid || null }),
                )
              }
            />
          ) : null}
        </Stack>

        {/* Configured SSH host rows */}
        {configuredHosts.map((host) => {
          const live = data.status.hosts.find((h) => h.hostId === host.id)
          const isDirect = live?.connectionMode === 'direct' && Boolean(host.directUrl)
          const tunnelState = live?.tunnelState ?? 'disconnected'
          const activePort = live?.remotePort || host.remotePort
          const statusTone = isDirect
            ? live?.connected
              ? 'success'
              : 'neutral'
            : tunnelState === 'connected'
              ? 'success'
              : tunnelState === 'error'
                ? 'danger'
                : 'neutral'
          const statusLabel = isDirect
            ? 'Direct'
            : tunnelState === 'connected'
              ? `Tunnel${activePort > 0 ? ` :${activePort}` : ''}`
              : tunnelState === 'error'
                ? 'Error'
                : tunnelState === 'connecting'
                  ? 'Connecting'
                  : 'Disconnected'

          const cfgKey = `hostcfg:${host.id}`
          const isCfgOpen = expanded.includes(cfgKey)
          const currentGroup = data.config.hostGroups.find((g) => g.hostIds.includes(host.id))
          const savedMode = host.connectionMode ?? 'auto'
          const targetDraft = read(hostTargetDrafts)[host.id] ?? host.sshTarget
          const modeDraft = read(hostModeDrafts)[host.id] ?? savedMode
          const hostDirty = targetDraft.trim() !== host.sshTarget || modeDraft !== savedMode
          const manualCmd = `ssh -N -R 127.0.0.1:${activePort || 0}:127.0.0.1:${brokerPort || '<port>'} ${host.sshTarget}`
          const isConfirmingHost = pendingHostAction?.hostId === host.id ? pendingHostAction.kind : null

          return (
            <Stack key={host.id} gap="xs">
              <Separator />

              <Row justify="between" align="center" gap="xs">
                <Row gap="xs" align="center" wrap>
                  <Text size="sm" weight="medium">
                    {host.name}
                  </Text>
                  <Badge tone={statusTone}>{statusLabel}</Badge>
                  {currentGroup && data.config.hostScope === 'grouped' ? (
                    <Badge tone="neutral">{currentGroup.name}</Badge>
                  ) : null}
                </Row>
                <Row gap="xs" align="center">
                  {!isDirect && tunnelState !== 'connected' && tunnelState !== 'connecting' ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onPress={() =>
                        void runAction(`ssh.connect:${host.id}`, () => plugin.request('ssh.connect', { hostId: host.id }))
                      }
                    >
                      {tunnelState === 'error' ? 'Reconnect' : 'Connect'}
                    </Button>
                  ) : null}
                  <IconButton
                    size="xs"
                    variant={isCfgOpen ? 'outline' : 'ghost'}
                    icon="settings"
                    label={isCfgOpen ? `Close ${host.name} configuration` : `Configure ${host.name}`}
                    onPress={() => toggleExpanded(cfgKey)}
                  />
                </Row>
              </Row>

              <Row justify="between" align="center" gap="xs" wrap>
                <Box grow minWidth={0}>
                  <Text size="xs" muted truncate>
                    {isDirect ? host.directUrl : host.sshTarget}
                  </Text>
                </Box>
                {host.installedHooks && host.installedHooks.length > 0 ? (
                  <Text size="xs" muted>
                    hooks: {host.installedHooks.join(', ')}
                  </Text>
                ) : null}
              </Row>

              {live?.tunnelError ? (
                <Callout tone="danger" icon="error">
                  <Text size="xs">{live.tunnelError}</Text>
                </Callout>
              ) : null}

              {/* On-demand host configuration drawer */}
              {isCfgOpen ? (
                <Box background="muted" border radius="sm" padding="sm" gap="xs">
                  <Input
                    label="SSH target"
                    placeholder="user@host or ~/.ssh/config alias"
                    value={targetDraft}
                    onChange={(v) => update(hostTargetDrafts, (prev) => ({ ...prev, [host.id]: v }))}
                  />

                  <Select
                    label="Connection mode"
                    value={modeDraft}
                    options={[
                      { value: 'auto', label: 'Auto (direct if reachable, else dynamic tunnel)' },
                      { value: 'direct', label: 'Direct only (no SSH tunnel)' },
                      { value: 'tunnel', label: 'Dynamic SSH tunnel only' },
                    ]}
                    onChange={(mode) => {
                      const nextMode: 'auto' | 'direct' | 'tunnel' =
                        mode === 'direct' || mode === 'tunnel' ? mode : 'auto'
                      update(hostModeDrafts, (prev) => ({ ...prev, [host.id]: nextMode }))
                    }}
                  />

                  {data.config.hostGroups.length > 0 ? (
                    <Select
                      label="Host group"
                      value={currentGroup?.id ?? ''}
                      options={groupSelectOptions}
                      onChange={(gid) =>
                        void runAction(`group.assign:${host.id}`, () =>
                          plugin.request('group.assignHost', { hostId: host.id, groupId: gid || null }),
                        )
                      }
                    />
                  ) : null}

                  {/* Dirty Save/Reset bar inside host drawer */}
                  {hostDirty ? (
                    <Box
                      direction="row"
                      justify="between"
                      align="center"
                      paddingX="sm"
                      paddingY="xs"
                      radius="sm"
                      background="card"
                      border
                      gap="xs"
                    >
                      <Text size="xs" muted>
                        Unsaved host changes
                      </Text>
                      <Row gap="xs" align="center">
                        <Button size="xs" variant="ghost" disabled={busy} onPress={() => clearHostDraft(host.id)}>
                          Reset
                        </Button>
                        <Button
                          size="xs"
                          variant="solid"
                          tone="accent"
                          disabled={busy || !targetDraft.trim()}
                          onPress={() =>
                            void runAction(`ssh.save:${host.id}`, async () => {
                              const res = await plugin.request('ssh.save', {
                                host: {
                                  ...host,
                                  sshTarget: targetDraft.trim(),
                                  connectionMode: modeDraft,
                                  ...(modeDraft === 'tunnel' ? { remotePort: 0 } : {}),
                                },
                              })
                              if (res.ok) clearHostDraft(host.id)
                              return res
                            })
                          }
                        >
                          Save
                        </Button>
                      </Row>
                    </Box>
                  ) : null}

                  <Row justify="between" align="center" gap="xs" wrap>
                    <Row gap="xs" align="center" wrap>
                      <Button
                        size="xs"
                        variant="outline"
                        icon="refresh"
                        disabled={busy || !data.install.cliBundleExists}
                        onPress={() =>
                          void runAction(`ssh.enable:${host.id}`, () => plugin.request('ssh.enable', { hostId: host.id }))
                        }
                      >
                        Re-sync CLI &amp; hooks
                      </Button>
                      {!isDirect && (tunnelState === 'connected' || tunnelState === 'connecting') ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onPress={() =>
                            void runAction(`ssh.disconnect:${host.id}`, () =>
                              plugin.request('ssh.disconnect', { hostId: host.id }),
                            )
                          }
                        >
                          Disconnect
                        </Button>
                      ) : null}
                    </Row>
                    <Row gap="xs" align="center">
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onPress={() =>
                          set(
                            confirmHostAction,
                            isConfirmingHost === 'uninstall' ? null : { hostId: host.id, kind: 'uninstall' },
                          )
                        }
                      >
                        Uninstall
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onPress={() =>
                          set(
                            confirmHostAction,
                            isConfirmingHost === 'remove' ? null : { hostId: host.id, kind: 'remove' },
                          )
                        }
                      >
                        Remove
                      </Button>
                    </Row>
                  </Row>

                  {/* Two-step inline confirmation for Uninstall or Remove */}
                  {isConfirmingHost ? (
                    <ConfirmStrip
                      prompt={
                        isConfirmingHost === 'uninstall'
                          ? `Uninstall remote CLI & hooks on ${host.name}?`
                          : `Remove ${host.name} from Command Queue?`
                      }
                      confirmLabel={isConfirmingHost === 'uninstall' ? 'Uninstall' : 'Remove'}
                      busy={busy}
                      onCancel={() => set(confirmHostAction, null)}
                      onConfirm={() => {
                        const kind = isConfirmingHost
                        set(confirmHostAction, null)
                        if (kind === 'uninstall') {
                          void runAction(`ssh.uninstall:${host.id}`, () =>
                            plugin.request('ssh.uninstall', { hostId: host.id }),
                          )
                        } else {
                          void runAction(`ssh.remove:${host.id}`, () => plugin.request('ssh.remove', { hostId: host.id }))
                        }
                      }}
                    />
                  ) : null}

                  {!isDirect ? (
                    <Stack gap="xs">
                      <Text size="xs" muted>
                        Manual tunnel command
                      </Text>
                      <Code block>{manualCmd}</Code>
                    </Stack>
                  ) : null}
                </Box>
              ) : null}
            </Stack>
          )
        })}
      </Box>

      {/* Available / unconfigured SSH hosts */}
      {availableHosts.length > 0 ? (
        <Collapsible
          title={`Available SSH hosts (${availableHosts.length})`}
          description="Connect remote hosts or hide ones you do not need."
          defaultOpen={configuredHosts.length === 0}
        >
          <Stack gap="xs">
            {availableHosts.map((host, idx) => (
              <Stack key={host.id} gap="xs">
                {idx > 0 ? <Separator /> : null}
                <Row justify="between" align="center" gap="xs">
                  <Box grow minWidth={0}>
                    <Stack gap="none">
                      <Text size="sm" weight="medium">
                        {host.name}
                      </Text>
                      <Text size="xs" muted truncate>
                        {host.sshTarget}
                      </Text>
                    </Stack>
                  </Box>
                  <Box shrink={false}>
                    <Row gap="xs" align="center">
                      <Button
                        size="xs"
                        variant="outline"
                        icon="plug"
                        disabled={busy || !data.install.cliBundleExists}
                        onPress={() =>
                          void runAction(`ssh.enable:${host.id}`, () => plugin.request('ssh.enable', { hostId: host.id }))
                        }
                      >
                        Setup &amp; connect
                      </Button>
                      <IconButton
                        size="xs"
                        variant="ghost"
                        icon="close"
                        label={`Hide ${host.name}`}
                        disabled={busy}
                        onPress={() =>
                          void runAction(`ssh.remove:${host.id}`, () => plugin.request('ssh.remove', { hostId: host.id }))
                        }
                      />
                    </Row>
                  </Box>
                </Row>
              </Stack>
            ))}
          </Stack>
        </Collapsible>
      ) : null}

      {/* Host groups card */}
      {data.config.hostGroups.length > 0 ? (
        <Box border radius="md" padding="sm" background="card" gap="sm">
          <Row justify="between" align="center" gap="xs">
            <Text size="sm" weight="semibold">
              Host groups
            </Text>
            {data.config.hostScope !== 'grouped' ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onPress={() => void runAction('scope.grouped', () => plugin.request('scope.set', { hostScope: 'grouped' }))}
              >
                Use Groups mode
              </Button>
            ) : null}
          </Row>

          <Stack gap="xs">
            {data.config.hostGroups.map((group, idx) => {
              const memberNames = group.hostIds.map((hid) =>
                hid === 'local' ? localLabel : (data.config.sshHosts.find((h) => h.id === hid)?.name ?? hid),
              )
              const overrides = group.slots
                ? Object.entries(group.slots)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ')
                : null
              const isConfirmingGrp = pendingDeleteGroup === group.id

              return (
                <Stack key={group.id} gap="xs">
                  {idx > 0 ? <Separator /> : null}
                  <Row justify="between" align="center" gap="xs">
                    <Box grow minWidth={0}>
                      <Stack gap="none">
                        <Text size="sm" weight="medium">
                          {group.name}
                        </Text>
                        <Text size="xs" muted truncate>
                          {memberNames.length > 0 ? memberNames.join(' · ') : 'No hosts assigned'}
                        </Text>
                      </Stack>
                    </Box>
                    <Box shrink={false}>
                      <Row gap="xs" align="center">
                        {overrides ? (
                          <Text size="xs" muted>
                            {overrides}
                          </Text>
                        ) : null}
                        <IconButton
                          size="xs"
                          variant={isConfirmingGrp ? 'outline' : 'ghost'}
                          tone={isConfirmingGrp ? 'danger' : 'neutral'}
                          icon="delete"
                          label={`Delete group ${group.name}`}
                          disabled={busy}
                          onPress={() => set(confirmDeleteGroup, isConfirmingGrp ? null : group.id)}
                        />
                      </Row>
                    </Box>
                  </Row>

                  {isConfirmingGrp ? (
                    <ConfirmStrip
                      prompt={`Delete group "${group.name}"?`}
                      confirmLabel="Delete"
                      busy={busy}
                      onCancel={() => set(confirmDeleteGroup, null)}
                      onConfirm={() => {
                        set(confirmDeleteGroup, null)
                        void runAction(`group.rm:${group.id}`, () =>
                          plugin.request('group.remove', { groupId: group.id }),
                        )
                      }}
                    />
                  ) : null}
                </Stack>
              )
            })}
          </Stack>
        </Box>
      ) : null}

      <Collapsible
        title="Create host group"
        description="Share one queue per lane across hosts that share a database or staging cluster."
        defaultOpen={data.config.hostScope === 'grouped' && data.config.hostGroups.length === 0}
      >
        <Stack gap="xs">
          <Input label="Group name" placeholder="staging-db" value={read(newGroupName)} onChange={(v) => set(newGroupName, v)} />
          <Stack gap="xs">
            <Text size="xs" muted weight="medium">
              Members
            </Text>
            {allHostChoices.map((hc) => {
              const selected = read(newGroupHosts).includes(hc.id)
              return (
                <Checkbox
                  key={hc.id}
                  label={hc.name}
                  checked={selected}
                  onChange={(checked) =>
                    update(newGroupHosts, (prev) =>
                      checked ? [...new Set([...prev, hc.id])] : prev.filter((x) => x !== hc.id),
                    )
                  }
                />
              )
            })}
          </Stack>
          <Input
            label="Lane slot overrides (optional)"
            placeholder="tests=4, db-migrate=1"
            value={read(newGroupOverrides)}
            onChange={(v) => set(newGroupOverrides, v)}
          />
          <Button size="sm" variant="solid" tone="accent" disabled={busy} onPress={onCreateGroup}>
            Create group
          </Button>
        </Stack>
      </Collapsible>

      <Collapsible title="Add SSH host manually" description="Register any SSH config alias or user@host target.">
        <Stack gap="xs">
          <Input label="Display name" placeholder="build-box" value={read(newHostName)} onChange={(v) => set(newHostName, v)} />
          <Input
            label="SSH target"
            placeholder="ubuntu@build-box or devbox -p 2222"
            value={read(newHostTarget)}
            onChange={(v) => set(newHostTarget, v)}
          />
          <Input
            label="Remote tunnel port (0 = auto; unused if direct)"
            placeholder="0"
            value={read(newHostPort)}
            onChange={(v) => set(newHostPort, v)}
          />
          <Input
            label="Per-host lane slot overrides (optional)"
            placeholder="tests=4, e2e=2"
            value={read(newHostOverrides)}
            onChange={(v) => set(newHostOverrides, v)}
          />
          <Button size="sm" variant="solid" tone="accent" disabled={busy} onPress={onAddHost}>
            Add SSH host
          </Button>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

function SettingsTab({ data }: { data: PanelStatePayload }) {
  const { config, install } = data
  const busy = read(busyAction) !== null

  const minFreeMb = read(draftMinFreeMb) ?? String(config.minFreeMb)
  const stallMinutes = read(draftStallMinutes) ?? String(config.stallMinutes)
  const timeoutMinutes = read(draftTimeoutMinutes) ?? String(config.timeoutMinutes)
  const autoRewrite = read(draftAutoRewrite) ?? config.autoRewriteClaude
  const brokerBind = read(draftBrokerBind) ?? config.brokerBind
  const brokerPort = read(draftBrokerPort) ?? String(config.brokerPort)

  const hasUnsavedPolicy =
    minFreeMb !== String(config.minFreeMb) ||
    stallMinutes !== String(config.stallMinutes) ||
    timeoutMinutes !== String(config.timeoutMinutes) ||
    autoRewrite !== config.autoRewriteClaude
  const hasUnsavedBroker = brokerBind !== config.brokerBind || brokerPort !== String(config.brokerPort)

  const onSave = () => {
    const mem = Number.parseInt(minFreeMb, 10)
    const stall = Number.parseInt(stallMinutes, 10)
    const timeout = Number.parseInt(timeoutMinutes, 10)
    const port = Number.parseInt(brokerPort, 10)
    void runAction('config.save', async () => {
      const res = await plugin.request('config.save', {
        hostScope: config.hostScope,
        minFreeMb: Number.isFinite(mem) && mem >= 0 ? mem : config.minFreeMb,
        stallMinutes: Number.isFinite(stall) && stall >= 0 ? stall : config.stallMinutes,
        timeoutMinutes: Number.isFinite(timeout) && timeout >= 0 ? timeout : config.timeoutMinutes,
        autoRewriteClaude: autoRewrite,
        brokerBind: brokerBind.trim() || '127.0.0.1',
        brokerPort: Number.isFinite(port) && port >= 0 && port <= 65535 ? port : 0,
      })
      if (res.ok) clearPolicyDrafts()
      return res
    })
  }

  const allSsh = config.sshHosts.filter((s) => s.sshTarget.trim().length > 0)
  const activeSsh = allSsh.filter((s) => Boolean(s.remoteSetupAt) || s.enabled)
  const rawTarget = read(hookInstallTarget)
  const validTarget =
    allSsh.length === 0
      ? 'local'
      : rawTarget === 'active' && activeSsh.length > 0
        ? 'active'
        : rawTarget === 'all' || rawTarget === 'local' || allSsh.some((s) => s.id === rawTarget)
          ? rawTarget
          : activeSsh.length > 0
            ? 'active'
            : 'local'
  const targetHost = allSsh.find((s) => s.id === validTarget)
  const targetOptions = [
    ...(activeSsh.length > 0 ? [{ value: 'active', label: `Local + ${activeSsh.length} connected SSH` }] : []),
    { value: 'local', label: 'This machine (local) only' },
    ...allSsh.map((s) => ({
      value: s.id,
      label: s.remoteSetupAt ? `${s.name} (SSH)` : `${s.name} (SSH — setup & install)`,
    })),
    ...(allSsh.length > activeSsh.length
      ? [{ value: 'all', label: `All hosts (local + all ${allSsh.length} SSH)` }]
      : []),
  ]
  const visibleBadgeHosts = targetHost ? [targetHost] : validTarget === 'all' ? allSsh : activeSsh
  const isSingleTarget = Boolean(targetHost) || validTarget === 'local' || visibleBadgeHosts.length === 0

  const onChangeScope = (value: string) => {
    const next: HostScope = value === 'shared' ? 'shared' : value === 'grouped' ? 'grouped' : 'per-host'
    if (next === config.hostScope) return
    void runAction(`scope.set:${next}`, () => plugin.request('scope.set', { hostScope: next }))
  }

  return (
    <Stack gap="md">
      <SharedNotice data={data} />

      {/* Agent hooks card — spacious layout tailored for compact sidebar width */}
      <Box border radius="md" paddingX="sm" paddingY="md" background="card" gap="md">
        <Stack gap="xs">
          <Text size="sm" weight="semibold">
            Agent hooks
          </Text>
          <Text size="xs" muted>
            Intercept heavy commands before tools run.
          </Text>
        </Stack>

        {allSsh.length > 0 ? (
          <Select
            label="Install target"
            value={validTarget}
            options={targetOptions}
            onChange={(v) => set(hookInstallTarget, v)}
          />
        ) : null}

        <Stack gap="md">
          {install.hooks.map((h, idx) => {
            const sshTargetsForCheck =
              validTarget === 'local'
                ? []
                : validTarget === 'active'
                  ? activeSsh
                  : validTarget === 'all'
                    ? allSsh
                    : targetHost
                      ? [targetHost]
                      : []
            const targetFullyInstalled =
              validTarget === 'local'
                ? h.installed && !h.outdated
                : targetHost
                  ? Boolean(targetHost.installedHooks?.includes(h.agent))
                  : h.installed && !h.outdated && sshTargetsForCheck.every((s) => s.installedHooks?.includes(h.agent))
            const targetHasAny =
              validTarget === 'local'
                ? h.installed
                : targetHost
                  ? Boolean(targetHost.installedHooks?.includes(h.agent))
                  : h.installed || sshTargetsForCheck.some((s) => s.installedHooks?.includes(h.agent))
            const agentTitle = h.agent === 'claude' ? 'Claude Code' : h.agent === 'codex' ? 'Codex' : 'Antigravity'
            const relHookPath =
              h.agent === 'claude'
                ? '.claude/settings.json'
                : h.agent === 'codex'
                  ? '.codex/hooks.json'
                  : '.gemini/config/hooks.json'
            const formatRemotePath = (host: SshHostConfig) => {
              const sep = host.platform === 'win32' ? '\\' : '/'
              const rel = host.platform === 'win32' ? relHookPath.replace(/\//g, '\\') : relHookPath
              const base = host.remoteHome ? host.remoteHome.replace(/[\\/]+$/, '') : '~'
              return `${host.name}: ${base}${sep}${rel}`
            }
            const displayPath = targetHost
              ? formatRemotePath(targetHost)
              : isSingleTarget
                ? h.file
                : `~/${relHookPath}`

            const multiTotal = 1 + visibleBadgeHosts.length
            const multiInstalled =
              (h.installed ? 1 : 0) + visibleBadgeHosts.filter((s) => Boolean(s.installedHooks?.includes(h.agent))).length

            const summaryBadgeTone = isSingleTarget
              ? targetHost
                ? targetHasAny
                  ? 'success'
                  : 'neutral'
                : h.installed
                  ? h.outdated
                    ? 'warning'
                    : 'success'
                  : 'neutral'
              : multiInstalled === multiTotal
                ? 'success'
                : multiInstalled > 0
                  ? 'accent'
                  : 'neutral'
            const summaryBadgeLabel = isSingleTarget
              ? targetHost
                ? targetHasAny
                  ? 'Installed'
                  : 'Off'
                : h.installed
                  ? h.outdated
                    ? 'Outdated'
                    : 'Installed'
                  : 'Off'
              : `${multiInstalled}/${multiTotal} hosts`

            return (
              <Stack key={h.agent} gap="sm">
                {idx > 0 ? <Separator /> : null}
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs" align="center" wrap>
                    <Text size="sm" weight="semibold">
                      {agentTitle}
                    </Text>
                    <Badge tone={summaryBadgeTone}>{summaryBadgeLabel}</Badge>
                  </Row>
                  <Box shrink={false}>
                    <Row gap="xs" align="center">
                      <Button
                        size="xs"
                        variant={targetFullyInstalled ? 'outline' : 'solid'}
                        tone={targetFullyInstalled ? 'neutral' : 'accent'}
                        disabled={busy}
                        onPress={() =>
                          void runAction(`hooks.install:${h.agent}`, () =>
                            plugin.request('hooks.install', { agent: h.agent, target: validTarget }),
                          )
                        }
                      >
                        {targetFullyInstalled ? 'Reinstall' : 'Install'}
                      </Button>
                      {targetHasAny ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          tone="neutral"
                          disabled={busy}
                          onPress={() =>
                            void runAction(`hooks.remove:${h.agent}`, () =>
                              plugin.request('hooks.remove', { agent: h.agent, target: validTarget }),
                            )
                          }
                        >
                          Remove
                        </Button>
                      ) : null}
                    </Row>
                  </Box>
                </Row>

                {!isSingleTarget ? (
                  <Row gap="xs" wrap>
                    <Badge tone={h.installed ? (h.outdated ? 'warning' : 'success') : 'neutral'}>
                      {h.installed ? (h.outdated ? 'local (outdated)' : 'local') : 'local (off)'}
                    </Badge>
                    {visibleBadgeHosts.map((s) => {
                      const hasRemote = Boolean(s.installedHooks?.includes(h.agent))
                      return (
                        <Badge key={s.id} tone={hasRemote ? 'success' : 'neutral'}>
                          {hasRemote ? s.name : `${s.name} (off)`}
                        </Badge>
                      )
                    })}
                  </Row>
                ) : null}

                <Text size="xs" muted truncate>
                  {displayPath}
                </Text>
              </Stack>
            )
          })}
        </Stack>
      </Box>

      {/* Queue scope card (moved from Queue tab since it changes infrequently) */}
      <Box border radius="md" paddingX="sm" paddingY="md" background="card" gap="sm">
        <Stack gap="none">
          <Text size="sm" weight="semibold">
            Queue scope
          </Text>
          <Text size="xs" muted>
            Choose how queue slots are shared across connected machines.
          </Text>
        </Stack>
        <RadioGroup
          label="Queue scope"
          labelHidden
          value={config.hostScope}
          disabled={busy}
          options={[
            {
              value: 'per-host',
              label: 'Per host',
              description: 'Each machine runs its own independent queue.',
            },
            {
              value: 'grouped',
              label: 'Host groups',
              description: `Hosts in a group share slots (${config.hostGroups.length} ${config.hostGroups.length === 1 ? 'group' : 'groups'}).`,
            },
            {
              value: 'shared',
              label: 'All hosts',
              description: 'One shared pool across local and all SSH hosts.',
            },
          ]}
          onChange={onChangeScope}
        />
      </Box>

      {/* Queue policy card — uncramped vertical + 2-col layout for compact widths */}
      <Box border radius="md" paddingX="sm" paddingY="md" background="card" gap="md">
        <Row justify="between" align="center" gap="xs">
          <Text size="sm" weight="semibold">
            Queue policy
          </Text>
          <Text size="xs" muted>
            0 disables limit
          </Text>
        </Row>

        <Switch
          label="Rewrite heavy commands in place (Claude & Antigravity)"
          checked={autoRewrite}
          onChange={(checked) => set(draftAutoRewrite, checked)}
        />

        <Separator />

        <Stack gap="sm">
          <Input label="Min free RAM (MB)" value={minFreeMb} onChange={(v) => set(draftMinFreeMb, v)} />
          <Grid columns={2} gap="sm">
            <Input label="Stall warn (min)" value={stallMinutes} onChange={(v) => set(draftStallMinutes, v)} />
            <Input label="Timeout (min)" value={timeoutMinutes} onChange={(v) => set(draftTimeoutMinutes, v)} />
          </Grid>
        </Stack>

        {hasUnsavedPolicy ? (
          <Box
            direction="row"
            justify="between"
            align="center"
            paddingX="sm"
            paddingY="xs"
            radius="sm"
            background="muted"
            border
            gap="xs"
          >
            <Text size="xs" muted>
              Unsaved policy changes
            </Text>
            <Row gap="xs" align="center">
              <Button size="xs" variant="ghost" disabled={busy} onPress={clearPolicyDrafts}>
                Reset
              </Button>
              <Button size="xs" variant="solid" tone="accent" disabled={busy} onPress={onSave}>
                Save policy
              </Button>
            </Row>
          </Box>
        ) : null}
      </Box>

      {/* CLI launcher, skill & broker networking */}
      <Collapsible
        title="CLI launcher, skill & broker"
        description={
          install.brokerPort > 0
            ? `Listening on ${config.brokerBind}:${install.brokerPort}`
            : 'Local CLI launcher, agent skill & broker networking'
        }
      >
        <Stack gap="sm">
          <Row justify="between" align="center" gap="xs">
            <Box grow minWidth={0}>
              <Stack gap="none">
                <Text size="xs" weight="medium">
                  Local CLI launcher
                </Text>
                <Text size="xs" muted truncate>
                  {install.launcher.path}
                </Text>
              </Stack>
            </Box>
            <Box shrink={false}>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onPress={() => void runAction('install.launcher', () => plugin.request('install.launcher'))}
              >
                {install.launcher.installed ? (install.launcher.outdated ? 'Update' : 'Reinstall') : 'Install'}
              </Button>
            </Box>
          </Row>

          <Separator />

          <Row justify="between" align="center" gap="xs">
            <Box grow minWidth={0}>
              <Stack gap="none">
                <Text size="xs" weight="medium">
                  Agent skill
                </Text>
                <Text size="xs" muted truncate>
                  {install.skill.path}
                </Text>
              </Stack>
            </Box>
            <Box shrink={false}>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onPress={() => void runAction('install.skill', () => plugin.request('install.skill'))}
              >
                {install.skill.installed ? 'Reinstall' : 'Install'}
              </Button>
            </Box>
          </Row>

          <Separator />

          <Stack gap="xs">
            {install.brokerUrl ? (
              <Text size="xs" muted>
                Broker URL: {install.brokerUrl}
              </Text>
            ) : null}
            <Grid columns={2} gap="xs">
              <Input label="Broker bind" value={brokerBind} onChange={(v) => set(draftBrokerBind, v)} />
              <Input label="Broker port (0=auto)" value={brokerPort} onChange={(v) => set(draftBrokerPort, v)} />
            </Grid>
            {hasUnsavedBroker ? (
              <Box
                direction="row"
                justify="between"
                align="center"
                paddingX="sm"
                paddingY="xs"
                radius="sm"
                background="muted"
                border
                gap="xs"
              >
                <Text size="xs" muted>
                  Unsaved broker changes
                </Text>
                <Row gap="xs" align="center">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => {
                      set(draftBrokerBind, null)
                      set(draftBrokerPort, null)
                    }}
                  >
                    Reset
                  </Button>
                  <Button size="xs" variant="solid" tone="accent" disabled={busy} onPress={onSave}>
                    Save
                  </Button>
                </Row>
              </Box>
            ) : null}
          </Stack>
        </Stack>
      </Collapsible>

      {/* Danger zone — consistent Cancel (left) -> Confirm (right) order */}
      <Collapsible
        title="Uninstall everything"
        description="Remove hooks, skill, launcher & ~/.agents/command-queue here and on every set-up SSH host."
      >
        {read(confirmUninstall) ? (
          <ConfirmStrip
            prompt="Remove hooks, launcher & queue state here and on every set-up SSH host?"
            confirmLabel="Confirm uninstall"
            busy={busy}
            onCancel={() => set(confirmUninstall, false)}
            onConfirm={() => {
              set(confirmUninstall, false)
              void runAction('uninstall.all', () => plugin.request('uninstall.all'))
            }}
          />
        ) : (
          <Button size="sm" variant="outline" tone="danger" disabled={busy} onPress={() => set(confirmUninstall, true)}>
            Uninstall everything
          </Button>
        )}
      </Collapsible>
    </Stack>
  )
}

export default function Panel() {
  const data = read(panelState)
  const err = read(errorBanner)
  const busy = read(busyAction)

  if (!data) {
    return (
      <Box gap="sm" padding="md">
        <Row gap="xs" align="center">
          <Spinner label="Loading Command Queue" />
          <Text muted>Connecting to queue broker…</Text>
        </Row>
        {err ? (
          <Callout tone="danger" title="Could not load queue" icon="error">
            {err}
          </Callout>
        ) : null}
      </Box>
    )
  }

  const totalBusy = data.status.queues.reduce((sum, q) => sum + q.holders.length, 0)
  const totalWaiting = data.status.queues.reduce((sum, q) => sum + q.waiters.length, 0)
  const stalled = data.status.queues.some((q) => q.holders.some((h) => h.stalled))
  const hasAnyHook = hasAnyInstalledHook(data)
  const { fleetOnline, fleetTotal } = computeFleetSummary(data)

  const hostsTabLabel = fleetOnline < fleetTotal ? `Hosts (${fleetOnline}/${fleetTotal})` : 'Hosts'

  return (
    <Box gap="sm" padding="none">
      {/* Compact top header */}
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center">
          <Heading level={2}>Command Queue</Heading>
          {stalled ? (
            <Badge tone="warning">Stalled</Badge>
          ) : totalBusy > 0 ? (
            <Badge tone="accent">
              {totalBusy} active{totalWaiting > 0 ? ` · ${totalWaiting} queued` : ''}
            </Badge>
          ) : !hasAnyHook ? (
            <Badge tone="neutral">Setup needed</Badge>
          ) : (
            <Badge tone="neutral">Idle</Badge>
          )}
        </Row>
        <IconButton
          size="sm"
          variant="ghost"
          icon="refresh"
          label="Refresh queue state"
          disabled={busy !== null}
          onPress={() => void runAction('refresh', () => plugin.request('state.refresh'))}
        />
      </Row>

      {/* Compact text-only tabs so all 4 fit cleanly at narrow (~320px) sidebar widths */}
      <Tabs label="Command Queue sections" value={read(activeTab)} onChange={(v) => set(activeTab, v)}>
        <Tab value="queue" label={totalBusy + totalWaiting > 0 ? `Queue (${totalBusy + totalWaiting})` : 'Queue'}>
          <QueueTab data={data} />
        </Tab>
        <Tab value="lanes" label="Lanes">
          <LanesTab data={data} />
        </Tab>
        <Tab value="hosts" label={hostsTabLabel}>
          <HostsTab data={data} />
        </Tab>
        <Tab value="settings" label="Settings">
          <SettingsTab data={data} />
        </Tab>
      </Tabs>
    </Box>
  )
}
