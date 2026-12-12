import {createHmac,randomInt,randomUUID,timingSafeEqual} from 'node:crypto'
import {db,RequestError,transaction} from './store.ts'
import {requireApplicant} from './workflow.ts'

const key=process.env.RESEND_API_KEY?.trim()||''
const sender=process.env.EMAIL_FROM?.trim()||''
const enabled=!!key&&!!sender
const digest=(...fields:string[])=>createHmac('sha256',key).update(JSON.stringify(fields)).digest('hex')
const unavailable='Почта пока не настроена.'
const expired='Срок действия кода истёк. Запросите новый код.'
export function emailState(login:string){
  const address=db.prepare('SELECT address FROM email_links WHERE login=?').get(login)?.address
  const pending=db.prepare('SELECT address FROM email_codes WHERE login=? AND expires>?').get(login,Date.now())?.address
  return {enabled,address:address||null,pending:pending||null}
}
async function send(to:string,subject:string,text:string,id:string){
  if(!enabled)throw new RequestError(503,unavailable)
  const response=await fetch('https://api.resend.com/emails',{
    method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':id},
    body:JSON.stringify({from:sender,to:[to],subject,text}),signal:AbortSignal.timeout(12000),redirect:'error'
  })
  if(!response.ok||!(await response.json() as {id?:string}).id)throw Error('Mail service unavailable')
}
function reserve(login:string,address:string){
  const now=Date.now(),recipient=digest(address)
  db.prepare('DELETE FROM email_limits WHERE stamp<=?').run(now-3600000)
  db.prepare('DELETE FROM email_codes WHERE expires<=?').run(now)
  const recent=db.prepare('SELECT count(*) n,max(stamp) last FROM email_limits WHERE login=? OR recipient=?').get(login,recipient)!
  if(Number(recent.n)>=5)throw new RequestError(429,'Слишком много писем. Попробуйте через час.')
  const delay=Math.ceil((Number(recent.last)+60000-now)/1000)
  if(delay>0)throw new RequestError(429,'Новый код можно запросить через '+delay+' с.')
  db.prepare('INSERT INTO email_limits VALUES(?,?,?)').run(login,recipient,now)
}
export async function emailAction(login:string,b:any){
  requireApplicant(login)
  if(b.action==='unlink'||b.action==='cancel'){
    transaction(()=>{
      db.prepare('DELETE FROM email_codes WHERE login=?').run(login)
      if(b.action==='unlink')db.prepare('DELETE FROM email_links WHERE login=?').run(login)
    })
    return {ok:true}
  }
  if(!enabled)throw new RequestError(503,unavailable)
  if(b.action==='request'){
    const address=typeof b.address==='string'?b.address.trim().toLowerCase():''
    if(address.length>254||!(/^[a-z0-9_+%-][a-z0-9_+%.-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(address))||address.includes('..')||address.includes('.@'))
      throw new RequestError(400,'Проверьте адрес почты.')
    if(emailState(login).address)throw new RequestError(409,'Сначала отключите текущий адрес.')
    const code=String(randomInt(1000000)).padStart(6,'0')
    const signature=digest(login,address,code)
    transaction(()=>{
      reserve(login,address)
      db.prepare('INSERT OR REPLACE INTO email_codes(login,address,digest,expires) VALUES(?,?,?,?)')
        .run(login,address,signature,Date.now()+600000)
    })
    try{
      await send(address,'Подтверждение почты в UniPulse','Код для подключения почты к аккаунту '+login+' в UniPulse — '+code+'.\n\nВведите его в личном кабинете в течение 10 минут. Если вы не запрашивали код, проигнорируйте письмо.',randomUUID())
    }catch{
      db.prepare('DELETE FROM email_codes WHERE login=? AND digest=?').run(login,signature)
      throw new RequestError(503,'Не удалось отправить письмо. Повторите попытку через минуту.')
    }
    return {address}
  }
  if(b.action!=='confirm')throw new RequestError(400,'Неизвестное действие.')
  const error=transaction(()=>{
    const row=db.prepare('SELECT * FROM email_codes WHERE login=?').get(login)
    const clear=()=>db.prepare('DELETE FROM email_codes WHERE login=?').run(login)
    if(!row||Number(row.expires)<=Date.now()){clear();return expired}
    const address=String(row.address)
    if(!/^\d{6}$/.test(b.code)||!timingSafeEqual(Buffer.from(String(row.digest)),Buffer.from(digest(login,address,String(b.code))))){
      if(Number(row.attempts)>=4){clear();return 'Попытки закончились. Запросите новый код.'}
      db.prepare('UPDATE email_codes SET attempts=attempts+1 WHERE login=?').run(login)
      return 'Код не подошёл. Проверьте последнее письмо.'
    }
    clear()
    if(!db.prepare('INSERT OR IGNORE INTO email_links(login,address) VALUES(?,?)').run(login,address).changes)
      return 'Эта почта уже привязана к аккаунту.'
  })
  if(error)throw new RequestError(400,error)
  return {ok:true}
}

export async function deliverEmail(){
  const row=db.prepare(`SELECT o.id,o.tries,o.body,l.address FROM email_outbox o
    JOIN email_links l USING(login) JOIN accounts a USING(login)
    WHERE a.active=1 AND a.role!='admin' AND o.due<=? ORDER BY o.due,o.rowid LIMIT 1`).get(Date.now())
  if(!row||!enabled)return
  try{
    await send(String(row.address),'UniPulse — новое уведомление',String(row.body)+'\n\nПодробности в разделе «Мои обращения».',String(row.id))
    db.prepare('DELETE FROM email_outbox WHERE id=?').run(row.id)
  }catch{
    if(Number(row.tries)>=5)db.prepare('DELETE FROM email_outbox WHERE id=?').run(row.id)
    else db.prepare('UPDATE email_outbox SET tries=tries+1,due=? WHERE id=?').run(Date.now()+30000*2**Number(row.tries),row.id)
    console.warn('Не удалось отправить уведомление по почте.')
  }
}
export function startEmail(){
  if(!enabled)return
  const tick=async()=>{
    try{await deliverEmail()}catch{console.warn('Почтовая очередь недоступна.')}
    setTimeout(tick,2000).unref()
  }
  void tick()
}
