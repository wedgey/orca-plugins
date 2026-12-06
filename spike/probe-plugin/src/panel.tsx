// Spike #18 probe panel: press Run probe to see what the worker's execFile calls returned.
import { atom, Button, Heading, plugin, read, set, Stack, Text } from 'orca'

const lines = atom<string[]>([])

async function probe(): Promise<void> {
  set(lines, ['running...'])
  const answer = await plugin.request('cli.probe', {})
  set(lines, [
    `node ${answer.node}, electron ${answer.electron ?? 'none'}`,
    `PATH ${answer.path}`,
    ...[...answer.results, ...answer.fallbacks].map((r) => `${r.ok ? 'ok' : 'FAIL'} ${r.ms} ms ${r.bytes} B: ${r.cmd}${r.error ? ` (${r.error})` : ''}`),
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
