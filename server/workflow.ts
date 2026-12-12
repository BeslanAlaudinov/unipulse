import {clarifyDraft} from './clarification.ts'
import sharp from 'sharp'
import {createHash,randomBytes} from 'node:crypto'
import {db,departments,groups,reviews,RequestError,createEmployee,changePassword,transaction,enqueue,saveSubmission} from './store.ts'
import {classifyAppeals,describe} from '../src/analysis.ts'
import {redact,type Incident,type Source} from '../src/data.ts'
import {catalog} from '../src/catalog.ts'
import {taxonomy,classifyType} from '../src/types.ts'

export const roles={student:'Студент',teacher:'Преподаватель',staff:'Сотрудник',admin:'Администратор'}
type Account={login:string,role:keyof typeof roles,unit:string,active:number}
const stamp=()=>new Date().toISOString()
const unitName=(id:string)=>departments.find(d=>d.id===id)?.name
function check(value:unknown,message='Недостаточно прав.',status=403):asserts value{
  if(!value)throw new RequestError(status,message)
}
function field(raw:unknown,max=1200){
  check(typeof raw==='string' && raw.trim() && raw.length<=max,'Проверьте заполнение полей.',400)
  return redact(raw.trim())
}
export function audit(actor:string,action:string,target:string){
  db.prepare('INSERT INTO events(actor,action,target,stamp) VALUES(?,?,?,?)').run(actor,action,target,stamp())
}
export function account(login:string){
  const a=db.prepare('SELECT * FROM accounts WHERE login=? AND active=1').get(login) as Account|undefined
  check(a,'Войдите снова.',401)
  return {...a,admin:a.role==='admin',work:a.role==='admin'||(a.role==='staff'&&!!a.unit),department:unitName(a.unit)}
}
export function requireAdmin(login:string){check(account(login).admin)}
export function requireWork(login:string){check(account(login).work)}
export function requireApplicant(login:string){
  const me=account(login)
  check(!me.admin,'Личные обращения доступны только заявителям.')
  return me
}
function rules(){
  return new Map(db.prepare('SELECT * FROM routing').all().map(r=>[String(r.type),String(r.unit)]))
}
// A type hint can help route a single report without merging uncertain incidents.
function hint(g:Incident){
  if(g.signal!=='other')return g.signal
  const text=g.sources[0].text
  if(/проводк|кабел.{0,10}питан|электрощит/i.test(text))return 'socket'
  if(/справк/i.test(text))return 'certificate'
  if(/компьютер|ноутбук|системн.{0,3} блок/i.test(text))return 'pc'
  return 'other'
}
function routed(g:Incident,review:any,map:Map<string,string>){
  const key=review?.classification||hint(g)
  const label=classifyType(key)
  const topic=catalog.find(t=>t.key===key)
  const corrected=review?.classification&&topic
  const unit=review?.to||map.get(label.type)||(corrected?topic.department:g.ownerId)||topic?.department||''
  const d=departments.find(d=>d.id===unit)
  const details=corrected?{
    signal:key,title:topic.title,recommendation:topic.action,aiEvidence:undefined,
    evidence:['Тип «'+label.type+'» выбран администратором. Состав группы сохранён.']
  }:{}
  return {...g,...details,...label,ownerId:unit,department:d?.name||'Уточнить подразделение',departmentUrl:d?.url}
}
function staffAudience(unit:string,visible:Incident[]){
  const keys=visible.flatMap(g=>g.sources.map(s=>JSON.stringify([g.id,s.id])))
  const scope=JSON.stringify(keys)
  const prev=db.prepare('SELECT epoch,scope FROM audiences WHERE unit=?').get(unit)
  if(prev?.scope===scope)return String(prev.epoch)
  const access=new Set(keys)
  const retained=prev&&(JSON.parse(String(prev.scope)) as string[]).every(k=>access.has(k))
  const epoch=retained?String(prev.epoch):randomBytes(20).toString('hex')
  db.prepare('INSERT OR REPLACE INTO audiences VALUES(?,?,?)').run(unit,epoch,scope)
  return epoch
}
// The same policy supplies the workspace controls and checks every change on the server.
function permissions(me:ReturnType<typeof account>,g:Incident,r:any){
  const done=r?.status==='done',working=r?.status==='working'
  const mine=working&&r.assignee===me.login
  const writable=me.admin||(!done&&(!working||mine))
  const statuses:string[]=[]
  if(done){
    if(me.admin)statuses.push('new')
  }else if(writable){
    if(working||r?.status==='sent')statuses.push('new')
    if(g.ownerId&&!working)statuses.push('working')
    statuses.push('sent')
    if(me.admin||mine)statuses.push('done')
  }
  return {
    statuses,
    classify:me.admin,
    deadline:writable&&!done,
    assign:writable&&!done&&!!g.ownerId,
    question:writable&&!done
  }
}
export function workspace(login:string){
  const me=account(login),states=reviews(),map=rules()
  const visible=me.work?groups.map(g=>routed(g,states[g.id],map)).filter(g=>me.admin||g.ownerId===me.unit):[]
  const ids=new Set(visible.map(g=>g.id))
  const allowed:Record<string,any>=Object.fromEntries(Object.entries(states).filter(([id])=>ids.has(id)))
  const linked=new Map<string,any[]>()
  const dialog=new Map<string,unknown[]>()
  if(me.work){
    for(const m of db.prepare('SELECT m.*,s.incident FROM messages m JOIN submissions s ON m.ticket=s.id ORDER BY seq').all()){
      if(!ids.has(String(m.incident)))continue
      const k=String(m.ticket)
      if(!dialog.has(k))dialog.set(k,[])
      dialog.get(k)!.push({kind:m.kind,body:m.body,stamp:m.stamp})
    }
    for(const s of db.prepare('SELECT id,incident,interrupted,confirmed,EXISTS(SELECT 1 FROM photos p WHERE p.ticket=s.id) photo FROM submissions s').all()){
      const id=String(s.incident)
      if(!ids.has(id))continue
      if(!linked.has(id))linked.set(id,[])
      linked.get(id)!.push({...s,messages:dialog.get(String(s.id))||[]})
    }
  }
  // Old staff answers must not expose records that left the department.
  const audience=me.admin?'':me.work?staffAudience(me.unit,visible):'personal'
  const permissionsById=Object.fromEntries(visible.map(g=>[g.id,permissions(me,g,states[g.id])]))
  return {me,permissionsById,groups:visible,appeals:visible.flatMap(g=>g.sources),reviews:allowed,audience,linked:Object.fromEntries(linked)}
}
export function directory(login:string){
  requireAdmin(login)
  const accounts=db.prepare(`SELECT a.login,a.role,a.unit,a.active,
    EXISTS(SELECT 1 FROM telegram t WHERE t.login=a.login AND t.chat IS NOT NULL) AS connected,
    EXISTS(SELECT 1 FROM email_links e WHERE e.login=a.login) AS emailLinked,
    (SELECT count(*) FROM reviews WHERE json_extract(payload,'$.status')='working'
      AND json_extract(payload,'$.assignee')=a.login) AS assigned
    FROM accounts a ORDER BY a.login`).all()
  return {accounts,
    events:db.prepare('SELECT * FROM events ORDER BY seq DESC LIMIT 150').all()}
}
export function administer(actor:string,b:any){
  requireAdmin(actor)
  check(b.action!=='route')
  check(typeof b.login==='string'&&/^[\p{L}\p{N}_.-]{1,64}$/u.test(b.login),'Логин до 64 символов без пробелов.',400)
  check(b.login!==actor,'Нельзя изменить собственные права здесь.',400)
  const existing=db.prepare('SELECT * FROM accounts WHERE login=?').get(b.login)
  if(b.action==='block'||b.action==='enable'){
    check(existing,'Пользователь не найден.',404)
    transaction(()=>{
      db.prepare('UPDATE accounts SET active=? WHERE login=?').run(Number(b.action==='enable'),b.login)
      revoke(b.login)
      if(b.action==='block')releaseWork(b.login,actor)
      audit(actor,b.action==='block'?'Доступ закрыт':'Доступ восстановлен',b.login)
    })
    return {ok:true}
  }
  if(b.action==='password'){
    check(existing&&typeof b.password==='string'&&b.password,'Укажите пароль.',400)
    changePassword(b.login,b.password)
    revoke(b.login)
    audit(actor,'Смена пароля',b.login)
    return {ok:true}
  }
  check(typeof b.role==='string'&&Object.hasOwn(roles,b.role),'Выберите роль.',400)
  const unit=b.role==='staff'?b.unit||'':''
  check(!unit||unitName(unit),'Проверьте подразделение.',400)
  if(b.action==='create'){
    check(!existing,'Логин занят.',409)
    check(typeof b.password==='string'&&b.password,'Введите пароль.',400)
    createEmployee(b.login,b.password,b.role,unit)
  }else{
    check(existing&&b.action==='edit','Пользователь не найден.',404)
    if(existing.role===b.role&&existing.unit===unit)return {ok:true}
    transaction(()=>{
      db.prepare('UPDATE accounts SET role=?,unit=? WHERE login=?').run(b.role,unit,b.login)
      revoke(b.login)
      releaseWork(b.login,actor)
    })
  }
  audit(actor,(existing?'Изменены права, ':'Создан аккаунт, ')+roles[b.role as keyof typeof roles]+' '+(unitName(unit)||''),b.login)
  return {ok:true}
}
function releaseWork(login:string,actor:string){
  const affected=db.prepare("SELECT id,payload FROM reviews WHERE json_extract(payload,'$.status')='working' AND json_extract(payload,'$.assignee')=?").all(login)
  for(const entry of affected){
    const id=String(entry.id)
    writeReview(id,JSON.parse(String(entry.payload)),actor,{status:'new',assignee:''})
    announce(id,'На разборе')
    audit(actor,'Снято назначение исполнителя '+login,id)
  }
}
function revoke(login:string){
  for(const name of ['sessions','telegram','notices','email_codes','email_links'])db.prepare('DELETE FROM '+name+' WHERE login=?').run(login)
}

const shared=new Set(['network','projector','light','socket','heat','water','leak','window','hot-water'])
const normal=(s:string)=>s.toLowerCase().replace(/\s+/g,' ').trim()
function candidate(row:Source){
  if(!row.building||!row.room||!shared.has(row.signal))return
  const states=reviews()
  const found=groups.filter(g=>(states[g.id]?.classification||g.signal)===row.signal&&normal(g.room)===normal(row.room)&&normal(g.building)===normal(row.building)
    &&g.end!==null&&row.time!>=g.end&&row.time!-g.end<=8*3600000&&states[g.id]?.status!=='done')
  if(found.length===1)return found[0]
}
function parseSubmission(login:string,b:any){
  const me=requireApplicant(login)
  const text=field(b.text,3000)
  const building=b.building?field(b.building,120):'',room=b.room?field(b.room,40):''
  // Dates in the source files are Moscow wall time stored as UTC.
  const time=Date.now()+3*3600000
  const [row]=classifyAppeals([{id:'WEB-'+randomBytes(6).toString('hex').toUpperCase(),time,text,building,room,role:me.role,channel:'web_form'}])
  return {row,interrupted:me.role==='teacher'&&b.interrupted===true}
}
export async function suggest(login:string,b:any){
  const {row}=parseSubmission(login,b),g=candidate(row)
  if(!g)return {match:null,clarification:b.clarify===true?await clarifyDraft(login,row):null}
  const own=db.prepare('SELECT id FROM submissions WHERE author=? AND incident=?').get(login,g.id)
  // Never send another author's text, original CSV ID or contact information.
  return {match:{key:createHash('sha256').update(g.id).digest('hex'),title:catalog.find(t=>t.key===row.signal)!.title,building:row.building,room:row.room,time:g.end,own:own?.id}}
}
export function photoFor(login:string,id:string){
  const t=db.prepare('SELECT author,incident FROM submissions WHERE id=?').get(id)
  check(t&&(t.author===login||workspace(login).groups.some(g=>g.id===t.incident)),'Вложение не найдено.',404)
  const photo=db.prepare('SELECT jpeg FROM photos WHERE ticket=?').get(id)
  check(photo,'Вложение не найдено.',404)
  return photo.jpeg as Uint8Array
}
async function normalizePhoto(data:unknown){
  if(data===undefined)return
  check(typeof data==='string'&&data.length<=7000000,'Допустимый размер фотографии до 5 МБ.',413)
  const buffer=Buffer.from(data,'base64')
  check(buffer.length<=5*1024*1024,'Допустимый размер фотографии до 5 МБ.',413)
  try{
    const img=sharp(buffer,{limitInputPixels:25000000})
    const meta=await img.metadata()
    if(!['jpeg','png','webp'].includes(meta.format||''))throw Error()
    return await img.rotate().resize(1600,1600,{fit:'inside',withoutEnlargement:true}).jpeg({quality:82}).toBuffer()
  }catch{throw new RequestError(422,'Выберите фотографию JPEG, PNG или WebP до 25 Мп.')}
}
export function submit(login:string,b:any,telegram?:{chat:string,ref:string}){
  return enqueue(async()=>{
    requireApplicant(login)
    if(telegram){
      const recorded=db.prepare('SELECT ticket FROM telegram_receipts WHERE ref=?').get(telegram.ref)
      if(recorded)return {id:recorded.ticket}
    }
    let receipt
    if(!telegram&&b.requestId!==undefined){
      check(typeof b.requestId==='string'&&/^[a-f0-9-]{32,40}$/i.test(b.requestId),'Проверьте номер отправки.',400)
      const fingerprint=createHash('sha256').update(JSON.stringify([b.text,b.building,b.room,b.interrupted,b.photo,b.join])).digest('hex')
      const previous=db.prepare('SELECT ticket,fingerprint FROM web_receipts WHERE author=? AND request=?').get(login,b.requestId)
      if(previous){
        check(previous.fingerprint===fingerprint,'Содержимое обращения изменилось. Проверьте его перед отправкой.',409)
        return {id:previous.ticket}
      }
      receipt={request:b.requestId,fingerprint}
    }
    const {row,interrupted}=parseSubmission(login,b)
    const match=candidate(row)
    if(b.join){
      check(match&&createHash('sha256').update(match.id).digest('hex')===b.join,'Состояние проблемы изменилось. Проверьте ещё раз.',409)
      const own=db.prepare('SELECT id FROM submissions WHERE incident=? AND author=?').get(match.id,login)
      if(own)return {id:own.id}
    }
    check(!db.prepare("SELECT 1 FROM submissions s JOIN appeals a ON s.id=a.id WHERE author=? AND json_extract(a.payload,'$.time')>? LIMIT 1 OFFSET 19").get(login,row.time!-3600000),'За час можно отправить до 20 обращений.',429)
    const photo=await normalizePhoto(b.photo)
    check(account(login).role===row.role,'Роль изменилась. Войдите снова.',409)
    if(telegram){
      check(db.prepare('SELECT 1 FROM telegram WHERE login=? AND chat=?').get(login,telegram.chat))
      row.channel='telegram'
    }
    const joined=b.join?match:undefined
    if(joined)check(candidate(row)?.id===joined.id,'Состояние проблемы изменилось. Повторите отправку.',409)
    const base=describe(joined?[...joined.sources,row]:[row],departments,joined?.id||'WEBCASE-'+row.id)
    if(joined)Object.assign(base,{ownerId:joined.ownerId,department:joined.department,title:joined.title,recommendation:joined.recommendation,aiEvidence:joined.aiEvidence})
    saveSubmission(row,base,login,interrupted,photo,telegram?.ref,receipt)
    audit(login,joined?'Подтверждена проблема':'Новое обращение',row.id)
    return {id:row.id}
  })
}
export function personal(login:string){
  const me=requireApplicant(login),map=rules(),states=reviews()
  const tickets=db.prepare('SELECT *,EXISTS(SELECT 1 FROM photos p WHERE p.ticket=s.id) photo FROM submissions s WHERE author=? ORDER BY rowid DESC').all(login)
  const byId=new Map(groups.map(g=>[g.id,g]))
  const query=db.prepare('SELECT kind,body,stamp FROM messages WHERE ticket=? ORDER BY seq')
  return {me,tickets:tickets.map(t=>{
    const g=byId.get(String(t.incident))!,r=states[g.id]||{},group=routed(g,r,map)
    const s=g.sources.find(s=>s.id===t.id)!
    return {id:t.id,photo:t.photo,text:s.text,building:s.building,room:s.room,time:s.time,type:group.type,category:group.category,
      department:unitName(group.ownerId),interrupted:t.interrupted,status:r.status||'new',result:r.result||'',version:r.at,confirmed:t.confirmed,messages:query.all(t.id)}
  }),connected:!!db.prepare('SELECT chat FROM telegram WHERE login=? AND chat IS NOT NULL').get(login)}
}
const queueTelegram=db.prepare('INSERT INTO notices(login,body,question) SELECT login,?,? FROM telegram WHERE login=? AND chat IS NOT NULL')
const queueEmail=db.prepare('INSERT INTO email_outbox(id,login,body,due) SELECT lower(hex(randomblob(16))),login,?,? FROM email_links WHERE login=?')
export function notifyApplicant(login:string,body:string){
  queueTelegram.run(body,null,login)
  queueEmail.run(body,Date.now(),login)
}
export function message(id:string,kind:string,text:string){
  const saved=db.prepare('INSERT INTO messages(ticket,kind,body,stamp) VALUES(?,?,?,?)').run(id,kind,text,stamp())
  if(kind==='answer'){
    db.prepare('DELETE FROM notices WHERE question IN (SELECT seq FROM messages WHERE ticket=?)').run(id)
  }
  if(kind!=='question'&&kind!=='status')return
  const author=db.prepare('SELECT author FROM submissions WHERE id=?').get(id)?.author
  if(!author)return
  if(kind==='question'){
    queueTelegram.run('Вопрос по обращению '+id+'\n\n'+text,saved.lastInsertRowid,author)
    queueEmail.run(id+' — Нужно уточнение.',Date.now(),author)
  }else notifyApplicant(String(author),id+' — '+text)
}
function announce(id:string,text:string){
  for(const t of db.prepare('SELECT id FROM submissions WHERE incident=?').all(id))message(String(t.id),'status',text)
}
export function writeReview(id:string,prev:any,login:string,changes:any){
  const at=new Date(Math.max(Date.now(),(Date.parse(prev.at)||0)+1)).toISOString()
  const next={...prev,...changes,at,actor:login}
  if(changes.status==='done'&&prev.status!=='done'){
    next.resolvedAt=at
    db.prepare(`DELETE FROM notices WHERE question IN (
      SELECT m.seq FROM messages m JOIN submissions s ON s.id=m.ticket WHERE s.incident=?
    )`).run(id)
  }
  if(prev.status==='done'&&changes.status&&changes.status!=='done'){
    next.resolvedAt=null
    next.dueAt=null
  }
  db.prepare('INSERT OR REPLACE INTO reviews VALUES(?,?)').run(id,JSON.stringify(next))
  return next
}
export function reply(login:string,b:any){
  requireApplicant(login)
  const ticket=db.prepare('SELECT * FROM submissions WHERE id=? AND author=?').get(String(b.id),login)
  check(ticket,'Обращение не найдено.',404)
  const id=String(ticket.incident),r=reviews()[id]||{}
  check((r.at||null)===(b.expected||null),'Статус изменился. Обновите страницу.',409)
  return transaction(()=>{
    if(b.action==='reply'){
      check(r.status!=='done','Обращение уже закрыто.',409)
      message(b.id,'answer',field(b.text))
      audit(login,'Ответ заявителя',b.id)
    }else{
      check(r.status==='done'&&((!ticket.confirmed&&['yes','no'].includes(b.action))||(ticket.confirmed&&b.action==='again')),'Подтверждение уже обработано.',409)
      if(b.action==='yes'){
        db.prepare('UPDATE submissions SET confirmed=? WHERE id=?').run(stamp(),b.id)
        message(b.id,'confirmation','Решение подтверждено')
      }else{
        if(r.result){
          for(const row of db.prepare('SELECT id FROM submissions WHERE incident=?').all(id))
            message(String(row.id),'result',r.result)
        }
        message(b.id,'answer',field(b.text))
        db.prepare('UPDATE submissions SET confirmed=NULL WHERE incident=?').run(id)
        db.prepare('DELETE FROM solution_notes WHERE id=?').run(id)
        writeReview(id,r,'Заявитель',{status:'new',result:'',assignee:'',reopened:true})
        announce(id,'Проблема возвращена на проверку')
      }
      audit(login,b.action==='yes'?'Решение подтверждено':'Повторная проверка',b.id)
    }
    return {ok:true}
  })
}
export function updateReview(login:string,b:any){
  requireWork(login)
  const {me,groups:visible,reviews:states,linked,permissionsById}=workspace(login)
  const g=visible.find(g=>g.id===b.id)
  check(g,'Проблема не найдена.',404)
  const r=states[g.id]||{}
  check((r.at||null)===(b.expected||null),'Статус изменился. Обновите страницу.',409)
  const policy=permissionsById[g.id]
  if(b.action!==undefined){
    check(b.status===undefined && ['question','classify','deadline'].includes(b.action),'Укажите одно действие.',400)
    check(b.action==='deadline'?policy.deadline:b.action==='question'?policy.question:policy.classify)
  }else{
    check(['working','new','sent','done'].includes(b.status),'Неизвестное состояние.',400)
    check(policy.statuses.includes(b.status)||(b.status==='working'&&policy.assign&&!!b.assignee),'Это действие недоступно для текущего исполнителя или статуса.')
  }
  return transaction(()=>{
    let action='',change:any={},notice=''
    if(b.action==='question'){
      check(r.status!=='done'&&linked[g.id]?.some(t=>t.id===b.ticket),'Заявка недоступна.',400)
      message(b.ticket,'question',field(b.text))
      action='Запрошено уточнение'
    }else if(b.action==='deadline'){
      const hours=b.hours
      check([4,24,72,168,336,720].includes(hours)||hours===null&&!!r.dueAt,'Выберите срок решения.',400)
      const dueAt=hours===null?null:new Date(Date.now()+hours*3600000).toISOString()
      change={dueAt}
      const format=(iso:string)=>new Date(iso).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})
      action=dueAt?'Срок решения до '+format(dueAt)+' МСК':'Срок решения снят'
      if(r.dueAt)action+=' (ранее до '+format(r.dueAt)+' МСК)'
    }else if(b.action==='classify'){
      check(me.admin&&taxonomy.has(b.signal))
      const label=classifyType(b.signal)
      change={classification:b.signal}
      action='Изменён тип на «'+label.type+'»'
    }else if(b.status==='working'){
      check(r.status!=='done'&&g.ownerId,'Сначала укажите подразделение.',400)
      const who=b.assignee||login
      check(typeof who==='string','Укажите исполнителя.',400)
      const inTeam=db.prepare("SELECT 1 FROM accounts WHERE login=? AND unit=? AND role='staff' AND active=1").get(who,g.ownerId)
      check((me.admin&&who===login)||inTeam,'Выберите исполнителя подразделения.',400)
      change={status:'working',assignee:who,to:g.ownerId,reopened:false}
      action='Исполнитель — '+who
      if(r.status!=='working')notice='В работе'
    }else if(b.status==='sent'){
      check(unitName(b.to),'Выберите подразделение.',400)
      check(b.to!==g.ownerId||(me.admin&&(!r.status||r.status==='new')),'Выберите другое подразделение.',400)
      const reason=b.to!==g.ownerId&&g.ownerId?field(b.reason):''
      change={status:'sent',to:b.to,sentAt:stamp(),assignee:'',result:'',reason,reopened:false}
      action=notice='Передано в '+unitName(b.to)
    }else if(b.status==='done'){
      check(r.status!=='done','Проблема уже решена.',409)
      change={status:'done',result:field(b.result),to:g.ownerId,reopened:false}
      action=notice='Проблема решена'
    }else{
      check(b.status==='new','Неизвестное состояние.',400)
      change={status:'new',assignee:'',result:'',to:g.ownerId,reopened:false}
      action=notice='На разборе'
    }
    if(change.status==='done')check(!db.prepare('SELECT 1 FROM bulletins WHERE id=? AND ended IS NULL').get(g.id),'Сначала сообщите о восстановлении в уведомлении о сбое.',409)
    if(change.status==='new'||change.classification)db.prepare('DELETE FROM solution_notes WHERE id=?').run(g.id)
    if(change.status&&change.status!=='sent'){change.reason='';change.sentAt=null}
    if(change.status)db.prepare('UPDATE submissions SET confirmed=NULL WHERE incident=?').run(g.id)
    if(notice)announce(g.id,notice)
    audit(login,action,g.id)
    return writeReview(g.id,r,login,change)
  })
}
