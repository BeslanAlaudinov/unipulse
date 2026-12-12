import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { classifyAppeals, groupIncidents } from '../src/analysis.ts'
import { type Department } from '../src/data.ts'
import { clarify } from './semantic-analysis.ts'
import type { ReportImport } from './import-progress.ts'
import { ModelError, openAIKey } from './model.ts'

// The HTTP thread remains available while a new import is classified.
const { appeals, departments, database, semantic } = workerData
const report:ReportImport = progress => parentPort!.postMessage({progress})
report({step:'topics',status:'active',detail:'Определяем темы обращений по справочнику.'})
const sources = classifyAppeals(appeals)
report({step:'topics',status:'done',detail:`Проверено обращений с учётом ранее загруженных: ${sources.length}.`})
const cache = new DatabaseSync(database)
try {
  const findings = await clarify(sources, departments, cache, Boolean(openAIKey && semantic),report)
  report({step:'groups',status:'active',detail:'Сопоставляем новые обращения с существующими проблемами.'})
  const groups = groupIncidents(sources, departments)
  for (const group of groups) {
    const source = group.sources.find(s => findings.has(s.id))
    const finding = source && findings.get(source.id)
    if (!source || !finding) continue
    group.evidence.push(source.id + ' — «' + finding.quote + '»')
    group.aiEvidence = {id: source.id, quote: finding.quote}
    if (group.signal !== 'other') continue
    group.title = finding.title
    group.recommendation = finding.action
    const owner = (departments as Department[]).find(d => d.id === finding.department)
    if (owner && !group.ownerId) {
      group.ownerId = owner.id
      group.department = owner.name
      group.departmentUrl = owner.url
    }
  }
  parentPort!.postMessage({groups})
} catch (error) {
  if (!(error instanceof ModelError)) throw error
  parentPort!.postMessage({error: error.message})
} finally {
  cache?.close()
}
