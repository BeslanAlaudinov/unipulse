import {randomUUID} from 'node:crypto'
import {describe} from '../src/analysis.ts'
import {redact,type Source,type Incident} from '../src/data.ts'
import {taxonomy} from '../src/types.ts'
import {db,departments,enqueue,groups,replaceCases,RequestError,transaction} from './store.ts'
import {account,audit,message,notifyApplicant,requireAdmin,requireWork,workspace,writeReview} from './workflow.ts'

const publicTypes=[...new Set(['network','portal','login','course-file','hot-water','heat','water','light','projector','software','pc'].map(k=>taxonomy.get(k)!.type))]
const stamp=()=>new Date().toISOString()
function expect(yes:unknown,error:string,status=400):asserts yes{
  if(!yes)throw new RequestError(status,error)
}
function note(value:unknown){
  expect(typeof value==='string'&&value.trim().length>=5&&value.length<=500,'Введите от 5 до 500 символов.')
  const safe=redact(value.trim())
  expect(safe===value.trim()&&!/WEB-[0-9a-f]+|https?:\/\//i.test(safe),'Уберите личные данные, номера заявок и ссылки.')
  return safe
}
export function feed(login:string){
  account(login)
  const subscriptions=db.prepare('SELECT type FROM subscriptions WHERE login=?').all(login).map(r=>r.type)
  const notices=db.prepare(`SELECT b.type,b.body,b.stamp,b.ended FROM bulletins b
    WHERE (b.ended IS NULL OR b.ended>=?) AND (b.type IN (SELECT type FROM subscriptions WHERE login=?)
    OR b.id IN (SELECT incident FROM submissions WHERE author=?)) ORDER BY coalesce(b.ended,b.stamp) DESC`).all(new Date(Date.now()-7*86400000).toISOString(),login,login)
  return {subscriptions,notices,publicTypes}
}
export function subscribe(login:string,types:unknown){
  account(login)
  expect(Array.isArray(types)&&types.length<=publicTypes.length&&types.every(t=>publicTypes.includes(t)),'Выберите доступные темы.')
  transaction(()=>{
    db.prepare('DELETE FROM subscriptions WHERE login=?').run(login)
    for(const t of new Set(types))db.prepare('INSERT INTO subscriptions VALUES(?,?)').run(login,t)
  })
  return {ok:true}
}
export function resources(data:ReturnType<typeof workspace>){
  const visible=new Map(data.groups.map(g=>[g.id,g]))
  const solutions=db.prepare('SELECT * FROM solution_notes ORDER BY stamp DESC').all().filter(s=>{
    const g=visible.get(String(s.id))
    return g&&g.signal===s.signal&&data.reviews[g.id]?.status==='done'&&(data.me.admin||s.unit===data.me.unit)
  })
  const alerts=db.prepare('SELECT * FROM bulletins WHERE ended IS NULL').all().filter(a=>visible.has(String(a.id)))
  const restoredIds=db.prepare('SELECT id FROM bulletins WHERE ended IS NOT NULL').all()
    .map(row=>String(row.id)).filter(id=>visible.has(id))
  return {solutions,alerts,restoredIds,publicTypes}
}
function broadcast(id:string,type:string,text:string){
  const recipients=db.prepare(`SELECT login FROM accounts WHERE active=1 AND role!='admin' AND login IN (
    SELECT login FROM subscriptions WHERE type=? UNION SELECT author FROM submissions WHERE incident=?)`).all(type,id)
  for(const row of recipients)notifyApplicant(String(row.login),text)
}
function edited(rows:Source[],id:string,action:string,base?:Incident){
  const g=describe(rows,departments,id)
  if(base)Object.assign(g,{title:base.title,signal:base.signal,category:base.category,type:base.type,ownerId:base.ownerId,department:base.department,departmentUrl:base.departmentUrl,recommendation:base.recommendation})
  g.evidence=[action+' администратором. Проверьте состав по исходным сообщениям.']
  return g
}
function regroup(login:string,b:any,data:ReturnType<typeof workspace>,g:Incident){
  requireAdmin(login)
  const current=groups.find(a=>a.id===g.id)!
  const r=data.reviews[g.id]||{}
  const alerts=resources(data).alerts
  expect(r.status!=='done'&&!alerts.some(a=>a.id===g.id),'Сначала верните проблему на разбор или завершите активное оповещение.',409)
  const split=b.action==='split'
  const other=groups.find(a=>a.id===b.other&&a.id!==g.id)
  const picked=new Set<string>(Array.isArray(b.ids)?b.ids:[])
  let incoming:Source[], remaining:Source[]
  if(split){
    incoming=current.sources.filter(s=>picked.has(s.id))
    remaining=current.sources.filter(s=>!picked.has(s.id))
    expect(remaining.length&&incoming.length&&incoming.length===picked.size,'Выберите часть обращений этой проблемы.')
  }else{
    expect(other,'Выберите вторую проблему.')
    expect((data.reviews[other.id]?.status||'new')==='new'&&!alerts.some(a=>a.id===other.id),'Присоединить можно проблему на разборе без активного оповещения.',409)
    expect(!db.prepare('SELECT 1 FROM submissions a JOIN submissions b USING(author) WHERE a.incident=? AND b.incident=?').get(current.id,other.id),'У одного заявителя есть отдельные диалоги в обеих проблемах. Оставьте их раздельными.',409)
    incoming=other.sources
    remaining=current.sources.concat(incoming)
  }
  const main=edited(remaining,current.id,split?'Состав изменён':'Обращения объединены',split?undefined:current)
  // The split-off case starts a separate workflow. Keep the original route for active assignments.
  const second=split?edited(incoming,'CASE-'+randomUUID(),'Состав выделен'):null
  const next=second?[main,second]:[main]
  const ids=second?[current.id]:[current.id,other!.id]
  const moved=new Set(incoming.map(s=>s.id))
  const tickets=Object.values(data.linked).flat().filter(t=>moved.has(t.id))
  replaceCases(ids,next,()=>{
    if(!second)db.prepare('DELETE FROM reviews WHERE id=?').run(other!.id)
    const changes:any={status:r.status||'new'}
    // Keep the earliest commitment on merge and carry it to both parts on split.
    if(second){
      if(r.dueAt)writeReview(second.id,{},login,{status:'new',dueAt:r.dueAt})
    }else{
      const due=data.reviews[other!.id]?.dueAt
      if(due&&(!r.dueAt||due<r.dueAt))changes.dueAt=due
    }
    if(second&&r.status!=='working'&&r.status!=='sent'&&!r.classification)changes.to=''
    writeReview(main.id,r,login,changes)
    for(const ticket of tickets)message(ticket.id,'status',second?'Выделено в отдельную проблему. На разборе.':'Обращение присоединено к общей проблеме.')
    audit(login,second?'Разделение проблемы':'Объединение проблем',ids.join(' + ')+' → '+next.map(x=>x.id).join(', ')+' ('+incoming.length+')')
    db.prepare('INSERT INTO group_edits(actor,stamp,source,destination,members) VALUES(?,?,?,?,?)').run(login,stamp(),second?current.id:other!.id,second?.id||current.id,JSON.stringify([...moved]))
  })
  return {id:main.id,created:second?.id}
}

export function decide(login:string,b:any,authorize:()=>void){
 return enqueue(()=>{
  authorize()
  requireWork(login)
  const data=workspace(login),g=data.groups.find(a=>a.id===b.id)
  expect(g,'Проблема недоступна.',404)
  if(b.action==='merge'||b.action==='split')return regroup(login,b,data,g)
  const review=data.reviews[g.id]||{}
  const policy=data.permissionsById[g.id]
  return transaction(()=>{
    if(b.action==='remember'||b.action==='forget'){
      expect(review.status==='done'&&(data.me.admin||review.actor===login),'Сохранить решение может автор закрытия или администратор.',403)
      if(b.action==='remember'){
        expect(g.signal!=='other','Сначала укажите тип проблемы.')
        db.prepare('INSERT OR REPLACE INTO solution_notes VALUES(?,?,?,?,?)').run(g.id,g.signal,g.ownerId,note(b.text),stamp())
      }else db.prepare('DELETE FROM solution_notes WHERE id=?').run(g.id)
      audit(login,b.action==='remember'?'Решение сохранено':'Решение убрано из базы',g.id)
    }else{
      expect(data.me.admin||policy.question&&review.assignee===login,'Оповещение подтверждает исполнитель или администратор.',403)
      const active=db.prepare('SELECT * FROM bulletins WHERE id=? AND ended IS NULL').get(g.id)
      if(b.action==='publish'){
        expect(!active&&review.status!=='done'&&publicTypes.includes(g.type||''),'Оповещение недоступно.',409)
        const text=note(b.text)
        db.prepare('INSERT OR REPLACE INTO bulletins VALUES(?,?,?,?,NULL)').run(g.id,g.type!,text,stamp())
        broadcast(g.id,g.type!,'Сбой подтверждён. '+g.type+'. '+text)
        audit(login,'Опубликовано оповещение',g.id)
      }else{
        expect(b.action==='restore'&&active,'Нет активного оповещения.',409)
        db.prepare('UPDATE bulletins SET ended=? WHERE id=?').run(stamp(),g.id)
        broadcast(g.id,String(active.type),'Работа восстановлена. '+active.type+'. Ранее сообщалось — '+active.body)
        audit(login,'Восстановление подтверждено',g.id)
      }
    }
    return {ok:true}
  })
 })
}
