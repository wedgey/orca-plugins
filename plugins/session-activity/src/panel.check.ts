import { defineCheck } from 'orca/testing'
import { epicEnd } from './scenarios/epic-end'
import { empty } from './scenarios/empty'
import { jiraEpic } from './scenarios/jira'
import { reply } from './scenarios/reply'
import { runCard } from './scenarios/run-card'
import { shell } from './scenarios/shell'
import { startEpic } from './scenarios/start-epic'
import { statusBar } from './scenarios/status-bar'
import { ticketRow } from './scenarios/ticket-row'
import { workScenarios } from './scenarios/work'

const all = { ...empty, ...epicEnd, ...jiraEpic, ...reply, ...runCard, ...shell, ...startEpic, ...statusBar, ...ticketRow, ...workScenarios }

/** `orca plugin check` stops after 60 s for all scenarios together, so `npm run check` runs them in thirds; without CHECK_THIRD every scenario runs. */
const third = process.env.CHECK_THIRD
export default defineCheck(third ? Object.fromEntries(Object.entries(all).filter((_, i) => i % 3 === Number(third))) : all)
