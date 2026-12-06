import { Button, Card, Text } from 'orca'
import type { StartEpicProps } from './seams'

// Placeholder: #15 replaces this file with the button and its form.
export function StartEpic({ placement, open, onOpenChange }: StartEpicProps) {
  if (placement === 'button') {
    return (
      <Button size="xs" variant="outline" onPress={() => onOpenChange(!open)}>
        Start epic
      </Button>
    )
  }
  if (placement === 'form' && !open) return null
  return (
    <Card title="Start epic">
      <Text muted size="xs">The form arrives with #15.</Text>
    </Card>
  )
}
