import { Link, Text, atom, plugin, read, update } from 'orca'

/** Links Orca's browser did not open, by url: from then on they are plain links, which the system browser opens. Not persisted. */
const failedAtom = atom<Record<string, boolean>>({})

/** Urls on their way to Orca: a second press meanwhile would open a second tab. */
const pending = new Set<string>()

async function open(url: string) {
  if (pending.has(url)) return
  pending.add(url)
  const opened = await plugin.request('link.open', { url }).then((answer) => answer.opened, () => false)
  pending.delete(url)
  if (!opened) update(failedAtom, (m) => ({ ...m, [url]: true }))
}

/** A web link that opens in Orca's browser. The host gives `href` to the system browser and needs a press for it, so the fallback is a second press. */
export function WebLink({ href, children }: { href: string; children: string }) {
  if (!read(failedAtom)[href]) return <Link onPress={() => void open(href)}>{children}</Link>
  return (
    <>
      <Link href={href}>{children}</Link>
      <Text size="xs" tone="warning">Orca couldn't open it. Press again for your browser.</Text>
    </>
  )
}
