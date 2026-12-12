import { classifyType } from './types.ts'
import { catalog } from './catalog.ts'
import {
  locationOf,
  plural,
  type Appeal,
  type Department,
  type Incident,
  type Source,
} from './data.ts'

const hour = 3_600_000
const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[‐‑–—]/g, '-')
const byKey = new Map(catalog.map((topic) => [topic.key, topic]))
const dayOf = (time: number) => Math.floor(time / (24 * hour))
function terms(text: string) {
  const cleaned = normalized(text).replace(
    /подскажите|пожалуйста|пожалуста|проверьте|здравствуйте|можно проверить|куда обратиться|добрый день|проблема пока сохраняется/g,
    ' ',
  )
  const features = new Set<string>()
  for (const word of cleaned.match(/[а-яa-z]{3,}/g) ?? []) {
    for (let i = 0; i <= word.length - 3; i++) features.add(word.slice(i, i + 3))
  }
  return features
}

// Compare unrecognised wording with labelled messages in the same import using IDF-weighted character trigrams.
export function classifyAppeals(appeals: Appeal[]): Source[] {
  const knownBuildings = [...new Set(appeals.map((row) => row.building).filter(Boolean))]
  const sources = appeals.map((row) => {
    const text = normalized(row.text)
    const buildingId = row.text.match(/[Кк]орпус[ае]?\s*№?\s*([А-ЯA-Z]|\d{1,2})(?=[\s,.!?]|$)/)?.[1]?.toLowerCase()
    const parsedBuilding = buildingId ? 'Корпус ' + buildingId.toUpperCase() : ''
    const building = row.building || (parsedBuilding && (knownBuildings.find(
      (name) => normalized(name) === normalized(parsedBuilding) || normalized(name) === buildingId
    ) ?? parsedBuilding))
    const room =
      row.room ||
      text.match(
        /(?:аудитори[ияюе]?|кабинет[ае]?|класс[ае]?|ауд\.|каб\.|в)\s*№?\s*(\d{1,3}-\d{2}|\d{3})(?![\d.])/i,
      )?.[1] ||
      text.match(/\b(\d{1,2}-\d{2})(?:-й)?\b/)?.[1] ||
      ''
    const signal = catalog.find((topic) => topic.match.test(text))?.key ?? 'other'
    return { ...row, building, room, signal, inferred: false }
  })
  const features = sources.map((row) => terms(row.text))
  const freq = new Map<string, number>()
  for (const set of features) for (const word of set) freq.set(word, 1 + (freq.get(word) ?? 0))
  const weights = new Map([...freq].map(([key, count]) => [key, Math.log(1 + sources.length / count) ** 2]))
  const length = features.map((set) => Math.sqrt([...set].reduce((sum, key) => sum + weights.get(key)!, 0)))
  const labelled = sources.map((row, index) => ({ row, index })).filter((x) => x.row.signal !== 'other')
  sources.forEach((row, i) => {
    if (row.signal !== 'other' || features[i].size < 9) return
    const scores = new Map<string, number>()
    for (const { row: reference, index } of labelled) {
      let dot = 0
      for (const term of features[i]) if (features[index].has(term)) dot += weights.get(term)!
      const score = dot / (length[i] * length[index])
      scores.set(reference.signal, Math.max(scores.get(reference.signal) ?? 0, score))
    }
    const best = [...scores].sort((a, b) => b[1] - a[1])
    if (best[0] && best[0][1] > 0.52 && best[0][1] - (best[1]?.[1] ?? 0) > 0.14) {
      row.signal = best[0][0]
      row.inferred = true
    }
  })
  return sources.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || a.id.localeCompare(b.id))
}

function unique(rows: Source[], field: 'building' | 'room') {
  return [...new Set(rows.map((row) => row[field]).filter(Boolean))]
}

// A likely recipient for an individual request is insufficient evidence to merge it with another request.
const individualRoutes: [RegExp, string][] = [
  [/общежит|душев/, 'D06'],
  [/столовая|столов[ой]|пищеблок|блюд/, 'D09'],
  [/библиотек|читальн|каталог.{0,18}(книг|учебник)/, 'D07'],
  [/тезис|конференц|семинар/, 'D08'],
  [/стипенди|социальн.{0,10}поддерж/, 'D05'],
  [/справк|личном деле|приказа о зачислении|восстановлении после/, 'D04'],
  [/(?:монитор|диспле[йяеу])(?![а-я]*инг)|электронн.{0,8}табло|информационн.{0,8}экран/, 'D12'],
  [/(?:доск[аиеу]|досок).{0,32}(?:стен|креплен|отвали)|доводчик|дверн.{0,10}(?:замок|ручк|петл)|(?:табличк|вывеск|указател).{0,32}(?:кабинет|аудитор|корпус)/, 'D02'],
  [/мест.{0,30}групп|расписан|дистанционное занятие|рабочую программу|задолженности по|аудитори.{0,30}групп/, 'D03'],
  [/bluetooth|клавиатур|мышь|флешк|наушник|принтер/, 'D12'],
  [/трещин|жалюзи|ручка двери|дверь|шатается|отклеилась/, 'D02'],
  [/хочется|предлагаю|было бы удобно/, 'D10'],
  [/личный кабинет|ucomplex/, 'D11'],
]

function context(row: Source) {
  const text = normalized(row.text)
  if (['certificate', 'transcript'].includes(row.signal)) {
    const numeric = text.match(/\b(\d{1,2})[./](\d{1,2})(?!\d)/)
    if (numeric) return Number(numeric[1]) + '/' + Number(numeric[2])
    const months = [
      'январ',
      'феврал',
      'март',
      'апрел',
      'мая',
      'июн',
      'июл',
      'август',
      'сентябр',
      'октябр',
      'ноябр',
      'декабр',
    ]
    const date = text.match(/\b(\d{1,2})\s+([а-я]+)/)
    const month = date ? months.findIndex((word) => date[2].startsWith(word)) : -1
    return date && month >= 0 ? Number(date[1]) + '/' + (month + 1) : ''
  }
  if (row.signal === 'money')
    return text.match(/январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр/)?.[0] ?? ''
  if (['materials', 'exam', 'timetable'].includes(row.signal))
    return text.match(/[а-я]{2,4}-\d{2}/)?.[0] ?? ''
  return ''
}

function compatible(group: Source[], row: Source) {
  const first = group[0]
  if (
    row.time === null ||
    first.time === null ||
    dayOf(row.time) !== dayOf(first.time) ||
    Math.abs(row.time - first.time) > 8 * hour
  )
    return false
  const places = unique(group, 'building'),
    rooms = unique(group, 'room')
  if (
    (row.building && places.length && !places.includes(row.building)) ||
    (row.room && rooms.length && !rooms.includes(row.room))
  )
    return false
  const localPortal =
    row.signal === 'portal' &&
    !!row.room &&
    group.some(
      (x) =>
        x.signal === 'network' &&
        x.room === row.room &&
        x.time !== null &&
        Math.abs(row.time! - x.time) < hour,
    )
  if (first.signal !== row.signal && !localPortal) return false
  const anchor = context(row)
  if (anchor && group.some((item) => context(item) && context(item) !== anchor)) return false
  if (!byKey.get(row.signal)?.local && !localPortal) return !row.room || rooms.includes(row.room)
  return !!(
    (row.room && rooms.includes(row.room)) ||
    (row.building && places.includes(row.building) && (!row.room || !rooms.length))
  )
}

export function describe(sources: Source[], departments: Department[], id: string): Incident {
  const sorted = [...sources].sort(
    (a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || a.id.localeCompare(b.id),
  )
  const first = sorted.find((x) => x.signal === 'network') ?? sorted[0]
  const topic = byKey.get(first.signal)
  const buildings = unique(sorted, 'building'),
    rooms = unique(sorted, 'room')
  const building = buildings.length === 1 ? buildings[0] : '',
    room = rooms.length === 1 ? rooms[0] : ''
  const housing = /общежит/i.test(building) && ['D02', 'D06'].includes(topic?.department ?? '')
  const individualOwner = topic
    ? undefined
    : individualRoutes.find(([rule]) => rule.test(normalized(first.text + ' ' + building)))
  const ownerId = housing ? 'D06' : (topic?.department ?? individualOwner?.[1] ?? '')
  const owner = departments.find((d) => d.id === ownerId)
  const start = sorted[0].time,
    end = sorted.at(-1)!.time
  const title =
    topic?.title ??
    first.text.replace(/^(Здравствуйте[,! ]+|Добрый день[.,! ]+)/i, '').split(/(?<=[.!?])\s/)[0]
  const locations = sorted.filter((x) => x.building || x.room).length
  const evidence = [
    topic
      ? 'Общий предмет обращений — ' + title.charAt(0).toLowerCase() + title.slice(1) + '.'
      : 'Содержание требует ручного разбора.',
  ]
  if (sorted.length > 1 && start !== null && end !== null)
    evidence.push(
      plural(sorted.length, ['сообщение', 'сообщения', 'сообщений']) +
        ' за ' +
        plural(Math.round((end - start) / 60000), ['минуту', 'минуты', 'минут']) +
        '.',
    )
  if (locations && (building || room))
    evidence.push(
      locationOf({ building, room }) +
        '. Место указано в ' +
        locations +
        ' из ' +
        sorted.length +
        ' сообщений.',
    )
  if (sorted.some((x) => x.signal !== first.signal))
    evidence.push(
      'Часть сообщений указывает только на недоступность UComplex. Общую причину нужно проверить.',
    )
  return {
    id,
    title,
    signal: first.signal,
    ...classifyType(first.signal),
    service: '',
    building,
    room,
    start,
    end,
    sources: sorted,
    department: owner?.name ?? 'Выбрать подразделение',
    ownerId,
    departmentUrl: owner?.url,
    recommendation:
      topic?.action ??
      (owner
        ? 'Проверить обстоятельства исходного обращения и уточнить необходимое действие.'
        : 'Уточнить обстоятельства обращения и определить ответственного.'),
    evidence,
  }
}

export function groupIncidents(ordered: Source[], departments: Department[]) {
  const groups: Source[][] = []
  const groupsByDay = new Map<number, Source[][]>()
  const roomKey = (row: Source, signal = row.signal) => JSON.stringify([dayOf(row.time!), row.room, signal])
  const buildingsByRoom = new Map<string, Set<string>>()
  for (const row of ordered) {
    if (!row.room || !row.building || row.time === null) continue
    const key = roomKey(row)
    let buildings = buildingsByRoom.get(key)
    if (!buildings) buildingsByRoom.set(key, buildings = new Set())
    buildings.add(row.building)
  }
  const ambiguousRooms = new Set<string>()
  for (const row of ordered) {
    if (!row.room || row.building || row.time === null) continue
    const buildings = new Set(buildingsByRoom.get(roomKey(row)))
    if (row.signal === 'portal') {
      for (const building of buildingsByRoom.get(roomKey(row,'network')) || []) buildings.add(building)
    }
    if (buildings.size > 1) ambiguousRooms.add(row.id)
  }
  // Establish physical network episodes before matching local service complaints.
  const deferred = ordered.filter((row) => row.signal === 'portal' && row.room)
  for (const row of [...ordered.filter((row) => !(row.signal === 'portal' && row.room)), ...deferred]) {
    if (row.signal === 'other' || row.time === null || ambiguousRooms.has(row.id)) {
      groups.push([row])
      continue
    }
    const day = dayOf(row.time)
    let sameDay = groupsByDay.get(day)
    if (!sameDay) groupsByDay.set(day, sameDay = [])
    const candidates = sameDay.filter(group => compatible(group, row))
    if (candidates.length === 1) candidates[0].push(row)
    else {
      const group = [row]
      groups.push(group)
      sameDay.push(group)
    }
  }
  return groups.map((group) => describe(group, departments, 'EP-' + encodeURIComponent(group[0].id)))
}

export function sameSeries(a: Incident, b: Incident) {
  if (
    a.id === b.id ||
    a.signal === 'other' ||
    a.signal !== b.signal ||
    a.start === null ||
    b.start === null ||
    dayOf(a.start) === dayOf(b.start)
  )
    return false
  if (!a.building || a.building !== b.building || !a.room || a.room !== b.room) return false
  return true
}
