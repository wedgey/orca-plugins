import type { CheckScenario } from 'orca/testing'

/** `empty` never answers epics.get, so it shows the first-load spinner; `empty-activity` is the panel with no epic. */
export const empty: Record<string, CheckScenario> = { empty: {}, 'empty-activity': { requests: { 'epics.get': { epics: [], runs: [], workspaces: [], lanes: { inUse: 0, cap: 3 }, activity: [] } } } }
