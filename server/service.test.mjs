import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { clarify } from './semantic-analysis.ts'
import { reportDay } from './chat-intent.ts'
import { byNumber, calendarFilter, rankGroups, dailyBreakdown } from './chat-search.ts'

test('Точный номер в пределах доступных обращений и похожие номера',()=>{
  const groups=[{sources:[{id:'UP-0489'},{id:'UP-04890'},{id:'WEB-01FA'},{id:'T-711'}]}]
  for(const q of ['UP‑0489','Найди up 0489','UP489','№ 489','#489','обращение номер 489']){
    assert.deepEqual(byNumber(q,groups).sources.map(s=>s.id),['UP-0489'])
  }
  assert.deepEqual(byNumber('T-711 и WEB-01fa',groups).sources.map(s=>s.id).sort(),['T-711','WEB-01FA'])
  assert.deepEqual(byNumber('кабинет № 489',groups),{sources:[],missing:[]})
  assert.deepEqual(byNumber('UP-0489',[{sources:[{id:'UP-04890'}]}]).missing,['up-0489'])
  assert.deepEqual(byNumber('UP-489',[{sources:[{id:'UP-0489'},{id:'UP-00489'}]}]).sources,[])
})

test('Календарные границы, разные корпуса и полная статистика по дням',()=>{
  const first=Date.UTC(2026,9,14),last=Date.UTC(2026,9,17)
  for(const q of ['14–17 октября','с 14 по 17 октября 2026','14.10.2026 - 17.10.2026','2026-10-14 по 2026-10-17']){
    const dates=calendarFilter(q,last)
    assert.equal(dates.start,first)
    assert.equal(dates.end,last)
    assert.equal(dates.invalid,false)
  }
  for(const q of ['31.02.2026','с 17 по 14 октября','0–17 октября'])assert.ok(calendarFilter(q,last).invalid)
  const group=(building,n)=>({building,room:'4-18',title:'Сеть',signal:'network',sources:Array.from({length:n},(_,i)=>({id:building+i,text:'Нет сети',time:last+i}))})
  const all=[group('Корпус М',9),group('Корпус К',1)]
  const q='Когда повторялись сбои сети в 4-18 в корпусе М по дням?'
  const result=dailyBreakdown(q,rankGroups(all,q),false)
  assert.equal(result.ids.length,9)
  assert.match(result.text,/17 октября 2026 г. — 9 обращений/)
  assert.doesNotMatch(result.text,/Корпус К/)
  assert.equal(dailyBreakdown(q,all,false,{start:first,end:first}).ids.length,0)
})

test('Несовместимый симптом отклоняется также при загрузке из кеша',async()=>{
  const db=new DatabaseSync(':memory:')
  db.exec('CREATE TABLE ai_classification(fingerprint TEXT PRIMARY KEY, payload TEXT)')
  const cases=[
    ['other','Переполнены урны у входа','other'],
    ['water','Кран в кухне постоянно течёт','other'],
    ['portal','Электронное табло показывает старое расписание','other'],
    ['chairs','Дверь в лабораторию заклинило','other'],
    ['chairs','У парты отпала боковая панель','chairs'],
    ['window','После авторизации возникает окно входа','other'],
    ['pc','Перестала работать мышь на компьютере','other'],
    ['pc','В кабинете не запускается компьютер','pc']
  ]
  const rows=cases.map(([,text],i)=>({id:String(i),text,building:'',room:'',signal:'other'}))
  let calls=0
  const predict=async()=>{
    calls++
    return Object.fromEntries(cases.map(([signal],i)=>['row_'+i,{signal,department:'D02',passage:0,title:'Тема',action:'Проверить'}]))
  }
  for(const online of [true,false]){
    const input=structuredClone(rows)
    const verdicts=await clarify(input,[{id:'D02'}],db,online,undefined,predict)
    assert.equal(verdicts.get('0').department,'')
    assert.equal(verdicts.get('1').department,'D02')
    assert.deepEqual(input.map(s=>s.signal),cases.map(c=>c[2]))
  }
  assert.equal(calls,1)
  db.close()
})

test('Login, atomic imports, grouping, reviews, exports and chat survive restart',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'unipulse-test-'))
  const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening')
  const port=reservation.address().port;await new Promise(r=>reservation.close(r))
  let child,cookie='',aiUrl='',modelRequest,official=false,badQuote=false
  const analysisInputs=[]
  const pass=randomBytes(16).toString('hex')
  const provider=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk
    modelRequest=JSON.parse(body)
    if(official){
      assert.equal(req.headers.authorization,'Bearer fixture-only')
      assert.equal(modelRequest.model,'gpt-5.4-mini')
      assert.equal(modelRequest.store,false)
      assert.equal(modelRequest.response_format.json_schema.strict,true)
      if(modelRequest.response_format.json_schema.name==='unipulse_classification'){
        assert.match(modelRequest.messages[0].content,/и объекта, и конкретного симптома/)
        const {appeals}=JSON.parse(modelRequest.messages[1].content)
        analysisInputs.push(...appeals.map(a=>a.passages.join(' ')))
        const findings=Object.fromEntries(appeals.map(({id})=>[id,{signal:'other',department:'D12',passage:badQuote?999:0,title:'Уточнить событие',action:'Проверить исходное сообщение.'}]))
        res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(findings)}}]}))
        return
      }
    }
    res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({text:'Проверьте исходные сообщения.',refs:['T-501','not-a-source']})}}]}))
  })
  const url='http://127.0.0.1:'+port
  async function start(){
    const args=official?['--import',pathToFileURL(join(dir,'mock.mjs')).href,'server/main.ts']:['server/main.ts']
    child=spawn(process.execPath,args,{env:{...process.env,OPENAI_API_KEY:official?'fixture-only':'',OPENAI_MODEL:'gpt-5.4-mini',UNIPULSE_AI_KEY:'',TELEGRAM_BOT_TOKEN:'',PORT:String(port),UNIPULSE_DATA_DIR:dir,UNIPULSE_ADMIN:'test',UNIPULSE_PASSWORD:pass,UNIPULSE_AI_URL:aiUrl,UNIPULSE_AI_MODEL:aiUrl?'fixture':''},stdio:['ignore','pipe','pipe']})
    for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error('Server exited');try{if((await fetch(url+'/health')).ok)return}catch{}await new Promise(r=>setTimeout(r,60))}
    throw Error('Server did not start')
  }
  async function stop(){if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill();await exited}}
  const api=(path,data)=>fetch(url+'/api/'+path,data===undefined?{headers:{cookie}}:{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(data)})
  const csv=(text)=>fetch(url+'/api/imports?name=test.csv',{method:'POST',headers:{cookie,'content-type':'text/csv'},body:text})
  const streamCsv=async text=>{
    const res=await fetch(url+'/api/imports?name=test.csv',{method:'POST',headers:{cookie,'content-type':'text/csv',accept:'application/x-ndjson'},body:text})
    assert.match(res.headers.get('content-type'),/ndjson/)
    return (await res.text()).trimEnd().split('\n').map(line=>JSON.parse(line))
  }
  try{
    await start()
    assert.equal((await api('state')).status,401)
    const login=await fetch(url+'/login',{method:'POST',redirect:'manual',body:new URLSearchParams({login:'test',password:pass})})
    assert.equal(login.status,303);cookie=login.headers.get('set-cookie').split(';')[0]
    const app=await fetch(url+'/',{headers:{cookie,'accept-encoding':'gzip'}})
    const policy=app.headers.get('content-security-policy')
    const nonce=policy?.match(/script-src 'nonce-([^']+)'/)?.[1]
    assert.ok(nonce);assert.equal(app.headers.get('content-encoding'),'gzip')
    const scripts=[...(await app.text()).matchAll(/<script\b[^>]*>/g)]
    assert.ok(scripts.length>1);assert.ok(scripts.every(([tag])=>tag.includes('nonce="'+nonce+'"')))
    const empty=await (await api('state')).json()
    assert.equal(empty.appeals.length,0)
    assert.equal(empty.groups.length,0)
    assert.ok(empty.departments.some(d=>d.id==='D12'))
    const samples=Array.from({length:497},(_,i)=>
      ['R-'+i,'2026-12-08 09:00','Корпус А',100+i%105,'Не закрывается окно'].join(','))
    for(const [i,time] of ['09:15','10:02','10:15'].entries())
      samples.push(['UP-0'+(497+i),'2026-12-09 '+time,'Корпус Б',207,'Повреждена розетка'].join(','))
    assert.equal((await csv('appeal_id,created_at,building,room,text\n'+samples.join('\n'))).status,200)
    const initial=await (await api('state')).json();assert.equal(initial.appeals.length,500);assert.equal(initial.groups.length,106)
    const countQuestion='Сколько всего обращений в системе? Укажи только количество.'
    const count=await (await api('chat',{scope:'global',q:countQuestion})).json()
    assert.equal(count.text,'500');assert.deepEqual(count.refs,[])
    const list=await (await api('chat',{scope:'global',q:'Покажи проблемы'})).json()
    assert.ok(list.refs.length>0)
    const summary=await (await api('chat',{scope:'global',q:'Какие темы встречаются чаще?'})).json()
    assert.deepEqual(summary.refs,[])
    const header='appeal_id,created_at,building,room,text\n'
    const row='T-501,2026-12-11 12:00,Корпус Т,909,Не работает интернет в аудитории 909\n'
    const runs=await Promise.all([csv(header+row+row),csv(header+row)])
    const results=await Promise.all(runs.map(r=>r.json()))
    assert.equal(results.reduce((n,r)=>n+r.result.added,0),1)
    assert.equal(results.reduce((n,r)=>n+r.result.duplicates,0),2)
    const conflict=(await (await csv(header+'skip,,,,\n'+row.replace('интернет','проектор'))).json()).result
    assert.equal(conflict.conflicts,1)
    assert.ok(conflict.issues.some(i=>i.row===3&&i.message.includes('T-501')))
    assert.equal((await csv('wrong,headers\na,b')).status,422)
    const anonymous='created_at,room,text\n2026-12-11 09:00,900,Сломалась дверь\n'
    assert.equal((await (await csv(anonymous)).json()).result.added,1)
    assert.equal((await (await csv(anonymous)).json()).result.duplicates,1)
    const before=(await (await api('state')).json()).groups.find(g=>g.sources.some(s=>s.id==='T-501'))
    assert.equal((await api('reviews',{id:before.id,status:'sent',to:'D12',expected:null})).status,200)
    assert.equal((await api('reviews',{id:before.id,status:'done',expected:null})).status,409)
    const newer=await (await csv(header+row.replace('T-501','T-502').replace('12:00','11:58'))).json()
    assert.ok(newer.result.updated.includes(before.id))
    assert.equal(newer.state.reviews[before.id].status,'sent')
    const reply=await (await api('chat',{scope:before.id,q:'Что сказано в отмеченном сообщении?',clips:[{id:'T-501',text:'Не работает интернет'}]})).json()
    assert.ok(reply.refs.includes('T-501'));assert.equal(reply.mode,'search')
    assert.equal((await api('chat',{scope:before.id,q:'?',clips:[{id:'other',text:'x'}]})).status,400)
    assert.ok((await (await api('export',{ids:[before.id],kind:'issues'})).text()).includes('T-501'))
    const exported=await (await api('export',{ids:['T-501','T-501'],kind:'appeals'})).text()
    assert.equal(exported.trim().split('\r\n').length,2)
    assert.equal((await api('imports')).status,200)
    await stop();provider.listen(0,'127.0.0.1');await once(provider,'listening');aiUrl='http://127.0.0.1:'+provider.address().port+'/v1';await start()
    const after=await (await api('state')).json();assert.equal(after.appeals.length,503);assert.equal(after.turns.length,4);assert.equal(after.reviews[before.id].status,'sent')
    assert.equal(after.turns.find(t=>t.q===countQuestion).text,'500')
    const ai=await (await api('chat',{scope:before.id,q:'Что проверить?',clips:[]})).json()
    assert.deepEqual(ai.refs,['T-501']);assert.equal(ai.mode,'model');assert.equal(JSON.parse(modelRequest.messages[1].content).previous.length,1)
    for(const [scope,q,expected] of [
      [before.id,'Сколько обращений в этой проблеме? Только число.','2'],
      ['global','Сколько проблем передано? Одним числом.','1'],
      ['global',countQuestion,'503']
    ]){
      const lastRequest=modelRequest
      const turn=await (await api('chat',{scope,q})).json()
      assert.equal(turn.text,expected);assert.deepEqual(turn.refs,[]);assert.equal(modelRequest,lastRequest)
    }
    const lookup=await (await api('chat',{scope:'global',q:'Найди обращение up‑0498. Где и когда оно поступило?'})).json()
    const {context,requestedIds}=JSON.parse(modelRequest.messages[1].content)
    assert.deepEqual(requestedIds,['UP-0498'])
    assert.equal(context.length,1)
    assert.deepEqual(context[0].sources.map(s=>s.id),requestedIds)
    assert.equal(context[0].sources[0].createdAt,'2026-12-09 10:02:00')
    assert.equal(context[0].start,'2026-12-09 09:15:00')
    assert.equal(context[0].end,'2026-12-09 10:15:00')
    assert.deepEqual(lookup.refs,[context[0].id])
    const selected=await (await api('chat',{scope:'global',q:'Покажи их'})).json()
    assert.deepEqual(selected.selection.records.map(s=>s.id),requestedIds)
    const previousRequest=modelRequest
    const missing=await (await api('chat',{scope:'global',q:'Найди UP-99999'})).json()
    assert.deepEqual(missing.refs,[])
    assert.equal(modelRequest,previousRequest)
    await stop()
    // Intercept the official HTTPS request in the child and its worker. No external traffic or real key.
    await writeFile(join(dir,'mock.mjs'),`const real=globalThis.fetch; globalThis.fetch=(url,options)=>{
      if(url!=='https://api.openai.com/v1/chat/completions') throw Error('Unexpected provider URL')
      return real(${JSON.stringify(aiUrl+'/chat/completions')},options)
    }`)
    official=true
    await start()
    const newRow='AI-1,2026-12-11 13:15,Корпус Т,909,Загадочный флаксомер. Контакт somebody@example.org\n'
    const events=await streamCsv(header+newRow)
    const imported=events.at(-1)
    assert.equal(imported.type,'result')
    assert.deepEqual(events.filter(e=>e.status==='done').map(e=>e.step),['file','duplicates','topics','ai','groups','save'])
    assert.ok(events.some(e=>e.step==='ai'&&e.detail.includes('из')))
    assert.equal(imported.result.added,1)
    const enriched=imported.state.groups.find(g=>g.sources.some(s=>s.id==='AI-1'))
    assert.equal(enriched.ownerId,'D12')
    assert.equal(enriched.aiEvidence.id,'AI-1')
    assert.ok(enriched.sources.find(s=>s.id==='AI-1').text.includes(enriched.aiEvidence.quote))
    assert.ok(analysisInputs.length>1)
    assert.ok(!analysisInputs.join('').includes('somebody@example.org'))
    const calls=analysisInputs.length
    const repeated=await streamCsv(header+newRow)
    assert.deepEqual(repeated.filter(e=>e.status==='skipped').map(e=>e.step),['topics','ai','groups'])
    assert.equal(repeated.at(-1).result.duplicates,1)
    const malformed=await streamCsv('wrong,headers\na,b')
    assert.equal(malformed.at(-1).type,'error')
    assert.equal(malformed.at(-2).step,'file')
    assert.equal(analysisInputs.length,calls)
    const globalReply=await (await api('chat',{scope:'global',q:'Сколько обращений?',clips:[]})).json()
    assert.equal(globalReply.mode,'data');assert.equal(globalReply.text,'504 обращения')
    assert.deepEqual(globalReply.refs,[])
    badQuote=true
    const invalid=await csv(header+'AI-2,2026-12-11 13:20,Корпус Т,909,Спорный мегатрон\n')
    assert.equal(invalid.status,502)
    assert.equal((await (await api('state')).json()).appeals.length,504)
    await stop();official=false;aiUrl='';await start()
    const yesterday=reportDay(-1),stamp=new Date(yesterday).toISOString().slice(0,10)
    const ask=async(q,scope='global')=>(await api('chat',{q,scope})).json()
    const extra=Array.from({length:7},(_,i)=>'Y-'+i+','+stamp+' '+(i===0?'00:00':'23:59')+',Корпус Т,909,Не работает интернет').join('\n')
    assert.equal((await csv(header+extra)).status,200)
    const data=await (await api('state')).json()
    const expected=data.appeals.filter(s=>s.time!==null&&s.time>=yesterday&&s.time<yesterday+86400000).map(s=>s.id).sort()
    for(const q of ['Сколько обращений за вчера? Только число','Сколько вчера поступило заявок? Ответь числом','Количество сообщений за вчерашний день, только цифру']){
      const count=await ask(q);assert.equal(count.text,String(expected.length));assert.deepEqual(count.refs,[])
    }
    assert.equal((await csv(header+extra.split('\n')[0].replace('Y-0','Y-late'))).status,200)
    await stop();await start()
    for(const q of ['Покажи их','А какие именно?','Можно посмотреть список этих обращений?']){
      const {selection}=await ask(q)
      const found=selection.records.map(s=>s.id)
      for(let page=2;page<=selection.pages;page++){
        const more=await (await api('chat/selection?id='+selection.id+'&page='+page)).json()
        found.push(...more.records.map(s=>s.id))
      }
      assert.deepEqual(found.sort(),expected)
    }
    const localId=data.groups.find(g=>g.sources.some(s=>s.id==='Y-0')).id
    const scoped=await ask('Сколько было сообщений за вчера? Только число',localId)
    const subset=await ask('Выведи их списком',localId)
    assert.ok(subset.selection.records.every(s=>s.id.startsWith('Y-')))
    assert.ok(Number(scoped.text)>=subset.selection.records.length)
    const older=data.groups.find(g=>g.sources.every(s=>s.time<yesterday||s.time>=yesterday+86400000))
    if(older){
      assert.equal((await ask('Сколько обращений вчера? Только число',older.id)).text,'0')
      assert.deepEqual((await ask('Покажи их',older.id)).selection.records,[])
    }
    await api('logout',{});assert.equal((await api('state')).status,401)
    for(let i=0;i<13;i++){
      const failed=await fetch(url+'/login',{method:'POST',body:new URLSearchParams({login:'try"again',password:'only-for-this-test'})})
      assert.equal(failed.status,i===12?429:401)
      assert.match(failed.headers.get('content-type'),/text\/html/)
      const form=await failed.text()
      assert.match(form,/value="try&quot;again"/)
      assert.ok(!form.includes('only-for-this-test'))
    }
  }finally{await stop();if(provider.listening)await new Promise(r=>provider.close(r));await rm(dir,{recursive:true,force:true})}
})
