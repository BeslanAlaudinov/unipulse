import {createHash,randomBytes} from 'node:crypto'
import {db,RequestError} from './store.ts'
import {account,requireApplicant,personal,submit,reply} from './workflow.ts'

const token=process.env.TELEGRAM_BOT_TOKEN?.trim()
const hash=(code:string)=>createHash('sha256').update(code).digest('hex')
const username='unipulse_chesu_bot'
const commands=[
  ['status','Посмотреть свои обращения'],['new','Как отправить обращение с текстом или фото'],
  ['reply','Как дополнить обращение'],['yes','Как подтвердить решение'],['no','Как вернуть на проверку'],
  ['help','Все команды'],['stop','Отключить Telegram от аккаунта']
].map(([command,description])=>({command,description}))
let bot=''
export const telegramState=()=>({username,enabled:!!bot,configured:!!token})
async function request(method:string,payload:object={}){
  const res=await fetch('https://api.telegram.org/bot'+token+'/'+method,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(35000)
  })
  const data=await res.json() as any
  if(!res.ok||!data.ok)throw Error('Telegram unavailable')
  return data.result
}
export function unlink(login:string){
  db.prepare('DELETE FROM telegram WHERE login=?').run(login)
  db.prepare('DELETE FROM notices WHERE login=?').run(login)
  return {ok:true}
}
export function issueLink(login:string){
  requireApplicant(login)
  if(!bot)throw new RequestError(503,'Бот пока недоступен.')
  if(db.prepare('SELECT 1 FROM telegram WHERE login=? AND chat IS NOT NULL').get(login))throw new RequestError(409,'Telegram уже подключён.')
  const code=randomBytes(24).toString('base64url')
  db.prepare('INSERT OR REPLACE INTO telegram(login,code,expires) VALUES (?,?,?)').run(login,hash(code),Date.now()+600000)
  return {url:'https://t.me/'+bot+'?start='+code}
}
const instructions='На вопрос сотрудника можно ответить прямо в чате.\nНовое обращение — /new и описание проблемы. Можно добавить фото с этой подписью.\n/status — мои обращения, /status 2 — следующая страница\n/reply номер текст — дополнить\n/yes номер — подтвердить решение\n/no номер комментарий — вернуть на проверку\n/stop — отключить'
async function download(id:string){
  const file=await request('getFile',{file_id:id})
  if(!file.file_size||file.file_size>5242880||!/^photos\/[\w.-]+$/.test(file.file_path))throw new RequestError(422,'Выберите фото до 5 МБ.')
  const res=await fetch('https://api.telegram.org/file/bot'+token+'/'+file.file_path,{signal:AbortSignal.timeout(15000),redirect:'error'})
  if(!res.ok)throw Error()
  return Buffer.from(await res.arrayBuffer()).toString('base64')
}
export async function received(m:any){
  if(m?.chat?.type!=='private'||!Number.isSafeInteger(m.chat.id)||m.from?.id!==m.chat.id)return
  const text=String(m.text||m.caption||'').trim()
  const chat=String(m.chat.id)
  const login=db.prepare('SELECT login FROM telegram WHERE chat=?').get(chat)?.login
  const match=text.match(/^\/start ([\w-]{32})$/)
  if(match&&login)return 'Этот Telegram уже подключён. Чтобы сменить аккаунт, отправьте /stop и снова откройте ссылку из UniPulse.'
  if(match){
    const row=db.prepare('UPDATE telegram SET chat=?,code=NULL,expires=NULL WHERE code=? AND expires>? RETURNING login').get(chat,hash(match[1]),Date.now())
    return row?'Уведомления подключены.\n'+instructions:'Ссылка недействительна. Создайте новую в UniPulse.'
  }
  if(!login)return 'Войдите в UniPulse и откройте «Мои обращения» → «Уведомления». Нажмите «Подключить» рядом с Telegram и перейдите по ссылке.'
  if(text==='/new')return 'Отправьте описание вместе с командой, например «/new В аудитории 201 не работает проектор». Можно приложить фото и написать команду в подписи.'
  if(text==='/reply')return 'Отправьте /reply, номер обращения и уточнение одним сообщением. Номера доступны в /status.'
  if(text==='/yes'||text==='/no')return 'Укажите после '+text+' номер обращения из /status'+(text==='/no'?' и причину возврата.':'.')
  if(text==='/stop'){unlink(String(login));return 'Уведомления отключены.'}
  if(account(String(login)).admin)return 'Личные обращения доступны только заявителям.'
  const status=text.match(/^\/status(?:\s+([1-9]\d*))?$/)
  if(status){
    const labels:Record<string,string>={new:'На разборе',sent:'Передано',working:'В работе',done:'Решено'}
    const tickets=personal(String(login)).tickets
    if(!tickets.length)return 'Обращений пока нет.'
    const pages=Math.ceil(tickets.length/10),page=Math.min(pages,Number(status[1]||1))
    const rows=tickets.slice((page-1)*10,page*10).map(t=>t.id+' — '+(t.confirmed?'Подтверждено':labels[t.status])).join('\n')
    return 'Мои обращения — '+tickets.length+'\n'+rows+(pages>1?'\nСтраница '+page+' из '+pages+(page<pages?'\nДальше /status '+(page+1):''):'')
  }
  const actor=String(login)
  const input=text.match(/^\/new\s+([\s\S]+)/)
  if(input&&Number.isSafeInteger(m.message_id)){
    const image=m.photo?.at(-1)
    const photo=image?await download(image.file_id):undefined
    const saved=await submit(actor,{text:input[1],photo},{chat,ref:hash(actor+'|'+chat+'|'+m.message_id)})
    return 'Обращение принято. Номер '+saved.id
  }
  const answer=text.match(/^\/(reply|yes|no)\s+(WEB-[a-f0-9]+)(?:\s+([\s\S]+))?$/i)
  if(answer){
    const t=personal(actor).tickets.find(t=>t.id===answer[2].toUpperCase())
    if(!t)return 'Обращение не найдено.'
    reply(actor,{action:t.confirmed&&answer[1].toLowerCase()==='no'?'again':answer[1].toLowerCase(),id:t.id,text:answer[3],expected:t.version})
    return 'Ответ принят.'
  }
  if(!text.startsWith('/')){
    const target=m.reply_to_message?.message_id
    const questions=db.prepare(`SELECT DISTINCT m.ticket FROM notices n JOIN messages m ON m.seq=n.question
      JOIN submissions s ON s.id=m.ticket
      WHERE n.login=? AND s.author=n.login AND m.kind='question' AND n.question IS NOT NULL
      AND n.telegram_message IS NOT NULL AND (? IS NULL OR n.telegram_message=?)
      LIMIT 2`).all(actor,target??null,target??null)
    if(questions.length>1)return 'Есть вопросы по нескольким обращениям. Выберите нужный вопрос и нажмите «Ответить».'
    if(questions.length===1){
      if(!m.text||!text||text.length>1200)return 'Ответьте на вопрос текстом до 1200 символов.'
      const ticket=personal(actor).tickets.find(t=>t.id===questions[0].ticket)
      if(!ticket||ticket.status==='done')return 'Вопрос уже закрыт.'
      reply(actor,{action:'reply',id:ticket.id,text,expected:ticket.version})
      return 'Ответ добавлен к обращению '+ticket.id+'.'
    }
    if(target)return 'Это сообщение не связано с открытым вопросом. Проверьте обращения через /status.'
  }
  return instructions
}
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
export async function deliverNotice(){
  const row=db.prepare(`SELECT n.seq,n.login,n.body,n.question,t.chat FROM notices n JOIN telegram t USING(login)
    WHERE n.tries<5 AND n.telegram_message IS NULL AND t.chat IS NOT NULL ORDER BY n.seq LIMIT 1`).get()
  if(!row)return 3000
  // The user can unlink or answer in the web app while sendMessage is in flight.
  const guard=' WHERE seq=? AND login=? AND question IS ? AND body=? AND telegram_message IS NULL'
  const args=[row.seq,row.login,row.question,row.body]
  try{
    const sent=await request('sendMessage',{
      chat_id:row.chat,text:row.body,link_preview_options:{is_disabled:true},
      ...(row.question?{reply_markup:{force_reply:true,input_field_placeholder:'Напишите ответ сотруднику'}}:{})
    })
    if(row.question){
      if(!Number.isSafeInteger(sent?.message_id)||sent.message_id<=0)throw Error('No message id')
      db.prepare('UPDATE notices SET telegram_message=?'+guard).run(sent.message_id,...args)
    }else db.prepare('DELETE FROM notices'+guard).run(...args)
    return 1000
  }catch{
    db.prepare('UPDATE notices SET tries=tries+1'+guard).run(...args)
    return 10000
  }
}
async function deliver(){
  while(true)await pause(await deliverNotice())
}
export async function startTelegram(){
  if(!token)return
  let offset=0,started=false,registered=false
  while(true){
    try{
      if(!bot){
        const info=await request('getMe')
        if(info.username?.toLowerCase()!==username){
          console.warn('Проверьте токен Telegram. Ожидался бот @'+username)
          return
        }
        bot=username
        if(!registered){
          try{await request('setMyCommands',{commands});registered=true}
          catch{console.warn('Не удалось обновить команды Telegram.')}
        }
      }
      const updates=await request('getUpdates',{offset,timeout:25,allowed_updates:['message']})
      if(!started){void deliver();started=true}
      for(const u of updates){
        offset=u.update_id+1
        let text
        try{text=await received(u.message)}
        catch(e){text=e instanceof RequestError?e.message:'Не удалось обработать сообщение. Попробуйте ещё раз.'}
        if(text){
          try{await request('sendMessage',{chat_id:u.message.chat.id,text})}
          catch{console.warn('Ответ Telegram не доставлен.')}
        }
      }
    }catch{bot='';console.warn('Telegram недоступен. Повтор через 30 секунд.');await pause(30000)}
  }
}
