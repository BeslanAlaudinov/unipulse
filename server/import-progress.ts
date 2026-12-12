export type ImportStep = 'file' | 'duplicates' | 'topics' | 'ai' | 'groups' | 'save'
export type ImportUpdate = {
  step: ImportStep
  status: 'active' | 'done' | 'skipped'
  detail: string
}
export type ReportImport = (update: ImportUpdate) => void
