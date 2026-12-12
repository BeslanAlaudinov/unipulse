const numericFormat = /(?:только|лишь|просто|исключительно)\s+(?:(?:одно|одну|одной|одним)\s+)?(?:число(?:м)?|цифр[а-я]*|количество)|одним числом|одной цифрой|(?:ответь|укажи|напиши) (?:числом|цифрами)|цифрами без слов/giu

export function numberOnly(question:string){
  return question.toLowerCase().search(numericFormat)!==-1
}
const relativeDays=[
  {offset:-2,pattern:/позавчера(?:шн[а-я]*)?(?:\s+(?:день|сутки))?/u},
  {offset:-1,pattern:/вчера(?:шн[а-я]*)?(?:\s+(?:день|сутки))?|предыдущий календарный день|предыдущий день/u},
  {offset:0,pattern:/сегодня(?:шн[а-я]*)?(?:\s+(?:день|сутки))?/u}
]
// CSV timestamps encode Moscow wall time as UTC fields (see parseTime).
export function reportDay(offset:number, now=Date.now()){
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(now)
  return Date.parse(date+'T00:00:00Z')+offset*86_400_000
}
export function wantsPreviousRecords(question:string){
  const words=question.toLowerCase().replaceAll('ё','е').match(/[а-яa-z0-9]+/gu)||[]
  const action=/^(?:покажи(?:те)?|открой(?:те)?|выведи(?:те)?|перечисли(?:те)?|список|посмотреть|увидеть|показать|перечислить|какие|дай(?:те)?)$/
  const qualifier=/^(?:а|и|теперь|давай|их|они|это|эти|этих|те|самые|все|целиком|списком|мне|можно|можешь|пожалуйста|именно|обращения|сообщения|заявки|обращений|сообщений|заявок|этот|них|из|хочу|были)$/
  return words.some(w=>action.test(w)) && words.every(w=>action.test(w)||qualifier.test(w))
}

// Exact totals may skip the model only when every qualifier is understood.
export function totalRequest(question:string, local:boolean){
  let rest=question.toLowerCase().replaceAll('ё','е').replace(numericFormat,' ')
  if(!/сколько|количеств|число/.test(rest)&&!numberOnly(question))return null
  const globalScope=/в (?:системе|базе)|по всей системе/.test(rest)
  const relativeDay=relativeDays.find(day=>day.pattern.test(rest))
  if(relativeDay)rest=rest.replace(relativeDay.pattern,' ')
  rest=rest.replace(/(?<![а-я])(?:заявок|заявки|сообщений|сообщения)(?![а-я])/gu,'обращений')
    .replace(/(?<![а-я])(?:за|пришло|пришли|поступили|получено|получили|получили мы|поступивших|поступившие|принято|мы|к нам|нам|был[аи]?|скольких)(?![а-я])/gu,' ')
  const scoped=/(?:по|в) (?:этой|данной|текущей) проблеме|у этой проблемы/g
  if(rest.search(scoped)!==-1 && !local)return null
  rest=rest.replace(scoped,' ').replace(/без (?:пояснений|комментариев|слов)/g,' ')
  const statuses=Array.from(rest.matchAll(/(?<![а-я])(?:на разборе|в работе|(?:передан|решен)(?:а|о|ы|ных|ные)?)(?![а-я])/g),m=>m[0])
  if(statuses.length>1)return null
  const status=statuses.length?(statuses[0]==='в работе'?'working':statuses[0]==='на разборе'?'new':statuses[0].startsWith('передан')?'sent':'done'):null
  if(status)rest=rest.replace(statuses[0],' ')
  const words=rest.match(/[а-яa-z0-9]+/g)||[]
  const issues=words.some(w=>/^проблем[аы]?$|^инцидент(?:ов|а|ы)?$/.test(w))
  const requests=words.some(w=>/^обращени[йяе]$|^сообщени[йяе]$/.test(w))||Boolean(relativeDay&&!issues)
  if(!requests&&!issues)return null
  const grammar=/^(?:обращени[йяе]|сообщени[йяе]|проблем[аы]?|инцидент(?:ов|а|ы)?|сколько|количество|число|всего|все|общее|какое|сейчас|есть|системе|систему|базе|всей|у|нас|в|во|по|и|на|данный|момент|загружено|поступило|зарегистрировано|было|ответ|ответь|напиши|укажи|скажи|покажи|выведи|назови|дай|мне|пожалуйста)$/
  if(!words.every(w=>grammar.test(w)))return null
  return {requests,issues,local:local&&!globalScope,status,offset:relativeDay?.offset}
}

export function asksForRecords(q:string){
  return /пример|источник|список|перечисли|цитат|подборк|открой|(?:какие|покажи|найди|выведи)\s+(?:(?:все|конкретные|похожие|переданные|решенные)\s+)?(?:проблем|обращени|инцидент)/i.test(q)
}

export function historicalReply(turn:any){
  if(typeof turn.q!=='string'||typeof turn.text!=='string'||!totalRequest(turn.q,turn.scope!=='global'))return turn
  // Keep the count that was true when the employee asked.
  const count=turn.text.match(/^\s*(?:всего\s+)?(\d+)\s*(?:обращени[а-я]*|проблем[а-я]*)?[.!]?\s*$/i)
  return {...turn,refs:[],text:count&&numberOnly(turn.q)?count[1]:turn.text}
}
