export type Appeal = {
  id: string
  text: string
  role?: string
  channel?: string
  time: number | null
  building: string
  room: string
}

export type Department = { id: string; name: string; scope: string; responsibilities: string; url: string }
export type ImportIssue = { row: number; message: string }
export type Imported<T> = { name: string; rows: T[]; issues: ImportIssue[] }
export type Source = Appeal & { signal: string; inferred?: boolean }

export type Incident = {
  id: string
  title: string
  category: string
  type?: string
  signal: string
  service: string
  building: string
  room: string
  start: number | null
  end: number | null
  sources: Source[]
  department: string
  ownerId: string
  departmentUrl?: string
  recommendation: string
  evidence: string[]
  aiEvidence?: {id: string; quote: string}
}

const day = 86_400_000
const normalize = (value: string) => value.toLowerCase().replace(/ё/g, 'е').trim()
const headerKey = (value: string) => normalize(value).replace(/[^a-zа-я0-9]+/g, '')
export const integer = new Intl.NumberFormat('ru-RU')
export const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' })
export const fullDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
export const clockTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })

export function plural(count: number, words: [string, string, string]) {
  const mod100 = count % 100
  const mod10 = count % 10
  return `${integer.format(count)} ${words[mod100 >= 11 && mod100 <= 14 ? 2 : mod10 === 1 ? 0 : mod10 >= 2 && mod10 <= 4 ? 1 : 2]}`
}

export function locationOf(item: { building: string; room: string }) {
  return [item.building, item.room && `ауд. ${item.room}`].filter(Boolean).join(', ') || 'Место не указано'
}

export function interval(start: number | null, end: number | null) {
  if (start === null || end === null) return 'Время не указано'
  if (start === end) return `${shortDate.format(start)}, ${clockTime.format(start)}`
  return Math.floor(start / day) === Math.floor(end / day)
    ? `${shortDate.format(start)}, ${clockTime.format(start)}–${clockTime.format(end)}`
    : `${shortDate.format(start)}, ${clockTime.format(start)} — ${shortDate.format(end)}, ${clockTime.format(end)}`
}

export function redact(value: string) {
  return value
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[Контакт]')
    .replace(/(?<!\d)(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)/g, '[Контакт]')
    .replace(/((?:ФИО|Меня зовут|Мое имя|Моё имя)\s*[:—-]?\s*)([А-ЯЁ][а-яё-]+(?:\s+[А-ЯЁ][а-яё-]+){0,2})/g, '$1[Имя]')
    .replace(/(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+(?:вич|вна)(?![а-яё])/g, '[Имя]')
}

export function readCsv(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return new TextDecoder('windows-1251').decode(buffer)
  }
}

export function parseCsv(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '').trimStart()
  const heading = text.split(/\r?\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, '')
  const separator = [',', ';', '\t'].sort((a, b) => heading.split(b).length - heading.split(a).length)[0]
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === '"' && quoted && text[i + 1] === '"') {
      field += '"'
      i += 1
    } else if (char === '"' && (quoted || field === '')) {
      quoted = !quoted
    } else if (!quoted && (char === '\n' || char === '\r' || char === separator)) {
      row.push(field.trim())
      field = ''
      if (char === separator) continue
      if (char === '\r' && text[i + 1] === '\n') i += 1
      rows.push(row)
      row = []
    } else {
      field += char
    }
  }
  if (quoted) throw new Error('В CSV есть незакрытая кавычка. Проверьте файл и загрузите его снова.')
  if (field || row.length) rows.push([...row, field.trim()])
  if (!rows[0]?.some(Boolean)) throw new Error('Файл пуст. Добавьте заголовки колонок и данные.')
  return rows
}

function columns(header: string[]) {
  const keys = header.map(headerKey)
  function index(aliases: string[]) {
    return keys.findIndex((key) => aliases.map(headerKey).includes(key))
  }
  return {
    index,
    value: (row: string[], aliases: string[]) => row[index(aliases)]?.trim() ?? '',
  }
}

export function parseTime(value: string): number | null {
  if (!value.trim()) return null
  const ru = value.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  if (ru || iso) {
    const [, y, m, d, h = '0', min = '0', s = '0'] = iso ?? [ru![0], ru![3], ru![2], ru![1], ru![4], ru![5], ru![6]]
    const time = Date.UTC(+y, +m - 1, +d, +h, +min, +s)
    const date = new Date(time)
    return date.getUTCMonth() === +m - 1 && date.getUTCDate() === +d && date.getUTCHours() === +h && date.getUTCMinutes() === +min && date.getUTCSeconds() === +s ? time : null
  }
  if (/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const time = Date.parse(value)
    return Number.isNaN(time) ? null : time + 3 * 3_600_000
  }
  return null
}

export function importAppeals(name: string, raw: string, identify?: (provided: string, row: Appeal, line: number) => string): Imported<Appeal> {
  const [header, ...rows] = parseCsv(raw)
  const { index, value } = columns(header)
  const textAliases = ['text', 'content', 'description', 'appeal', 'message', 'текст', 'текст обращения', 'сообщение', 'описание', 'обращение']
  if (index(textAliases) < 0) throw new Error('В файле нет колонки «Текст». Добавьте её и загрузите файл снова.')
  const items: Appeal[] = []
  const issues: ImportIssue[] = []
  const seenIds = new Set<string>()
  rows.forEach((row, index) => {
    const number = index + 2
    if (!row.some(Boolean)) return
    const sourceText = value(row, textAliases)
    if (!sourceText) {
      issues.push({ row: number, message: 'Обращение пропущено: пустой текст.' })
      return
    }
    const providedId = redact(value(row, ['id', 'appeal_id', 'source_id', 'ид', 'номер', 'номер обращения']))
    let id = providedId || `CSV-${number}`
    if (!identify && providedId && seenIds.has(providedId)) {
      issues.push({ row: number, message: 'Повторяющийся ID. Строке присвоен номер для проверки.' })
      id = `CSV-${number}`
    }
    while (!identify && seenIds.has(id)) id = `${id}-${number}`
    seenIds.add(id)
    const dateValue = value(row, ['date', 'дата'])
    const timeValue = value(row, ['time', 'время'])
    const stamp = value(row, ['created_at', 'timestamp', 'datetime', 'date_time', 'дата и время', 'дата обращения', 'создано']) || [dateValue, timeValue].filter(Boolean).join(' ')
    const time = parseTime(stamp)
    if (stamp && time === null) issues.push({ row: number, message: 'Дата не распознана. Текст принят без времени.' })
    const text = redact(sourceText)
    const building = redact(value(row, ['building', 'campus', 'building_name', 'корпус', 'здание', 'кампус']))
    const room = redact(value(row, ['room', 'auditorium', 'room_number', 'location', 'аудитория', 'кабинет', 'номер аудитории']))
    const item = { id, text, time, building, room, role: redact(value(row, ['author_role'])), channel: redact(value(row, ['channel'])) }
    if (identify) item.id = identify(providedId, item, number)
    items.push(item)
  })
  if (!items.length) throw new Error('Не найдено строк с текстом обращения. Проверьте содержимое CSV.')
  return { name, rows: items, issues }
}

export function importFile(name: string, buffer: ArrayBuffer): Imported<Appeal> {
  const extension = name.match(/\.([^.]+)$/)?.[1]?.toLowerCase()
  if (extension && !['csv', 'tsv', 'txt'].includes(extension)) {
    throw new Error('Поддерживаются CSV, TSV и TXT. Сохраните документ в одном из этих форматов и загрузите его снова.')
  }
  if (buffer.byteLength > 10_000_000) throw new Error('Файл больше 10 МБ. Разделите его на несколько файлов.')
  const text = readCsv(buffer)
  if (/[\u0000-\u0008\u000e-\u001a]/u.test(text)) throw new Error('Файл не содержит читаемый текст. Сохраните его как CSV или TXT.')
  if (extension !== 'txt') return importAppeals(name, text)
  const rows = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (!rows.length) throw new Error('Файл пуст. Добавьте одно обращение на строку.')
  return {
    name, issues: [],
    rows: rows.map((line, index) => ({ id: `TXT-${index + 1}`, text: redact(line), time: null, building: '', room: '' })),
  }
}

function csvCell(value: string | number, protectFormula: boolean) {
  const raw = String(value)
  const text = protectFormula && /^[\s\uFEFF]*[=+@-]/.test(raw) ? `'${raw}` : raw
  return `"${text.replace(/"/g, '""')}"`
}

export function csvFile(rows: (string | number)[][], protectFormula = false) {
  return `\uFEFF${rows.map((row) => row.map((value) => csvCell(value, protectFormula)).join(';')).join('\r\n')}`
}


