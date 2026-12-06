// Spike #18 probe panel: press Run probe to see what the worker's execFile calls returned.
import { atom, Button, Heading, plugin, read, set, Stack, Text } from 'orca'

const lines = atom<string[]>([])

type Result = { cmd: string; ms: number; ok: boolean; bytes: number; code?: string | number; error?: string }

const line = (r: Result): string =>
  `${r.ok ? 'ok' : 'FAIL'} ${r.ms} ms ${r.bytes} B: ${r.cmd}${r.code ? ` code ${r.code}` : ''}${r.error ? ` (${r.error})` : ''}`

async function probe(): Promise<void> {
  set(lines, ['running...'])
  const answer = await plugin.request('cli.probe', {})
  set(lines, [
    `node ${answer.node}, electron ${answer.electron ?? 'none'}`,
    `PATH ${answer.path}`,
    ...answer.results.map((r) => line(r)),
    ...answer.fallbacks.map((r) => `fallback ${line(r)}`),
  ])
}

export default function Panel() {
  return (
    <Stack gap="md">
      <Heading>CLI probe</Heading>
      <Button onPress={probe}>Run probe</Button>
      {read(lines).map((line) => (
        <Text size="xs">{line}</Text>
      ))}
    </Stack>
  )
}
