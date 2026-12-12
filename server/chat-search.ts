import { fullDate, locationOf, plural, type Incident, type Source } from '../src/data.ts'
import { reportDay } from './chat-intent.ts'

const normalize = (s:string) => s.toLowerCase().replace(/[‐‑‒–—−]/g,'-').replaceAll('ё','е')
const day = 86_400_000

// Search only the caller's visible sources. Never accept a prefix or a mention in another message.
export function byNumber(question:string, groups:Incident[]) {
  const q = normalize(question).replace(/\bup(?=\d)/g,'up-').replace(/\b(up|web|csv)\s*(?:-\s*|\s+)(?=[a-z0-9])/g,'$1-')
  const ids = new Set<string>()
  const tokens = new Set(q.match(/[\p{L}\d_]+(?:-[\p{L}\d_]+)*/gu) ?? [])
  for(const token of tokens) {
    if(/^(?:up-\d+|(?:web|csv)-[a-z0-9-]+)$/.test(token)) ids.add(token)
  }
  for(const match of q.matchAll(/(?:№|#|номер(?:ом|у)?\s+|\bid\s*[:=]?)\s*(\d+)(?!\d|[.-]\d)/gu)){
    if(!/(?:аудитор[а-я]*|каб[а-я]*|корпус[а-я]*|комнат[а-я]*|этаж[а-я]*)\.?\s*$/u.test(q.slice(0,match.index)))ids.add(match[1])
  }
  if(!ids.size && !/\d/.test(q))return {sources:[],missing:[]}
  const available = new Map<string,Source[]>()
  for(const g of groups)for(const source of g.sources) {
    const id = normalize(source.id)
    if(tokens.has(id) && /[\p{L}_-]/u.test(id) && /\d/.test(id) && !/^\d+-\d+$/.test(id)) ids.add(id)
    if(id===q.trim()) ids.add(id)
    if(!ids.has(id) && !(ids.size&&/^up-\d+$/.test(id)))continue
    const list=available.get(id)??[]
    list.push(source)
    available.set(id,list)
  }
  const sources:Source[]=[], missing:string[]=[]
  for(const id of ids){
    let matches=available.get(id)
    if(!matches && /^(?:up-)?\d+$/.test(id)){
      const digits=id.replace(/^up-/,'').replace(/^0+(?=\d)/,'')
      matches=[...available].filter(([key])=>key.startsWith('up-')&&key.slice(3).replace(/^0+(?=\d)/,'')===digits).flatMap(([,rows])=>rows)
    }
    if(matches?.length===1)sources.push(matches[0])
    else missing.push(id)
  }
  return {sources:[...new Set(sources)],missing}
}

// Source timestamps use Moscow wall time encoded in UTC fields, including records from web forms.
export const wallTime=(time:number|null)=>time===null?null:new Date(time).toISOString().slice(0,19).replace('T',' ')
export const calendarDay=(time:number)=>wallTime(time)!.slice(0,10)
const months='января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ')
const datePattern=new RegExp(String.raw`(?<![\d.])(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?|(\d{1,2})\s+(${months.join('|')})(?:\s+(\d{4}))?)(?![\p{L}\d])`,'gu')

export function calendarFilter(question:string,today=reportDay(0)){
  const q=normalize(question)
  const parts=[...q.matchAll(datePattern)]
  if(!parts.length)return
  const year=new Date(today).getUTCFullYear()
  const dates=parts.map(m=>{
    const y=Number(m[1]||m[6]||m[9]||year)
    const month=m[8]?months.indexOf(m[8])+1:Number(m[2]||m[5])
    const d=Number(m[3]||m[4]||m[7])
    const time=Date.UTC(y,month-1,d)
    const date=new Date(time)
    if(date.getUTCFullYear()!==y||date.getUTCMonth()!==month-1||date.getUTCDate()!==d)return NaN
    return time
  })
  let start=dates[0],end=dates.at(-1)!
  let from=parts[0].index!
  const shortRange=q.slice(0,from).match(/(?<!\d)(\d{1,2})\s*(?:-|по|до)\s*$/u)
  if(parts.length===1 && shortRange && !parts[0][1]){
    const d=Number(shortRange[1])
    start=end+(d-new Date(end).getUTCDate())*day
    if(d===0||new Date(start).getUTCMonth()!==new Date(end).getUTCMonth())start=NaN
    from=shortRange.index!
  }
  const between=parts.length===2?q.slice(parts[0].index!+parts[0][0].length,parts[1].index).trim():''
  if(parts.length>2||parts.length===2&&!/^(по|до|-)$/.test(between))return
  const prefix=q.slice(0,from).replace(/(?<!\p{L})(?:с|за|на|от)\s*$/u,'')
  const rest=prefix+' '+q.slice(parts.at(-1)!.index!+parts.at(-1)![0].length).replace(/^\s*(?:года|г\.)(?!\p{L})/u,'')
  return {start,end,rest,invalid:!Number.isFinite(start)||!Number.isFinite(end)||start>end}
}

export function rankGroups(groups:Incident[],question:string){
  const q=normalize(question)
  const words=[...new Set(q.match(/[а-яa-z0-9-]{3,}/g)??[])]
  const rooms=new Set(q.match(/(?<![\d-])(?:\d{1,3}-\d{2}|\d{3})(?![\d-])/g)??[])
  const building=question.match(/[Кк]орпус[еау]?\s*№?\s*([А-ЯA-Z]|\d{1,2})(?![\p{L}\d])/u)?.[1]?.toLowerCase()
  const buildingPattern=building&&new RegExp('корпус(?:е|а|у)?\\s*№?\\s*'+building+'(?![а-яa-z0-9])')
  const network=networkQuestion(q)
  const matches=groups.map(g=>{
    const title=normalize([g.title,g.category,g.type,g.building,g.room].join(' '))
    const texts=normalize(g.sources.map(s=>s.text+' '+s.id).join(' '))
    const place=normalize(g.building)
    const inBuilding=!buildingPattern||place===building||buildingPattern.test(place)
    const room=rooms.has(g.room)
    const signal=network && g.signal==='network'
    const score=words.reduce((n,k)=>n+Number(title.includes(k))*3+Number(texts.includes(k)),0)
    return {g,score,room,signal,inBuilding}
  })
  const hasRoom=rooms.size>0 && (matches.some(m=>m.room)||/аудитор|кабинет|\d-\d{2}/.test(q))
  const hasNetwork=network && (hasRoom||matches.some(m=>m.signal))
  return matches.filter(m=>m.inBuilding&&(!hasRoom||m.room)&&(!hasNetwork||m.signal)&&(m.room||m.signal||m.score))
    .sort((a,b)=>b.score-a.score||(b.g.end??0)-(a.g.end??0)).map(m=>m.g)
}

function networkQuestion(q:string){
  return /(?<![а-я])(?:инет|интернет|сет[ьи]|вай.?фай|wi.?fi)/iu.test(q)
}

// The model sees only a few examples. Calendar counts must always use the full authorized set.
export function dailyBreakdown(question:string, groups:Incident[], local:boolean, period?:{start:number,end:number}){
  if(!/по (?:дням|датам)|(?:в )?какие (?:дни|даты)|в разные дни|когда (?:были|повторял)|в какие числа/iu.test(question))return
  const network=networkQuestion(question)
  if(!local && !network)return
  if(/устрани|почини|ремонт|решили|восстанови/i.test(question))return
  const buckets=new Map<string,Map<number,number>>()
  const sources:Source[]=[]
  for(const g of groups){
    if(network && g.signal!=='network')continue
    for(const s of g.sources){
      if(period && (s.time===null||s.time<period.start||s.time>=period.end+day))continue
      const title=locationOf({building:s.building||g.building,room:s.room||g.room})+' — '+g.title
      const days=buckets.get(title)??new Map<number,number>()
      const stamp=s.time===null?Infinity:Math.floor(s.time/day)*day
      days.set(stamp,(days.get(stamp)??0)+1)
      buckets.set(title,days)
      sources.push(s)
    }
  }
  if(!sources.length)return {text:'По заданным условиям обращений не найдено.',ids:[] as string[]}
  const lines=Array.from(buckets,([title,days])=>{
    const counts=[...days].sort(([a],[b])=>a-b).map(([time,n])=>
      (time===Infinity?'Без даты':fullDate.format(time))+' — '+plural(n,['обращение','обращения','обращений']))
    return title+'\n'+counts.join('\n')
  })
  const ids=sources.sort((a,b)=>(b.time??-Infinity)-(a.time??-Infinity)).map(s=>s.id)
  return {text:lines.join('\n\n'),ids}
}
