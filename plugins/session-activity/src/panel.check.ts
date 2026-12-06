import { defineCheck } from 'orca/testing'
import { empty } from './scenarios/empty'
import { shell } from './scenarios/shell'
import { statusBar } from './scenarios/status-bar'

export default defineCheck({ ...empty, ...shell, ...statusBar })
