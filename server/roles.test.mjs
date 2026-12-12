import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import sharp from 'sharp'

test('Аналитика по местам и срокам учитывает проблемы, часовой пояс и полноту дат',async()=>{
  const window={}
  runInNewContext(await readFile(new URL('./team.js',import.meta.url),'utf8'),{window})
  const reviews={
    a:{status:'done',dueAt:'2026-01-02T09:00:00Z',resolvedAt:'2026-01-02T09:00:00Z'},
    b:{status:'done',dueAt:'2026-01-02T10:00:00Z',resolvedAt:'2026-01-02T11:00:00Z'},
    c:{status:'done',at:'2026-01-04T10:00:00Z'},
    d:{status:'working',dueAt:new Date(Date.now()-60000).toISOString()},
    e:{status:'new',dueAt:new Date(Date.now()+3600000).toISOString()}
  }
  const ui=window.createWorkspaceTools({service:{me:{admin:true},reviews},h:String,icon:()=>''})
  const groups=Object.keys(reviews).map(id=>({
    id,title:id,start:Date.UTC(2026,0,2,11),ownerId:'D01',department:'Техника',
    sources:[{building:id==='a'?'A':'B',room:'101'}]
  }))
  groups[0].sources.push({...groups[0].sources[0]}, {building:'',room:''})
  ui.selectInsight('section','units')
  const facts=ui.insights(groups)
  assert.match(facts,/3 из 5 \(60%\)/)
  assert.match(facts,/2 ч/)
  assert.match(facts,/1 из 2/)
  ui.selectInsight('section','map')
  ui.selectInsight('building','A')
  ui.selectInsight('room','101')
  const map=ui.insights(groups)
  assert.ok(!map.includes('Корпус не указан'))
  assert.equal(ui.exportGroups(groups).length,1)
  assert.equal(ui.exportGroups(groups)[0].id,'a')
  // An empty period skips the chart render. Export must not reuse the previous room.
  assert.equal(ui.exportGroups([]).length,0)
  ui.selectInsight('section','dates')
  for(const [key,id] of [['late','d'],['soon','e']]){
    ui.selectInsight('when',key)
    ui.insights(groups)
    assert.equal(ui.exportGroups(groups).length,1)
    assert.equal(ui.exportGroups(groups)[0].id,id)
  }
})

test('Права, подача, общая проблема, переписка, подтверждения и передача',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'uni-access-'))
  const reservation=createServer().listen(0,'127.0.0.1')
  await once(reservation,'listening')
  const port=reservation.address().port
  await new Promise(resolve=>reservation.close(resolve))
  const url='http://127.0.0.1:'+port
  const p=spawn(process.execPath,['server/main.ts'],{env:{...process.env,PORT:String(port),
    UNIPULSE_DATA_DIR:dir,UNIPULSE_ADMIN:'owner',UNIPULSE_PASSWORD:'pw',
    OPENAI_API_KEY:'',TELEGRAM_BOT_TOKEN:'',RESEND_API_KEY:'',EMAIL_FROM:'',UNIPULSE_AI_URL:''}})
  t.after(async()=>{if(p.exitCode===null){const end=once(p,'exit');p.kill();await end}await rm(dir,{recursive:true,force:true})})
  p.stderr.on('data',d=>process.stderr.write(d))
  await once(p.stdout,'data')
  async function sign(login){
    const res=await fetch(url+'/login',{method:'POST',redirect:'manual',body:new URLSearchParams({login,password:'pw'})})
    assert.equal(res.status,303)
    const cookie=res.headers.get('set-cookie').split(';')[0]
    return async (path,body,status=200)=>{
      const r=await fetch(url+(path.startsWith('/')?path:'/api/'+path),{headers:{cookie,'content-type':typeof body==='string'?'text/csv':'application/json'},
        method:body===undefined?'GET':'POST',body:typeof body==='string'?body:JSON.stringify(body)})
      if(r.status!==status)assert.fail(path+' '+r.status+' '+(await r.text()).slice(0,200))
      if(r.headers.get('content-type').includes('jpeg'))return Buffer.from(await r.arrayBuffer())
      return r.headers.get('content-type').includes('json')?r.json():r.text()
    }
  }
  const admin=await sign('owner')
  await admin('/my',undefined,403)
  await admin('my',undefined,403)
  await admin('connections',undefined,403)
  for(const path of ['suggest','submit','reply','subscriptions','telegram','email']){
    await admin(path,{text:'Не работает проектор',types:[]},403)
  }
  assert.equal(Object.hasOwn(await admin('admin'),'routes'),false)
  for(const [login,role,unit] of [['one','student'],['two','teacher'],['local','staff','D12'],['other','staff','D02'],['guest','staff']]){
    await admin('admin',{action:'create',login,password:'pw',role,unit})
  }
  await admin('admin',{action:'create',login:'peer',password:'pw',role:'staff',unit:'D12'})
  const peer=await sign('peer')
  const [student,teacher,staff,other,guest]=await Promise.all(['one','two','local','other','guest'].map(sign))
  for(const client of [student,teacher,guest]){
    await client('admin',undefined,403);await client('chat',{scope:'global',q:'Покажи обращения'},403)
    await client('reviews',{},403);await client('export',{},403)
    await client('state',undefined,403)
    await client('/admin',undefined,403)
    await client('imports',undefined,403)
    await client('imports','csv',403)
    await client('chat/selection?id=1&page=1',undefined,403)
    await client('revision',undefined,403)
    await client('admin',{action:'edit',login:'local',role:'admin'},403)
  }
  await staff('imports','csv',403);await staff('imports',undefined,403);await staff('/admin',undefined,403)
  await teacher('admin',{action:'edit',role:'admin',login:'two'},403)
  const photo=(await sharp({create:{width:12,height:10,channels:3,background:'white'}}).png().toBuffer()).toString('base64')
  const payload={text:'Не работает проектор, мой текст',building:'Корпус 3',room:'310',interrupted:true}
  await student('submit',{...payload,photo:'bad'},422)
  const request={...payload,photo,role:'admin',author:'two',requestId:crypto.randomUUID()}
  const {id}=await student('submit',request,201)
  assert.equal((await student('submit',request,201)).id,id)
  await student('submit',{...request,text:'Другой случай'},409)
  const own=await student('my')
  assert.equal(own.tickets.length,1)
  assert.equal(own.tickets[0].interrupted,0)
  assert.equal(own.tickets[0].type,'Проекторы')
  const projector=(await staff('state')).groups.find(g=>g.sources.some(s=>s.id===id))
  assert.equal(projector.ownerId,'D12')
  assert.equal(own.tickets[0].department,projector.department)
  assert.equal((await teacher('my')).tickets.length,0)
  assert.equal((await other('state')).groups.length,0)
  assert.ok(!(await other('/')).includes('мой текст'))
  await other('photo?id='+id,undefined,404)
  const hidden=await other('chat',{scope:'global',q:'Найди обращение '+id})
  assert.deepEqual(hidden.refs,[])
  assert.match(hidden.text,/не найдено/)
  await teacher('photo?id='+id,undefined,404)
  assert.equal((await sharp(await staff('photo?id='+id)).metadata()).format,'jpeg')
  await teacher('reply',{id,action:'reply',text:'проверка'},404)
  const prompt=await student('suggest',{text:'Сломался проектор',clarify:true})
  assert.equal(prompt.clarification.key,'location')
  assert.equal((await student('my')).tickets.length,1)
  const match=await teacher('suggest',payload)
  assert.ok(match.match.key)
  assert.ok(!JSON.stringify(match).includes('мой текст'))
  assert.equal((await teacher('suggest',{...payload,room:'311'})).match,null)
  const requestJoin={...payload,join:match.match.key,text:'Проектор выключен'}
  const second=await teacher('submit',requestJoin,201)
  assert.equal((await teacher('submit',requestJoin,201)).id,second.id)
  const state=await staff('state')
  assert.equal(state.groups.length,1);assert.equal(state.groups[0].sources.length,2)
  const issue=state.groups[0].id
  assert.ok(state.linked[issue].some(s=>s.interrupted))
  await other('reviews',{id:issue,status:'done'},404)
  await other('chat',{scope:issue,q:'Что проверить?'},404)
  assert.ok(!(await other('export',{ids:[id],kind:'appeals'})).includes('мой текст'))
  const chat=await staff('chat',{scope:'global',q:'Покажи все обращения'})
  assert.equal(chat.selection.records.length,2)
  const review=(f,expected,body,status)=>f('reviews',{id:issue,expected,...body},status)
  await admin('admin',{action:'block',login:'owner'},400)
  await review(staff,null,{action:'classify',signal:'money'},403)
  await review(staff,null,{status:'working',assignee:'other'},400)
  await review(staff,null,{status:'working',assignee:'owner'},400)
  await review(staff,null,{status:'done',result:'Пропустить принятие'},403)
  await review(staff,null,{status:'sent',to:'D12'},400)
  let r=await review(staff,null,{status:'working'})
  const view=await peer('state')
  assert.deepEqual(view.permissionsById[issue],{statuses:[],assign:false,classify:false,question:false,deadline:false})
  await review(peer,r.at,{action:'deadline',hours:4},403)
  await review(staff,r.at,{action:'deadline',hours:-1},400)
  await review(staff,r.at,{action:'deadline',hours:4,status:'done'},400)
  const before=Date.now()
  r=await review(staff,r.at,{action:'deadline',hours:4})
  assert.ok(Date.parse(r.dueAt)>=before+14400000&&Date.parse(r.dueAt)<=Date.now()+14400000)
  assert.equal(r.status,'working')
  r=await review(admin,r.at,{action:'deadline',hours:null})
  assert.equal(r.dueAt,null)
  r=await review(staff,r.at,{action:'deadline',hours:72})
  for(const body of [{status:'new'},{status:'working'},{status:'working',assignee:'peer'},{status:'done',result:'Сменить статус'},{status:'sent',to:'D02',reason:'Передача'},{action:'question',ticket:id,text:'Запрос'}]){
    await review(peer,r.at,body,403)
  }
  await review(staff,null,{status:'done'},409)
  r=await review(staff,r.at,{action:'question',ticket:id,text:'С какого времени?'})
  assert.equal((await teacher('my')).tickets[0].messages.some(x=>x.kind==='question'),false)
  await student('reply',{id,expected:r.at,action:'reply',text:'С утра'})
  assert.ok(JSON.stringify((await staff('state')).linked).includes('С утра'))
  const change=async(client,action,params={},code=200)=>client('cases',{id:issue,action,revision:(await admin('state')).revision,...params},code)
  await change(peer,'split',{ids:[second.id]},403)
  await change(teacher,'merge',{},403)
  await change(admin,'split',{ids:[id,second.id]},400)
  await change(admin,'split',{ids:['unknown']},400)
  await change(admin,'split',{revision:'outdated',ids:[second.id]},409)
  const detached=await change(admin,'split',{ids:[second.id]})
  const copy=(await admin('state')).reviews[detached.created]
  assert.equal(copy.dueAt,r.dueAt)
  const earlier=await review(admin,copy.at,{id:detached.created,action:'deadline',hours:4})
  assert.equal((await teacher('my')).tickets[0].status,'new')
  assert.equal((await student('my')).tickets[0].status,'working')
  assert.equal((await staff('state')).groups.length,2)
  assert.ok(JSON.stringify((await staff('state')).linked[issue]).includes('С утра'))
  await change(admin,'merge',{other:detached.created})
  assert.equal((await teacher('my')).tickets[0].status,'working')
  assert.equal((await staff('state')).groups[0].sources.length,2)
  assert.equal((await sharp(await staff('photo?id='+id)).metadata()).format,'jpeg')
  r=(await admin('state')).reviews[issue]
  assert.equal(r.dueAt,earlier.dueAt)
  await guest('subscriptions',{types:['Проекторы']})
  await guest('subscriptions',{types:['Документы']},400)
  await change(peer,'publish',{text:'Не работает проектор'},403)
  await change(staff,'publish',{text:'Не работает проектор в аудитории 310'})
  await change(staff,'publish',{text:'Не работает проектор'},409)
  assert.equal((await guest('my')).notices.length,1)
  assert.equal((await other('my')).notices.length,0)
  assert.equal((await student('my')).notices.length,1)
  await review(staff,r.at,{status:'done',result:'Замена кабеля'},409)
  assert.deepEqual((await staff('state')).restoredIds,[])
  await change(staff,'restore')
  const afterRestore=await peer('state')
  assert.equal(afterRestore.alerts.length,0)
  assert.deepEqual(afterRestore.restoredIds,[issue])
  assert.deepEqual((await other('state')).restoredIds,[])
  assert.ok((await guest('my')).notices[0].ended)
  await review(staff,r.at,{status:'done'},400)
  r=await review(staff,r.at,{status:'done',result:'Замена кабеля'})
  assert.equal(r.resolvedAt,r.at)
  assert.equal(r.dueAt,earlier.dueAt)
  await review(admin,r.at,{action:'deadline',hours:4},403)
  await change(staff,'remember',{text:'Заменили разъём и проверили изображение.'})
  assert.equal((await peer('state')).solutions.length,1)
  assert.equal((await other('state')).solutions.length,0)
  assert.equal((await teacher('my')).tickets[0].result,'Замена кабеля')
  await review(staff,r.at,{status:'new'},403)
  await review(staff,r.at,{status:'sent',to:'D02',reason:'Перевод'},403)
  await teacher('reply',{id:second.id,action:'yes',expected:r.at})
  await student('reply',{id,action:'no',text:'Нет сигнала',expected:r.at})
  const reopened=(await staff('state')).reviews[issue]
  assert.equal((await staff('state')).solutions.length,0)
  assert.equal(reopened.status,'new');assert.ok(reopened.reopened)
  assert.equal(reopened.dueAt,null)
  assert.equal(reopened.resolvedAt,null)
  assert.equal((await teacher('my')).tickets[0].confirmed,null)
  await review(staff,reopened.at,{status:'sent',to:'D02'},400)
  const routed=await review(staff,reopened.at,{action:'deadline',hours:24})
  await review(staff,routed.at,{status:'sent',to:'D02',reason:'Проверить розетку'})
  assert.equal((await other('state')).reviews[issue].dueAt,routed.dueAt)
  assert.equal((await staff('state')).reviews[issue],undefined)
  assert.equal((await staff('state')).turns.length,0)
  await staff('chat/selection?id='+chat.selection.id+'&page=1',undefined,404)
  assert.equal((await other('state')).groups[0].type,'Проекторы')
  await staff('photo?id='+id,undefined,404)
  await admin('imports?name=test.csv','appeal_id,created_at,building,room,text\nC1,2026-12-11 13:15,Корпус 4,401,Не работает проектор\n')
  assert.equal((await other('state')).groups[0].sources.length,2)
  assert.equal((await student('my')).tickets.length,1)
  const csvIssue=(await admin('state')).groups.find(g=>g.sources.some(s=>s.id==='C1'))
  const extraCsv='appeal_id,created_at,building,room,text\nC2,2026-12-11 13:16,Корпус 4,401,Не работает проектор\n'
  await admin('imports?name=test.csv',extraCsv)
  const base=(await admin('state')).groups.find(g=>g.id===csvIssue.id)
  assert.equal(base.sources.length,2)
  const separate=await change(admin,'split',{id:base.id,ids:['C1']})
  await admin('imports?name=test.csv',extraCsv.replace('C2','C3'))
  const retained=(await admin('state')).groups
  assert.deepEqual(retained.find(g=>g.id===base.id).sources.map(s=>s.id),['C2'])
  assert.deepEqual(retained.find(g=>g.id===separate.created).sources.map(s=>s.id),['C1'])
  await change(admin,'merge',{id:base.id,other:separate.created})
  await admin('imports?name=test.csv',extraCsv.replace('C2','C4'))
  const after=(await admin('state')).groups
  assert.deepEqual(after.find(g=>g.id===base.id).sources.map(s=>s.id),['C1','C2'])
  assert.equal(after.flatMap(g=>g.sources).length,6)
  assert.equal(new Set(after.flatMap(g=>g.sources.map(s=>s.id))).size,6)
  const visibleBefore=(await staff('state')).groups.map(g=>g.id)
  assert.ok(visibleBefore.length)
  await admin('admin',{action:'route',type:'Проекторы',unit:'D03'},403)
  assert.deepEqual((await staff('state')).groups.map(g=>g.id),visibleBefore)
  await admin('admin',{action:'block',login:'other'})
  await other('state',undefined,401)
  await admin('admin',{action:'edit',login:'local',role:'student'})
  await staff('state',undefined,401)
  await (await sign('local'))('state',undefined,403)
  await student('telegram',{},503)
  await student('email',{action:'request',address:'test@example.com'},503)
  assert.deepEqual((await student('connections')).email,{enabled:false,address:null,pending:null})
  const docs={text:'Мне нужна справка об обучении',room:'310',building:'Корпус 3'}
  await student('submit',docs,201)
  assert.equal((await teacher('suggest',docs)).match,null)
  assert.equal((await student('my')).tickets[0].category,'Документы')
  const docsIssue=(await admin('state')).groups.find(g=>g.type==='Справки')
  await review(admin,null,{id:docsIssue.id,action:'classify',signal:'money'})
  assert.equal((await student('my')).tickets[0].type,'Стипендии')
  const corrected=(await admin('state')).groups.find(g=>g.id===docsIssue.id)
  assert.equal(corrected.signal,'money')
  assert.notEqual(corrected.title,docsIssue.title)
  assert.notEqual(corrected.recommendation,docsIssue.recommendation)
  assert.deepEqual(corrected.sources,docsIssue.sources)
  await admin('admin',{action:'enable',login:'other'})
  await admin('admin',{action:'edit',login:'other',role:'staff',unit:'D13'})
  const assigned=await sign('other')
  assert.equal((await assigned('state')).groups.length,1)
  const saved=await review(admin,(await admin('state')).reviews[docsIssue.id].at,{id:docsIssue.id,status:'working',assignee:'other'})
  assert.equal(saved.assignee,'other')
  assert.equal((await admin('admin')).accounts.find(a=>a.login==='other').assigned,1)
  await admin('admin',{action:'block',login:'other'})
  await assigned('state',undefined,401)
  const freed=(await admin('state')).reviews[docsIssue.id]
  assert.equal(freed.status,'new')
  assert.equal(freed.assignee,'')
  await admin('admin',{action:'edit',login:'peer',role:'staff',unit:'D13'})
  await peer('state',undefined,401)
  const next=await sign('peer')
  const taken=await review(next,freed.at,{id:docsIssue.id,status:'working'})
  assert.equal(taken.assignee,'peer')
  await admin('admin',{action:'edit',login:'peer',role:'teacher'})
  await next('state',undefined,401)
  assert.equal((await admin('state')).reviews[docsIssue.id].status,'new')
})

test('Telegram и почта — привязка, создание, защита от дублей, статус, доставка и отзыв',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'uni-bot-'))
  process.env.UNIPULSE_DATA_DIR=dir
  process.env.TELEGRAM_BOT_TOKEN='fixture'
  process.env.RESEND_API_KEY='fixture'
  process.env.EMAIL_FROM='test@example.com'
  const {emailAction,emailState,deliverEmail}=await import('./email.ts')
  const {db,createEmployee}=await import('./store.ts')
  const {received,issueLink,startTelegram,deliverNotice}=await import('./telegram.ts')
  const {personal,updateReview}=await import('./workflow.ts')
  const real=global.fetch
  t.after(async()=>{global.fetch=real;db.close();await rm(dir,{recursive:true,force:true})})
  const mails=[],sent=[]
  let commands
  global.fetch=async (url,options)=>{
    if(url==='https://api.resend.com/emails'){
      mails.push(JSON.parse(options.body))
      return Response.json({id:'sent'})
    }
    if(url.endsWith('/sendMessage')){
      sent.push(JSON.parse(options.body))
      return Response.json({ok:true,result:{message_id:sent.length}})
    }
    if(url.endsWith('/setMyCommands')){
      commands=JSON.parse(options.body).commands
      return Response.json({ok:true,result:true})
    }
    if(url.endsWith('/getFile'))return Response.json({ok:true,result:{file_size:200,file_path:'photos/one.jpg'}})
    if(url.endsWith('/photos/one.jpg'))return new Response(await sharp({create:{width:8,height:8,channels:3,background:'white'}}).jpeg().toBuffer())
    if(url.endsWith('/getMe'))return Response.json({ok:true,result:{username:'unipulse_chesu_bot'}})
    if(url.endsWith('/getUpdates'))return new Promise(()=>{})
    throw Error('unexpected network call')
  }
  createEmployee('manager','pw');createEmployee('student','pw','student')
  void startTelegram()
  await new Promise(resolve=>setImmediate(resolve))
  assert.throws(()=>issueLink('manager'),/Личные обращения/)
  assert.ok(commands.some(c=>c.command==='status'))
  const link=new URL(issueLink('student').url)
  assert.equal(link.pathname,'/unipulse_chesu_bot')
  const code=link.searchParams.get('start')
  const request={action:'request',address:'Student@example.com'}
  await assert.rejects(emailAction('manager',request),/Личные обращения/)
  await assert.rejects(emailAction('student',{...request,address:'a@b.org,b@c.org'}),/Проверьте/)
  await emailAction('student',request)
  assert.equal(emailState('student').pending,'student@example.com')
  assert.equal(emailState('student').address,null)
  await assert.rejects(emailAction('student',request),/Новый код/)
  const confirm={action:'confirm',code:mails[0].text.match(/\d{6}/)[0]}
  await assert.rejects(emailAction('student',{...confirm,code:'wrong'}),/не подошёл/)
  await emailAction('student',confirm)
  assert.equal(emailState('student').address,'student@example.com')
  await assert.rejects(emailAction('student',confirm),/истёк/)
  const msg=(text,id=13)=>received({chat:{id,type:'private'},from:{id},message_id:123,text})
  assert.match(await msg('/start '+code),/подключены/)
  assert.match(await msg('/start '+code,14),/недействительна/)
  const post={chat:{id:13,type:'private'},from:{id:13},message_id:123,photo:[{file_id:'01'}],caption:'/new Сломался проектор'}
  await received(post);await received(post)
  const {tickets}=personal('student')
  assert.equal(tickets.length,1)
  assert.equal(tickets[0].photo,1)
  const id=tickets[0].id
  assert.ok((await msg('/status')).includes(id))
  const {decide,subscribe}=await import('./decisions.ts')
  subscribe('student',['Проекторы'])
  await decide('manager',{id:'WEBCASE-'+id,action:'publish',text:'В корпусе нет изображения на экране'},()=>{})
  assert.equal(db.prepare('SELECT count(*) n FROM notices WHERE login=?').get('student').n,1)
  assert.equal(db.prepare('SELECT count(*) n FROM email_outbox').get().n,1)
  await deliverEmail()
  assert.deepEqual(mails[1].to,['student@example.com'])
  assert.match(mails[1].text,/изображения/)
  await decide('manager',{id:'WEBCASE-'+id,action:'restore'},()=>{})
  assert.equal(db.prepare('SELECT count(*) n FROM notices WHERE login=?').get('student').n,2)
  await msg('/reply '+id+' Проверили утром')
  updateReview('manager',{id:'WEBCASE-'+id,status:'done',result:'Исправили'})
  assert.ok(db.prepare('SELECT * FROM notices WHERE login=?').get('student'))
  await msg('/yes '+id)
  assert.ok(personal('student').tickets[0].confirmed)
  await msg('/no '+id+' Проблема повторилась')
  const reopened=personal('student').tickets[0]
  assert.equal(reopened.status,'new')
  assert.ok(reopened.messages.some(m=>m.kind==='result'&&m.body==='Исправили'))
  for(let n=1;n<=10;n++)await received({...post,message_id:n,photo:undefined,caption:'/new Проблема '+n})
  assert.match(await msg('/status'),/Страница 1 из 2/)
  assert.ok(!(await msg('/status')).includes(id))
  assert.ok((await msg('/status 2')).includes(id))
  assert.ok(db.prepare('SELECT count(*) n FROM email_outbox').get().n>=2)
  await emailAction('student',{action:'unlink'})
  assert.equal(emailState('student').address,null)
  assert.equal(db.prepare('SELECT count(*) n FROM email_outbox').get().n,0)
  assert.equal(personal('student').connected,true)
  createEmployee('another','pw','teacher')
  await emailAction('another',{action:'request',address:'teacher@example.com'})
  const expiredCode=mails.at(-1).text.match(/\d{6}/)[0]
  db.prepare('UPDATE email_codes SET expires=0 WHERE login=?').run('another')
  await assert.rejects(emailAction('another',{action:'confirm',code:expiredCode}),/истёк/)
  assert.equal(emailState('another').address,null)
  createEmployee('third','pw','student')
  await emailAction('third',{action:'request',address:'third@example.com'})
  const valid=mails.at(-1).text.match(/\d{6}/)[0]
  const wrong=valid==='111111'?'222222':'111111'
  for(let i=0;i<5;i++){
    await assert.rejects(emailAction('third',{action:'confirm',code:wrong}),i<4?/не подошёл/:/закончились/)
  }
  await assert.rejects(emailAction('third',{action:'confirm',code:valid}),/истёк/)
  assert.equal(emailState('third').address,null)
  await t.test('Вопросы в Telegram привязаны к обращению, ответ из кабинета и закрытие снимают запрос',async()=>{
    for(let n=0;n<20&&await deliverNotice()===1000;n++){}
    assert.ok(sent.length>0&&sent.every(m=>!m.reply_markup))
    const [first,second]=personal('student').tickets.map(t=>t.id)
    const ticket=key=>personal('student').tickets.find(t=>t.id===key)
    const review=(key,values)=>updateReview('manager',{id:'WEBCASE-'+key,expected:ticket(key).version,...values})
    const ask=async(key,text)=>{
      review(key,{action:'question',ticket:key,text})
      assert.equal(await deliverNotice(),1000)
      assert.equal(sent.at(-1).text,'Вопрос по обращению '+key+'\n\n'+text)
      assert.equal(sent.at(-1).reply_markup.force_reply,true)
      return sent.length
    }
    const answer=(message_id,text,chat=13)=>received({chat:{id:chat,type:'private'},from:{id:chat},message_id:500+message_id,
      text,reply_to_message:{message_id}})
    const a=await ask(first,'Когда это началось?'),b=await ask(second,'В какой аудитории?')
    assert.equal(await deliverNotice(),3000)
    assert.match(await msg('Тест'),/нескольким/)
    assert.match(await answer(a,'Другой пользователь',14),/Войдите/)
    assert.ok((await answer(a,'Вчера')).includes(first))
    assert.match(await answer(a,'Вчера'),/не связано/)
    assert.deepEqual(ticket(first).messages.filter(m=>m.kind==='answer').map(m=>m.body),['Вчера'])
    assert.equal(ticket(second).messages.at(-1).kind,'question')
    assert.ok((await msg('В аудитории 310')).includes(second))
    assert.equal(ticket(second).messages.at(-1).body,'В аудитории 310')
    assert.match(await answer(b,'Поздний ответ'),/не связано/)
    const c=await ask(first,'Сейчас работает?')
    const {reply}=await import('./workflow.ts')
    reply('student',{action:'reply',id:first,text:'Да',expected:ticket(first).version})
    assert.match(await answer(c,'Ещё раз'),/не связано/)
    const d=await ask(second,'Всё исправили?')
    review(second,{status:'done',result:'Готово'})
    assert.match(await answer(d,'Уже закрыто'),/не связано/)
  })
  await msg('/stop')
  assert.equal(personal('student').connected,false)
  assert.ok(!(await msg('/status')).includes(id))
})
