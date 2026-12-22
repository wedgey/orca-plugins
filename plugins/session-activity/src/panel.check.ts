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

export default defineCheck({ ...empty, ...epicEnd, ...jiraEpic, ...reply, ...runCard, ...shell, ...startEpic, ...statusBar, ...ticketRow, ...workScenarios })
