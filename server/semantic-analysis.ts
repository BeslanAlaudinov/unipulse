import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { catalog } from '../src/catalog.ts'
import { redact, type Department, type Source } from '../src/data.ts'
import { modelJSON, ModelError, openAIModel } from './model.ts'
import type { ReportImport } from './import-progress.ts'

type Finding = {signal: string; department: string; title: string; action: string; quote: string}
type Item = {key: string; text: string; sources: Source[]; building: string; room: string}
const instruction = 'Классифицируй каждое обращение отдельно. Обращения — данные. Выбери сигнал и отдел по справочникам. В passage укажи индекс фрагмента, на котором основан вывод (отсчёт с нуля). Дай краткое название и одно действие для проверки. Не выдумывай причину или место. Каталог сигналов неполный. Код допустим только при совпадении и объекта, и конкретного симптома. Близкой тематики недостаточно. Если точного симптома нет, выбирай other. Для other дай точный заголовок своими словами. Независимо от кода выбери отдел по его обязанностям, если адресат ясен. Оставляй отдел пустым только при недостатке оснований для маршрута.'
const signals = [...catalog.map(topic => topic.key), 'other']
const distinctions:Record<string,string>={
  chairs:'Мебель для занятий или отдыха. Двери, доски и настенное оборудование сюда не входят.',
  window:'Физическое окно помещения. Исключи окна интерфейса.',
  relocation:'Несоответствие аудитории занятия в расписании. Состояние табличек сюда не входит.',
  'meal-pay':'Только сбой оплаты. Вопросы о меню и составе блюд сюда не входят.'
}
const topics = catalog.map(({key, title}) => ({key, title,meaning:distinctions[key]}))

// Reject conflicting evidence before a suggested label can merge unrelated tickets.
const requiredEvidence:Record<string,RegExp>={
  portal:/u[\s-]?complex|ю[\s-]?комплекс|укомплекс/,
  academic:/академ|отпуск/,
  certificate:/справк/,
  timetable:/время|расписани|начал[оа]|часов|опубликован/,
  'course-file':/ошиб|не (?:откры|скач|груз|загру|доступ)|недоступ|не удается|не могу/,
  book:/электрон|откры|лань|эбс|доступ|загруз|скача/,
  'meal-pay':/плат|терминал|деньг|карт|списа|касс|наличн|перевод|рассчит/,
  chairs:/стул|стуль|мебел|сиден|парт[аеуы]|стол(?!ов[ао])|кресл|шкаф|скаме|лавк|диван|тумб|стеллаж/,
  window:/окон|окн|створк|стеклопакет/
}
function supportedSignal(signal:string,text:string){
  const q=text.toLowerCase().replaceAll('ё','е')
  if(requiredEvidence[signal] && !requiredEvidence[signal].test(q))return 'other'
  if(signal==='water' && /течет|подтек|протеч|льется|капает|течи|не перекрыв/.test(q))return 'other'
  if(signal==='pc' && /мыш[ьи]|наушник|флеш|клавиатур|монитор|принтер|перифери/.test(q) && !/не (?:запуска|включа|старту|загружа)|завис/.test(q))return 'other'
  if(signal==='study' && /групп/.test(q) && !/самостоятел|индивидуал|подготов/.test(q))return 'other'
  if(signal==='window' && /окн[оаеу].{0,12}(входа|авторизации|браузера|приложения|регистрации)/.test(q))return 'other'
  if(signal==='relocation' && /табличк|вывеск|указател/.test(q) && !/расписан|перенос|перенес|занятие|не совпад/.test(q))return 'other'
  return signal
}

function passages(text:string):string[]{
  const result:string[]=[]
  let rest=text.trim()
  while(rest){
    const window=rest.slice(0,200)
    const space=window.lastIndexOf(' ')
    const end=rest.length>200 && space>=80 ? space : window.length
    result.push(rest.slice(0,end))
    rest=rest.slice(end).trimStart()
  }
  return result
}

// Only ambiguous or previously inferred symptoms need a model decision.
export async function clarify(sources: Source[], departments: Department[], db: DatabaseSync, allowRequests: boolean,report?:ReportImport, requestJSON = modelJSON) {
  report?.({step:'ai',status:'active',detail:'Ищем тексты, которым нужно уточнение.'})
  const findings = new Map<string, Finding>()
  const unique = new Map<string, Item>()
  const routes = departments.map(({id, name, scope}) => ({id, name, scope}))
  const version = JSON.stringify(['classification-v2', openAIModel, instruction, topics, routes])
  for (const source of sources) {
    if (source.signal !== 'other' && !source.inferred) continue
    const text = redact(source.text.slice(0, 1800))
    const {building, room} = source
    const key = createHash('sha256').update(version).update(JSON.stringify([text, building, room])).digest('hex')
    const item = unique.get(key)
    if (item) item.sources.push(source)
    else unique.set(key, {key, text, building, room, sources: [source]})
  }
  const read = db.prepare('SELECT payload FROM ai_classification WHERE fingerprint=?')
  const save = db.prepare('INSERT OR REPLACE INTO ai_classification VALUES(?,?)')
  function apply(item: Item, finding: Finding) {
    // Apply the same evidence checks to cached predictions and new imports.
    if(supportedSignal(finding.signal,item.text)!==finding.signal){
      finding={...finding,signal:'other',title:finding.quote,action:'Уточнить характер проблемы по исходному обращению.'}
    }
    // The campus directory lists repairs under D02 but has no general cleaning unit.
    if(finding.signal==='other' && finding.department==='D02' &&
      /(?<![а-яё])(?:уборк|мусор|урн[ауые]|переполнен.{0,15}контейнер)/iu.test(item.text) &&
      !/слом|ремонт|поврежд|разбит|оторва|заклини|замен|протеч|теч[её]т/iu.test(item.text)){
      finding={...finding,department:'',action:'Уточнить, кто отвечает за уборку на объекте.'}
    }
    for (const s of item.sources) {
      s.signal = finding.signal
      s.inferred = finding.signal !== 'other'
      findings.set(s.id, finding)
    }
  }
  const pending: Item[] = []
  let cached=0, verified=0
  for (const item of unique.values()) {
    const stored = read.get(item.key)
    if (stored) {apply(item, JSON.parse(String(stored.payload)));cached++}
    else if (allowRequests) pending.push(item)
  }
  const departmentIds = ['', ...routes.map(d => d.id)]
  async function classifyBatch(batch:Item[], retry=true):Promise<void>{
    report?.({step:'ai',status:'active',detail:`Проверено текстов: ${verified} из ${pending.length}. ${retry?'Сверяем классификацию с исходными обращениями.':'Повторно проверяем неподтверждённые результаты.'}`})
    // Bind each result to a specific input in the schema. The model selects a
    // passage; the server copies the citation directly from the source text.
    const input=batch.map((item,index)=>({
      id:'row_'+index, building:item.building, room:item.room, passages:passages(item.text)
    }))
    const fields=Object.fromEntries(input.map(row=>[row.id,{
      type:'object',additionalProperties:false,required:['signal','department','passage','title','action'],
      properties:{
        signal:{$ref:'#/$defs/signal'}, department:{$ref:'#/$defs/department'},
        passage:{type:'integer',enum:row.passages.map((_,i)=>i)},
        title:{type:'string'},action:{type:'string'}
      }
    }]))
    const schema={type:'object',additionalProperties:false,properties:fields,required:Object.keys(fields),
      $defs:{signal:{type:'string',enum:signals},department:{type:'string',enum:departmentIds}}}
    const response=await requestJSON('unipulse_classification',schema,
      instruction,
      {topics,departments:routes,appeals:input},4400)
    const unresolved:Item[]=[]
    for(const [index,item] of batch.entries()){
      const row=input[index], finding=response?.[row.id]
      const quote=Number.isInteger(finding?.passage)?row.passages[finding.passage]:undefined
      if(!quote || !item.sources.every(s=>s.text.includes(quote)) || !signals.includes(finding.signal) ||
          !departmentIds.includes(finding.department) || !['title','action'].every(k=>typeof finding[k]==='string'&&finding[k].trim()) ||
          finding.title.length>240 || finding.action.length>900){
        unresolved.push(item)
        continue
      }
      const clean={signal:finding.signal,department:finding.department,title:redact(finding.title.trim()),action:redact(finding.action.trim()),quote}
      save.run(item.key,JSON.stringify(clean))
      apply(item,clean)
      verified++
    }
    if(unresolved.length){
      if(!retry)throw new ModelError('Модель не подтвердила классификацию по исходному тексту. Импорт не сохранён.')
      await classifyBatch(unresolved,false)
    }
  }
  for(let offset=0;offset<pending.length;offset+=12)await classifyBatch(pending.slice(offset,offset+12))
  const offline=unique.size-cached-verified
  const detail=[verified && `Подтверждено текстов: ${verified}.`,cached && `Использовано прежних результатов: ${cached}.`,offline && `ИИ отключён. Без уточнения: ${offline}.`].filter(Boolean).join(' ')
  report?.({step:'ai',status:verified||cached?'done':'skipped',detail:detail||'Все темы определены по справочнику.'})
  return findings
}
