import {decide,feed,resources,subscribe} from './decisions.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream'
import { createHash, randomBytes } from 'node:crypto'
import { createEmployee, db, departments, history, importCsv, initialize, logout, RequestError, session, signIn } from './store.ts'
import {account,administer,directory,photoFor,personal,reply,requireAdmin,requireApplicant,requireWork,submit,suggest,workspace,updateReview,roles} from './workflow.ts'
import {taxonomy} from '../src/types.ts'
import {emailAction,emailState,startEmail} from './email.ts'
import {issueLink,startTelegram,telegramState,unlink} from './telegram.ts'
import { aiEnabled, answer } from './assistant.ts'
import { changePassword, selectionPage } from './store.ts'
import { csvFile } from '../src/data.ts'
import { ModelError } from './model.ts'
import { audioLimit, speechEnabled, transcribe } from './speech.ts'

if(['set-password','create-user-stdin'].includes(process.argv[2])){
  const login=process.argv[3]||'',password=readFileSync(0,'utf8')
  try{
    if(process.argv[2]==='set-password')changePassword(login,password)
    else createEmployee(login,password)
  }catch(error){console.error((error as Error).message);process.exit(1)}
  console.log(process.argv[2]==='set-password'?'Пароль изменён.':'Аккаунт создан.');process.exit(0)
}
if(process.argv[2]==='create-user'){
  const login=process.argv[3]||'',password=process.env.UNIPULSE_PASSWORD || randomBytes(18).toString('base64url')
  createEmployee(login,password);console.log(process.env.UNIPULSE_PASSWORD?'Учётная запись создана.':'Одноразовый вывод пароля: '+password);process.exit(0)
}
await initialize()
const page=readFileSync(new URL('./workspace.html',import.meta.url),'utf8')
const portal=readFileSync(new URL('./portal.html',import.meta.url),'utf8')
const loginPage=readFileSync(new URL('./login.html',import.meta.url),'utf8')
const controls = new Map([
  ...['portal.js','portal.css','team.js','team.css','decisions.js','voice.js','voice.css','navigation.js','navigation.css'].map(name=>['/server/'+name,{type:name.endsWith('css')?'text/css':'text/javascript',body:readFileSync(new URL('./'+name,import.meta.url),'utf8')}] as const),
  ['/server/mobile.css', {type:'text/css', body:readFileSync(new URL('./mobile.css', import.meta.url),'utf8')}],
  ['/server/buttons.css', {type:'text/css', body:readFileSync(new URL('./buttons.css', import.meta.url),'utf8')}],
  ['/server/button-light.js', {type:'text/javascript', body:readFileSync(new URL('./button-light.js', import.meta.url),'utf8')}]
])
const loginFonts = new Map(['latin','cyrillic'].map(subset => [
  '/fonts/geist-'+subset+'.woff2',
  readFileSync(new URL('../node_modules/@fontsource-variable/geist/files/geist-'+subset+'-wght-normal.woff2',import.meta.url))
] as const))
const port=Number(process.env.PORT||4321)
// At 10 MB per CSV, also bound the number of bodies buffered while the worker is busy.
const maxPendingImports=4
let pendingImports=0
const attempts=new Map<string,{count:number,until:number}>()
setInterval(()=>{
  const now=Date.now()
  for(const [ip,record] of attempts)if(record.until<=now)attempts.delete(ip)
},60_000).unref()
const versionSeed=randomBytes(16)
function revision(){
  const rev=db.prepare('SELECT max(seq) AS activity, (SELECT max(id) FROM imports) AS uploads FROM events').get()
  return createHash('sha256').update(versionSeed).update(JSON.stringify(rev)).digest('hex')
}
function state(login:string){
  const scoped=workspace(login)
  const {audience,...data}=scoped
  const {me}=data
  requireWork(login)
  const team=db.prepare("SELECT login,unit FROM accounts WHERE active=1 AND role='staff' AND unit<>'' AND (?=1 OR unit=?) ORDER BY login").all(Number(me.admin),me.unit)
  return {...data,...resources(scoped),revision:revision(),team,types:me.admin?[...taxonomy].map(([key,v])=>({key,...v})):[],departments,turns:history(login,audience),ai:aiEnabled,speech:speechEnabled}
}
function send(req:IncomingMessage,res:ServerResponse,status:number,type:string,body:string){
  res.statusCode=status;res.setHeader('Content-Type',type+'; charset=utf-8')
  if(body.length>16000 && /\bgzip\b/.test(req.headers['accept-encoding']||'')){
    const compressor=createGzip({level:4})
    res.setHeader('Content-Encoding','gzip')
    res.setHeader('Vary','Accept-Encoding')
    pipeline(compressor,res,()=>{})
    compressor.end(body)
  }
  else res.end(body)
}
function loginForm(login='',message=''){
  const safe=login.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  return loginPage.replace('ERROR_MESSAGE',()=>message).replace('name="login"',()=> 'name="login" value="'+safe+'"')
}
function html(req:IncomingMessage,res:ServerResponse,status:number,template:string,login?:string){
  const nonce=randomBytes(18).toString('base64')
  res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`)
  let document=template.replace(/<script(?=[\s>])/g,'<script nonce="'+nonce+'"')
  if(login){
    const payload=JSON.stringify(state(login)).replaceAll('<','\\u003c')
    document=document.replace('</head>',()=>'<script nonce="'+nonce+'">window.__uniPulse='+payload+'</script></head>')
  }
  return send(req,res,status,'text/html',document)
}
async function read(req:IncomingMessage,max:number){
  const blocks:Buffer[]=[];let size=0
  for await(const block of req){size+=block.length;if(size>max)throw new RequestError(413,'Файл или запрос превышает допустимый размер.');blocks.push(block)}
  return Buffer.concat(blocks)
}
async function json(req:IncomingMessage,limit=32000){
  if(!req.headers['content-type']?.startsWith('application/json'))throw new RequestError(415,'Ожидается JSON.')
  const buf=await read(req,limit)
  try{const item=JSON.parse(buf.toString());if(!item||typeof item!=='object'||Array.isArray(item))throw Error();return item}catch{throw new RequestError(400,'Некорректный запрос.')}
}
function exportReport(body:any,login:string){
  const {groups,reviews:statuses}=workspace(login)
  if(!Array.isArray(body.ids)||!body.ids.every((id:unknown)=>typeof id==='string'))throw new RequestError(400,'Укажите выборку для экспорта.')
  const ids=new Set<string>(body.ids)
  if(body.kind==='appeals'){
    const rows=new Map(groups.flatMap(g=>g.sources.map(s=>[s.id,{s,g}] as const)))
    const channels:Record<string,string>={telegram:'Telegram',email:'Почта',web_form:'Веб-форма',mobile_form:'Мобильная форма',staff_intake:'Приём сотрудником'}
    return csvFile([['ID','Дата и время','Текст','Канал','Тема'],...[...ids].filter(id=>rows.has(id)).map(id=>{
      const {s,g}=rows.get(id)!;return [s.id,s.time===null?'':new Date(s.time).toISOString().slice(0,16).replace('T',' '),s.text,channels[s.channel||'']||s.channel||'',g.category]
    })],true)
  }
  if(body.kind!=='issues')throw new RequestError(400,'Неизвестный тип экспорта.')
  const labels:Record<string,string>={new:'На разборе',sent:'Передана',working:'В работе',done:'Решена'}
  const selection=body.period
  if(selection!=null&&(!Array.isArray(selection)||selection.length!==2||!selection.every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d))))throw new RequestError(400,'Некорректный период.')
  return csvFile([['Тема','Тип','Проблема','Обращения за период','Всего обращений','Рекомендация','Подразделение','Состояние','Время изменения','ID','Срок решения (UTC)','Решено (UTC)'],...groups.filter(g=>ids.has(g.id)).map(g=>{
    const review=statuses[g.id],count=selection?g.sources.filter(s=>{const day=s.time===null?'':new Date(s.time).toISOString().slice(0,10);return day>=selection[0]&&day<=selection[1]}).length:g.sources.length
    return [g.category,g.type||"",g.title,count,g.sources.length,g.recommendation, departments.find(d=>d.id===(review?.to||g.ownerId))?.name||'Уточнить подразделение',labels[review?.status||'new'],review?.at||'',g.sources.map(s=>s.id).join(', '),review?.dueAt||'',review?.resolvedAt||'']
  })],true)
}
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin')
  const respond=(status:number,obj:unknown)=>send(req,res,status,'application/json',JSON.stringify(obj))
  try{
    const url=new URL(req.url||'/','http://localhost'),path=url.pathname,method=req.method
    if(path==='/login' && method==='GET')return html(req,res,200,loginForm())
    const control = method==='GET' && controls.get(path)
    if(control)return send(req,res,200,control.type,control.body)
    const font=method==='GET' && loginFonts.get(path)
    if(font){res.writeHead(200,{'Content-Type':'font/woff2','Cache-Control':'public, max-age=86400'});return res.end(font)}
    if(method==='POST' && req.headers.origin && URL.parse(req.headers.origin)?.host!==req.headers.host)throw new RequestError(403,'Недопустимый источник запроса.')
    if(path==='/health'&&method==='GET')return respond(200,{status:'ok'})
    const token=(req.headers.cookie||'').match(/(?:^|;\s*)up_session=([\da-f]{64})(?:;|$)/)?.[1]||''
    const login=token?session(token):undefined
    if(path==='/login'&&method==='POST'){
      const form=new URLSearchParams((await read(req,10_000_000)).toString())
      const ip=req.socket.remoteAddress||'',now=Date.now()
      let record=attempts.get(ip)
      if(!record || record.until<=now){record={count:0,until:now+60_000};attempts.set(ip,record)}
      const entered=(form.get('login')||'').trim().slice(0,64)
      if(record.count>=12)return html(req,res,429,loginForm(entered,'Слишком много попыток. Попробуйте через минуту.'))
      record.count++
      try{
        const cookie=await signIn((form.get('login')||'').trim(),form.get('password')||'')
        if(login)logout(token)
        res.setHeader('Set-Cookie','up_session='+cookie+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200'+(process.env.UNIPULSE_HTTPS==='1'?'; Secure':''))
        if(attempts.get(ip)===record)attempts.delete(ip)
        res.writeHead(303,{Location:'/'});return res.end()
      }catch(e){if(!(e instanceof RequestError))throw e;return html(req,res,401,loginForm(entered,e.message))}
    }
    if(path==='/'&&method==='GET'){
      if(!login)return html(req,res,200,loginForm())
      return account(login).work?html(req,res,200,page,login):html(req,res,200,portal)
    }
    if((path==='/my'||path==='/admin')&&method==='GET'){
      if(!login){res.writeHead(303,{Location:'/login'});return res.end()}
      if(path==='/admin')requireAdmin(login)
      else requireApplicant(login)
      return html(req,res,200,portal)
    }
    if(!path.startsWith('/api/'))throw new RequestError(404,'Страница не найдена.')
    if(!login)throw new RequestError(401,'Войдите в систему.')
    if(path==='/api/transcribe'&&method==='POST'){
      const type=(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()
      if(!['audio/webm','audio/mp4','audio/ogg','audio/wav'].includes(type))throw new RequestError(415,'Нужна аудиозапись.')
      if(!speechEnabled)throw new RequestError(503,'Голосовой ввод пока недоступен.')
      const bytes=await read(req,audioLimit)
      if(session(token)!==login)throw new RequestError(401,'Войдите снова.')
      const controller=new AbortController()
      res.once('close',()=>controller.abort())
      const result=await transcribe(login,type,bytes,controller.signal)
      if(res.destroyed)return
      if(session(token)!==login)throw new RequestError(401,'Войдите снова.')
      return respond(200,result)
    }
    if(path==='/api/photo'&&method==='GET'){
      const photo=photoFor(login,url.searchParams.get('id')||'')
      res.writeHead(200,{'Content-Type':'image/jpeg','Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin'})
      return res.end(photo)
    }
    if(path==='/api/connections'&&method==='GET'){
      requireApplicant(login)
      return respond(200,{telegram:telegramState(),connected:!!db.prepare('SELECT 1 FROM telegram WHERE login=? AND chat IS NOT NULL').get(login),email:emailState(login)})
    }
    if(path==='/api/my'&&method==='GET')return respond(200,{...personal(login),...feed(login),roles,telegram:telegramState(),email:emailState(login),speech:speechEnabled})
    if(path==='/api/admin'&&method==='GET')return respond(200,{...directory(login),departments,roles,me:account(login),telegram:telegramState(),ai:aiEnabled})
    if(method==='POST'&&['/api/admin','/api/suggest','/api/submit','/api/reply','/api/telegram','/api/email'].includes(path)){
      const body=await json(req,path==='/api/submit'?7040000:32000)
      if(session(token)!==login)throw new RequestError(401,'Войдите снова.')
      if(path==='/api/admin')return respond(200,administer(login,body))
      if(path==='/api/suggest')return respond(200,await suggest(login,body))
      if(path==='/api/submit')return respond(201,await submit(login,body))
      if(path==='/api/reply')return respond(200,reply(login,body))
      if(path==='/api/email')return respond(200,await emailAction(login,body))
      requireApplicant(login)
      return respond(200,body.action==='unlink'?unlink(login):issueLink(login))
    }
    if(method==='POST'&&(path==='/api/cases'||path==='/api/subscriptions')){
      const body=await json(req,524288)
      const authorize=()=>{
        if(session(token)!==login)throw new RequestError(401,'Войдите снова.')
        if(path==='/api/cases'&&body.revision!==revision())throw new RequestError(409,'Данные изменились. Обновите страницу и повторите действие.')
      }
      authorize()
      if(path==='/api/subscriptions'){requireApplicant(login);return respond(200,subscribe(login,body.types))}
      return respond(200,await decide(login,body,authorize))
    }
    if(path==='/api/imports')requireAdmin(login)
    if(['/api/reviews','/api/export','/api/chat','/api/chat/selection'].includes(path))requireWork(login)
    if(path==='/api/revision'&&method==='GET'){requireWork(login);return respond(200,{login,revision:revision()})}
    if(path==='/api/state'&&method==='GET'){
      requireWork(login)
      return respond(200,state(login))
    }
    if(path==='/api/chat/selection'&&method==='GET')return respond(200,selectionPage(login,Number(url.searchParams.get('id')),Number(url.searchParams.get('page')),workspace(login).audience))
    if(path==='/api/imports'&&method==='GET')return respond(200,db.prepare('SELECT id,actor,filename,stamp,result FROM imports ORDER BY id DESC LIMIT 100').all().map(row=>({...row,result:JSON.parse(String(row.result))})))
    if(path==='/api/imports'&&method==='POST'){
      if(!req.headers['content-type']?.startsWith('text/csv'))throw new RequestError(415,'Требуется CSV.')
      if(pendingImports>=maxPendingImports)throw new RequestError(429,'Очередь импорта занята. Повторите загрузку позже.')
      pendingImports++
      try{
        const name=url.searchParams.get('name')||'appeals.csv', bytes=await read(req,10_000_000)
        const authorize=()=>{
          if(session(token)!==login)throw new RequestError(401,'Войдите снова.')
          requireAdmin(login)
        }
        authorize()
        const uploadResult=(reply:Awaited<ReturnType<typeof importCsv>>)=>{
          authorize()
          const view=workspace(login)
          return {...reply,state:{...view,...resources(view),revision:revision()}}
        }
        if(req.headers.accept!=='application/x-ndjson')return respond(200,uploadResult(await importCsv(name,bytes,login,undefined,authorize)))
        res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'})
        const emit=(event:unknown)=>{if(!res.destroyed)res.write(JSON.stringify(event)+'\n')}
        try{
          const reply=await importCsv(name,bytes,login,update=>emit({type:'progress',...update}),authorize)
          emit({type:'result',...uploadResult(reply)})
        }catch(error){
          const known=error instanceof RequestError || error instanceof ModelError
          if(!known)console.error('UniPulse import failed',error instanceof Error?error.name:'unknown')
          emit({type:'error',error:known?error.message:'Не удалось завершить импорт.'})
        }
        return res.end()
      }finally{pendingImports--}
    }
    if(method==='POST'&&['/api/reviews','/api/chat','/api/export'].includes(path)){
      const body=await json(req,path==='/api/export'?2_000_000:32000)
      if(session(token)!==login)throw new RequestError(401,'Войдите снова.')
      requireWork(login)
      if(path==='/api/reviews')return respond(200,updateReview(login,body))
      if(path==='/api/chat')return respond(200,await answer(login,body))
      return send(req,res,200,'text/csv',exportReport(body,login))
    }
    if(path==='/api/logout'&&method==='POST'){logout(token);res.setHeader('Set-Cookie','up_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');return respond(200,{ok:true})}
    throw new RequestError(404,'Маршрут не найден.')
  }catch(error){
    const known=error instanceof RequestError || error instanceof ModelError
    if(!known)console.error('UniPulse request failed',error instanceof Error?error.name:'unknown')
    if(!res.headersSent)respond(known?error.status:500,{error:known?error.message:'Не удалось обработать запрос.'})
  }
})
server.once('listening',()=>{void startTelegram();startEmail()})
server.listen(port,'127.0.0.1',()=>console.log('UniPulse: http://127.0.0.1:'+port))
