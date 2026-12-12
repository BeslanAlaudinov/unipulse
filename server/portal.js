(()=>{
'use strict'
const $=s=>document.querySelector(s), admin=location.pathname==='/admin'
const h=x=>String(x??'').replace(/[<>"'&]/g,k=>({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[k]))
const paths={mail:'M3 5h18v14H3z M3 6l9 7 9-7',bell:'M18 9a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8M10 20a2 2 0 0 0 4 0',back:'M20 12H4m7-7-7 7 7 7',home:'M3 4h18v16H3z M9 4v16 M12 9h6m-6 4h4',user:'M4 20v-1a8 7 0 0 1 16 0v1 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',note:'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6m-6 4h4',add:'M12 5v14 M5 12h14',close:'M6 6l12 12M6 18 18 6',logout:'M9 4H4v16h5m5-13 5 5-5 5m5-5H8',down:'m6 9 6 6 6-6',check:'m4 12 5 5 11-11',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l4 2',send:'M21 3 3 10l8 3 3 8 7-18ZM11 13 21 3'}
const icon=k=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[k]+'"/></svg>'
const btn=(a,t,id='',cls='',i='')=>'<button type="button" class="'+cls+'" data-do="'+a+'" data-id="'+h(id)+'">'+(i?icon(i):'')+h(t)+'</button>'
const modal=$('#dialog'),main=$('#content')
const currentTab=()=>Object.keys(UniNav.adminTabs).find(k=>'#'+k===location.hash)||'people'
let data,tab=currentTab(),inFlight=false,focusTicket='',revision=0
const newKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
const time=(x,wall=false)=>new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short',timeZone:wall?'UTC':'Europe/Moscow'}).format(new Date(x))
async function api(path,body){
 const res=await fetch('/api/'+path,{signal:AbortSignal.timeout(45000),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})}).catch(()=>{
   throw Error('Нет ответа от сервера. Проверьте соединение и попробуйте ещё раз.')
 })
 if(res.status===403&&path==='admin'&&!body){main.replaceChildren();$('#rail').replaceChildren();location.replace('/');throw Error('Доступ изменился.')}
 if(res.status===401){location.replace('/login');throw Error('Войдите снова.')}
 const obj=await res.json()
 if(!res.ok)throw Object.assign(Error(obj.error||'Не удалось выполнить запрос.'),{status:res.status})
 return obj
}
function notice(text){$('#toast').textContent=text;clearTimeout(notice.timer);notice.timer=setTimeout(()=>$('#toast').textContent='',3500)}
function fail(e){
 const box=modal.open&&modal.querySelector('.error')
 if(box)box.textContent=e.message
 else notice(e.message)
}
function closePickers(except){
 for(const p of modal.querySelectorAll('.picker[open]'))if(p!==except)p.open=false
}
document.addEventListener('click',e=>closePickers(e.target.closest('.picker')),true)
modal.addEventListener('keydown',e=>{
 const open=modal.querySelector('.picker[open]')
 if(e.key==='Escape'&&open){
   e.preventDefault();open.open=false;open.querySelector('summary').focus();return
 }
 const p=e.target.closest('.picker')
 if(!p)return
 if(e.key==='Enter'&&e.target.matches('[data-find]')){
   e.preventDefault()
   const found=p.querySelectorAll('[data-choice]:not([hidden])')
   if(found.length===1)found[0].click()
   else found[0]?.focus()
   return
 }
 if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return
 e.preventDefault()
 const rows=[...p.querySelectorAll('[data-choice]:not([hidden])')]
 if(!rows.length)return
 const i=rows.indexOf(e.target)
 const active=rows.findIndex(o=>o.getAttribute('aria-pressed')==='true')
 closePickers(p);p.open=true
 rows[e.key==='Home'?0:e.key==='End'?rows.length-1:i<0?(e.target.matches('[data-find]')?(e.key==='ArrowDown'?0:rows.length-1):Math.max(active,0)):(i+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length].focus()
})
modal.addEventListener('cancel',e=>{if(inFlight)e.preventDefault()})
modal.addEventListener('close',()=>{if(!modal.open)clearPreview()})
modal.addEventListener('input',e=>{
 const finder=e.target.closest('[data-find]')
 if(!finder)return
 const box=finder.closest('.picker'),query=finder.value.trim().toLowerCase()
 for(const b of box.querySelectorAll('[data-choice]'))b.hidden=!b.textContent.toLowerCase().includes(query)
 box.querySelector('small').hidden=!!box.querySelector('[data-choice]:not([hidden])')
})
modal.addEventListener('toggle',e=>{
 if(!e.target.matches('.picker'))return
 const finder=e.target.querySelector('[data-find]')
 if(!finder)return
 if(e.target.open&&document.activeElement===e.target.querySelector('summary'))finder.focus()
 if(!e.target.open){finder.value='';finder.dispatchEvent(new Event('input',{bubbles:true}))}
},true)
function picker(name,label,options,value){
 const selected=options.find(([k])=>k===value)||options[0]
 return '<div class="label"><span>'+label+'</span><input type="hidden" name="'+name+'" value="'+h(selected[0])+'"><details class="picker"><summary aria-label="'+h(label+' — '+selected[1])+'"><span>'+h(selected[1])+'</span>'+icon('down')+'</summary>'+(options.length>7?'<input type="search" data-find placeholder="Поиск" aria-label="Поиск по списку"><small hidden>Ничего не найдено</small>':'')+'<div class="options">'+options.map(([k,v])=>'<button type="button" data-choice="'+h(k)+'" aria-pressed="'+(k===selected[0])+'"><span>'+h(v)+'</span>'+icon('check')+'</button>').join('')+'</div></details></div>'
}
async function runForm(f,button,task){
 if(inFlight||!f.isConnected)return
 inFlight=true
 revision++
 const controls=[...modal.querySelectorAll('input,button,textarea')].filter(c=>!c.disabled)
 const label=button.textContent
 f.querySelector('.error').textContent=''
 closePickers()
 f.setAttribute('aria-busy','true')
 f.inert=true
 controls.forEach(c=>c.disabled=true)
 button.textContent='Подождите…'
 try{await task()}
 catch(e){if(f.isConnected)fail(e)}
 finally{
   inFlight=false
   f.removeAttribute('aria-busy')
   f.inert=false
   if(button.textContent==='Подождите…')button.textContent=label
   controls.forEach(c=>c.disabled=false)
   if(f.isConnected&&modal.open){
     const join=f.querySelector('#similar:not([hidden]) button')
     const next=f._nextFocus
     delete f._nextFocus
     ;(next||join||f.querySelector('[type=submit]')).focus({preventScroll:!next})
     if(next)next.scrollIntoView({block:'center'})
   }
 }
}
function form(title,content,submit,handler,danger=false,cancel='Отмена'){
 modal.innerHTML='<div class="row"><h2 id="modalHeading">'+h(title)+'</h2>'+btn('close','', '', 'close','close')+'</div><form class="stack">'+content+'<p class="error" role="alert"></p><div class="actions">'+btn('close',cancel)+'<button type="submit" class="'+(danger?'danger':'primary-action')+'">'+h(submit)+'</button></div></form>'
 modal.querySelector('.close').setAttribute('aria-label','Закрыть')
 const f=modal.querySelector('form')
 f.onsubmit=async e=>{
   e.preventDefault()
   if(inFlight)return
   const submit=f.querySelector('[type=submit]')
   const values=Object.fromEntries(new FormData(f))
   await runForm(f,submit,()=>handler(values))
 }
 if(!modal.open)modal.showModal()
 ;(f.querySelector('textarea,input:not([type=hidden]),summary')||f.querySelector('[data-do=close]')).focus()
 return f
}
const field=(key,label,max,required=false,type='text')=>'<label><span>'+label+'</span><input autocomplete="'+(type==='password'?'new-password':'off')+'" name="'+key+'" type="'+type+'" maxlength="'+max+'" '+(required?'required':'')+'></label>'
const area=label=>'<label><span>'+label+'</span><textarea required maxlength="1200" name="text"></textarea></label>'
function rail(){
 const me=data.me
 const exit=btn('logout','Выйти','','exitbutton','logout')
 const rail=$('#rail')
 rail.classList.toggle('work-rail',me.work)
 if(me.work){
   rail.innerHTML='<strong>UniPulse</strong><nav id="navigation" aria-label="Основная навигация">'+UniNav.rail(me,null,admin?tab:'')+'</nav>'+exit
 }else{
   rail.innerHTML='<strong>UniPulse</strong>'+UniNav.personal(true)+exit
 }
}
const statuses={new:'На разборе',sent:'Передано',working:'В работе',done:'Решено'}
function ticket(t){
 const done=t.status==='done'
 const label=t.confirmed?'Подтверждено':statuses[t.status]
 const lastReply=t.messages.findLastIndex(m=>m.kind==='answer'||m.kind==='result'||(m.kind==='status'&&m.body==='Проблема решена'))
 const pending=done?[]:t.messages.slice(lastReply+1).filter(m=>m.kind==='question')
 const actions=done?(t.confirmed?btn('again','Проблема повторилась',t.id,'action-link'):btn('yes','Проблема решена',t.id,'primary-action','check')+btn('no','Не решена',t.id,'action-link')):btn('reply',pending.length?'Ответить':'Дополнить обращение',t.id,'action-link')
 const history=t.messages.map(m=>'<div class="stack"><small>'+({answer:'Вы',question:'Вопрос подразделения',status:'Статус',confirmation:'Подтверждение',result:'Ответ подразделения'}[m.kind])+'　'+time(m.stamp)+'</small><p>'+h(m.body)+'</p></div>').join('')
 const description=t.text.length>200?'<div class="description-wrap"><p>'+h(t.text.slice(0,200))+'…</p><details class="description"><summary>Полный текст</summary><p>'+h(t.text)+'</p></details></div>':'<p class="ticket-title">'+h(t.text)+'</p>'
 return '<article class="card ticket" id="'+h(t.id)+'"><div class="row"><div class="meta"><span>'+h(t.id)+'</span><time>'+time(t.time,true)+'</time></div><span class="case-status" data-status="'+h(t.status)+'">'+label+'</span></div>'+description+'<div class="meta">'+[t.building,t.room&&'Ауд. '+t.room,t.type!=='Без типа'&&t.type,t.department||'Определяем подразделение',t.interrupted&&'Мешает провести занятие'].filter(Boolean).map(x=>'<span>'+h(x)+'</span>').join('')+'</div>'+
 (t.photo?'<a class="ticket-photo" href="/api/photo?id='+encodeURIComponent(t.id)+'" target="_blank" rel="noopener"><img src="/api/photo?id='+encodeURIComponent(t.id)+'" alt="Фото к обращению" loading="lazy"></a>':'')+
 (pending.length?'<div class="reply"><strong>Нужно уточнение</strong>'+pending.map(m=>'<p>'+h(m.body)+'</p>').join('')+'</div>':'')+
 (history?'<details class="history"><summary>История обращения</summary><div class="stack reply">'+history+'</div></details>':'')+
 (done?'<div class="reply"><strong>Ответ подразделения</strong><p>'+h(t.result)+'</p></div>':'')+
 (actions?'<div class="actions">'+actions+'</div>':'')+'</article>'
}
async function connections(){
 inFlight=true
 try{Object.assign(data,await api('connections'))}finally{inFlight=false}
 const {email,telegram,connected}=data
 function channel(key,title,symbol,detail,active,available,pending){
   const action=active?btn('disconnect','Отключить',key,'danger'):available?btn(key,pending?'Ввести код':'Подключить',key,'primary-action'):''
   const state=!available?'Пока недоступно':active?'Подключено':pending?'Ждём подтверждения':''
   return '<div class="channel"><div class="channel-info">'+icon(symbol)+'<div><strong>'+title+'</strong>'+
     (detail?'<small>'+h(detail)+'</small>':'')+(state?'<small class="'+(active&&available?'good':'')+'">'+state+'</small>':'')+'</div></div>'+action+'</div>'
 }
 modal.innerHTML='<div class="row"><h2 id="modalHeading">Уведомления</h2>'+btn('close','', '', 'close','close')+'</div>'+
   '<div class="stack channels"><p>Узнавайте об изменениях статуса и вопросах по обращениям. Можно подключить оба канала.</p>'+
   channel('telegram','Telegram','send','@'+telegram.username,connected,telegram.enabled,false)+
   channel('email','Почта','mail',email.address||email.pending,!!email.address,email.enabled,!!email.pending)+
   '<div class="channel"><div class="channel-info">'+icon('bell')+'<div><strong>Сбои в кампусе</strong><small>'+(data.subscriptions.length?'Выбрано тем — '+data.subscriptions.length:'Темы не выбраны')+'</small></div></div>'+btn('subscriptions','Выбрать темы')+'</div><p class="error" role="alert"></p></div>'
 modal.querySelector('.close').setAttribute('aria-label','Закрыть')
 if(!modal.open)modal.showModal()
 modal.querySelector('.close').focus()
}
function channelForm(...args){
 const f=form(...args)
 const back=f.querySelector('.actions [data-do=close]')
 back.dataset.do='connections'
 back.textContent='Назад'
 return f
}
async function linkTelegram(){
 inFlight=true
 let url
 try{url=(await api('telegram',{action:'link'})).url}finally{inFlight=false}
 if(!modal.open)return
 const f=channelForm('Подключить Telegram','<p>Откройте @'+h(data.telegram.username)+' и нажмите «Запустить». Личная ссылка действует 10 минут. Не пересылайте её.</p><a target="_blank" rel="noopener noreferrer" class="primary-action" href="'+h(url)+'">'+icon('send')+'Открыть Telegram</a>','Проверить',async()=>{
   if(!(await api('connections')).connected)throw Error('Бот ещё не подтвердил подключение.')
   await refresh('Telegram подключён')
 })
 f.querySelector('[type=submit]').className=''
 f.querySelector('a').focus()
 const until=Date.now()+600000
 const visible=()=>modal.open&&f.isConnected
 async function poll(){
   if(!visible())return
   if(Date.now()>until){f.querySelector('.error').textContent='Ссылка истекла. Вернитесь назад и получите новую.';return}
   if(!inFlight&&!document.hidden){
     try{
       const state=await api('connections')
       if(state.connected&&visible()&&!inFlight)return refresh('Telegram подключён')
     }catch{/* Ручная проверка остаётся доступной. */}
   }
   if(visible())setTimeout(poll,2500)
 }
 setTimeout(poll,2500)
}
function requestEmail(){
 channelForm('Подключить почту','<label><span>Электронная почта</span><input type="email" name="address" maxlength="254" autocomplete="email" placeholder="name@example.com" required></label>','Получить код',async({address})=>{
   const result=await api('email',{action:'request',address})
   if(modal.open)confirmEmail(result.address)
 })
}
function confirmEmail(address){
 const f=channelForm('Подтвердите почту','<p>Отправили код на <strong>'+h(address)+'</strong>. Он действует 10 минут.</p>'+
   '<label><span>Код из письма</span><input type="text" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>'+
   '<div class="code-actions">'+btn('resend','Отправить ещё раз')+btn('change-email','Изменить почту')+'</div>','Подтвердить',async({code})=>{
     await api('email',{action:'confirm',code})
     await refresh('Почта подключена')
   })
 const resend=f.querySelector('[data-do=resend]')
 resend.onclick=()=>runForm(f,resend,async()=>{
   await api('email',{action:'request',address})
   f.elements.code.value=''
   f._nextFocus=f.elements.code
   f.querySelector('p').textContent='Отправили новый код на '+address+'. Он действует 10 минут.'
 })
}
function personal(){
 const create=btn('new','Создать обращение','','primary-action','add')
 const notices=data.notices.map(n=>'<article class="card ticket"><strong>'+h(n.type)+' — '+(n.ended?'работа восстановлена':'подтверждён сбой')+'</strong><p>'+h((n.ended?'Ранее сообщалось — ':'')+n.body)+'</p><small>'+time(n.ended||n.stamp)+'</small></article>').join('')
 return '<header><h1>Мои обращения</h1><div class="actions">'+btn('connections','Уведомления','','','bell')+(data.tickets.length?create:'')+'</div></header>'+
 (notices?'<section class="stack feed" aria-label="Уведомления">'+notices+'</section>':'')+
 (data.tickets.length?'<div class="stack">'+data.tickets.map(ticket).join('')+'</div>':'<div class="empty">'+icon('note')+'<h2>Пока нет обращений</h2><p>Опишите проблему, и университет направит её в нужное подразделение.</p>'+create+'</div>')
}
let previewUrl=''
function clearPreview(){
 if(previewUrl)URL.revokeObjectURL(previewUrl)
 previewUrl=''
}
function create(){
 let requestId=newKey(),asked=false,question=''
 clearPreview()
 const f=form('Новое обращение','<div class="label"><label for="ticketText">Что произошло?</label><div class="voice-description"><textarea id="ticketText" required name="text" maxlength="3000" placeholder="Например, проектор не выводит изображение"></textarea></div></div><div class="pair">'+field('building','Корпус',120)+field('room','Аудитория',40)+'</div>'+(data.me.role==='teacher'?'<label class="tick"><input name="interrupted" type="checkbox">Проблема мешает провести занятие</label>':'')+'<div class="photo-area"><img hidden alt="Выбранное фото" id="preview"><div class="actions"><label class="photo-control"><input type="file" id="photo" accept="image/jpeg,image/png,image/webp"><span>Добавить фото</span></label><button type="button" class="danger" id="removePhoto" hidden>Удалить</button></div><small>JPEG, PNG или WebP до 5 МБ</small></div><div id="draftQuestion" class="stack" hidden></div><div id="similar" hidden class="card stack"></div>','Отправить',async b=>{
   const follow=f.querySelector('#draftDetail')?.value.trim()
   if(follow){
     b.text=b.text.trim()+'\n'+question+' '+follow
     if(b.text.length>3000)throw Error('Сократите текст или уточнение. Вместе они могут занимать до 3000 символов.')
   }
   b.requestId=requestId
   b.interrupted=b.interrupted==='on'
   const photo=$('#photo').files[0]
   if(photo&&photo.size>5242880)throw Error('Выберите фото до 5 МБ.')
   if(photo)b.photo=await new Promise((ok,fail)=>{
     const r=new FileReader()
     r.onload=()=>ok(r.result.split(',')[1]);r.onerror=()=>fail(Error('Не удалось прочитать файл.'));r.readAsDataURL(photo)
   })
   const box=$('#similar')
   if(!box.hidden)return send(b,f)
   const button=f.querySelector('[type=submit]')
   button.textContent='Проверяем обращение…'
   let result
   try{result=await api('suggest',{...b,photo:undefined,clarify:!asked})}
   finally{button.textContent='Отправить'}
   const {match,clarification}=result
   if(!modal.open||box!==$('#similar'))return
   if(clarification&&!asked){
     asked=true
     const panel=f.querySelector('#draftQuestion')
     question=clarification.question
     const place=clarification.key==='location'
     panel.hidden=false
     panel.innerHTML='<strong>'+h(question)+'</strong>'+(place?'':'<textarea id="draftDetail" rows="2" maxlength="800" aria-label="'+h(question)+'" placeholder="Добавьте подробности"></textarea>')+'<small>Можно отправить без уточнения.</small>'
     if(place)f.querySelector('.pair').before(panel)
     f._nextFocus=place?(!b.building.trim()?f.elements.building:f.elements.room):f.querySelector('#draftDetail')
     return
   }
   if(!match)return send(b,f)
   f.querySelector('#draftQuestion').hidden=true
   box.hidden=false
   const place=[match.building,match.room&&'ауд. '+match.room,match.time!=null&&time(match.time,true)].filter(Boolean).join(', ')
   box.innerHTML='<strong>Похожая проблема уже есть</strong><p>'+h(match.title)+'</p><small>'+h(place)+'</small>'+btn('join',match.own?'Открыть моё обращение':'У меня тоже','','primary-action')
   const submit=f.querySelector('[type=submit]')
   submit.textContent='Отправить отдельно'
   submit.classList.remove('primary-action')
   box.querySelector('button').onclick=e=>runForm(f,e.currentTarget,async()=>{
     try{
       if(match.own){focusTicket=match.own;await refresh()}
       else await send({...b,join:match.key},f)
     }catch(err){
       if(err.status===409)resetSuggestion()
       throw err
     }
   })
   box.scrollIntoView({block:'nearest'})
 })
 UniVoice.mount(f.elements.text,data.speech)
 function resetSuggestion(){
   f.querySelector('#similar').hidden=true
   if(asked)f.querySelector('#draftQuestion').hidden=false
   const submit=f.querySelector('[type=submit]')
   submit.textContent='Отправить'
   submit.classList.add('primary-action')
 }
 f.oninput=()=>{requestId=newKey();f.querySelector('.error').textContent='';resetSuggestion()}
 const photo=$('#photo'),preview=$('#preview'),remove=$('#removePhoto')
 function displayPhoto(){
   clearPreview()
   const file=photo.files[0]
   const bad=file&&(file.size>5242880||!['image/jpeg','image/webp','image/png'].includes(file.type))
   f.querySelector('.error').textContent=bad?'Выберите JPEG, PNG или WebP до 5 МБ.':''
   if(bad)photo.value=''
   const selected=!!photo.files.length
   preview.hidden=remove.hidden=!selected
   if(selected)preview.src=previewUrl=URL.createObjectURL(file)
   else preview.removeAttribute('src')
   f.querySelector('.photo-control span').textContent=selected?'Заменить фото':'Добавить фото'
 }
 photo.onchange=displayPhoto
 remove.onclick=()=>{photo.value='';photo.dispatchEvent(new Event('input',{bubbles:true}));displayPhoto();photo.focus()}
}
async function send(b,f){
 const submit=f.querySelector('[type=submit]')
 submit.textContent='Отправляем…'
 try{
   const {id}=await api('submit',b)
   if(!f.isConnected)return
   focusTicket=id
   // Sending is complete. Refreshing the list must not block or close the next form.
   void refresh('Обращение принято. Номер '+id)
 }finally{
   submit.textContent=f.querySelector('#similar').hidden?'Отправить':'Отправить отдельно'
 }
}
const unit=id=>data.departments.find(d=>d.id===id)?.name
function accountEntry(a){
 const self=a.login===data.me.login
 const sameRole=a.role==='admin'&&/^(admin|администратор)$/i.test(a.login)
 const role=sameRole?'':'<span>'+h(data.roles[a.role])+'</span>'
 const dept=a.role==='staff'?'<span>'+h(unit(a.unit)||'Только личные обращения')+'</span>':''
 const meta=role||dept?'<div class="meta">'+role+dept+'</div>':''
 const tools=self?'<span class="badge">Вы</span>':'<div class="actions">'+btn('edit','Права',a.login)+btn('password','Пароль',a.login)+btn(a.active?'block':'enable',a.active?'Закрыть доступ':'Вернуть доступ',a.login,a.active?'danger':'')+'</div>'
 return '<div class="entry" data-role="'+h(data.roles[a.role])+'"><div><strong>'+h(a.login)+'</strong>'+meta+'</div>'+(a.active?'':'<span class="badge wait">Доступ закрыт</span>')+tools+'</div>'
}
function management(){
 if(tab==='events')return '<header><h1>Журнал действий</h1></header>'+data.events.map(e=>'<div class="entry"><div><strong>'+h(e.action)+'</strong><div class="meta"><span>'+h(e.actor)+'</span><span>'+h(e.target)+'</span></div></div><time>'+time(e.stamp)+'</time></div>').join('')+(data.events.length?'':'<p>Записей пока нет</p>')
 return '<header><h1>Аккаунты</h1>'+btn('add','Создать аккаунт','','primary-action','add')+'</header>'+
 '<input type="search" id="search" aria-label="Поиск" placeholder="Логин, роль или подразделение"><div class="list">'+
 data.accounts.map(accountEntry).join('')+'</div><p id="missing" hidden>Ничего не найдено</p>'
}
function manage(action,id){
 const a=data.accounts.find(x=>x.login===id)
 const units=data.departments.map(d=>[d.id,d.name])
 const save=async o=>{await api('admin',{action:action==='add'?'create':action,login:id,...o});await refresh('Изменения сохранены')}

 const consequences=a?'<p class="effects">Активные сеансы завершатся.'+(a.assigned?' На разбор вернутся задачи исполнителя ('+a.assigned+').':'')+(a.connected||a.emailLinked?' Внешние уведомления будут отключены.':'')+'</p>':''
 if(action==='block'||action==='enable')return form((action==='block'?'Закрыть доступ для ':'Вернуть доступ для ')+id+'?',action==='block'?consequences:'',action==='block'?'Закрыть доступ':'Вернуть доступ',save,action==='block')
 if(action==='password')return form('Новый пароль для '+id,field('password','Пароль',4096,true,'password')+'<p>Активные сеансы завершатся.'+(a.connected||a.emailLinked?' Внешние уведомления будут отключены.':'')+'</p>','Сменить пароль',save)
 const f=form(a?'Права для '+id:'Новый аккаунт',(a?'':field('login','Логин',64,true)+field('password','Пароль',4096,true,'password'))+picker('role','Роль',Object.entries(data.roles),a?.role||'student')+'<div id="unit" '+(a?.role==='staff'?'':'hidden')+'>'+picker('unit','Рабочее пространство',[['','Только личные обращения'],...units],a?.unit||'')+'</div>'+(a?'<div id="effects" hidden>'+consequences+'</div>':''),a?'Сохранить':'Создать',save)
 if(a)f.addEventListener('change',()=>{
   $('#effects').hidden=f.elements.role.value===a.role&&(a.role!=='staff'||f.elements.unit.value===a.unit)
 })
}
function paint(){
 const scroll=main.scrollTop, filter=$('#search')?.value
 const open=[...main.querySelectorAll('.ticket details[open]')].map(e=>[e.closest('.ticket').id,e.className])
 const active=document.activeElement,article=active.closest('.ticket')
 const target=main.querySelector('.ticket details[open]')?.closest('.ticket')
 const offset=target?.getBoundingClientRect().top
 const focus=article?[article.id,active.closest('details')?.className,active.dataset.do]:null
 rail()
 const mobileActions=data.me.work?'<div class="portal-actions">'+(admin?UniNav.menu(tab,true):'<a href="/">'+icon('back')+'К обзору</a>')+btn('logout','Выйти','','exitbutton','logout')+'</div>':''
 main.innerHTML='<div class="wrap">'+mobileActions+(admin?management():personal())+'</div>'
 document.title=$('h1').textContent+' — UniPulse'
 if($('#search'))$('#search').oninput=e=>{
   const rows=[...document.querySelectorAll('.entry')]
   for(const row of rows)row.hidden=!(row.textContent+' '+(row.dataset.role||'')).toLowerCase().includes(e.target.value.trim().toLowerCase())
   $('#missing').hidden=rows.some(x=>!x.hidden)
 }
 for(const [id,key] of open){
   const el=document.getElementById(id)?.querySelector('details.'+key)
   if(el)el.open=true
 }
 if(filter&&$('#search')){$('#search').value=filter;$('#search').dispatchEvent(new Event('input'))}
 if(focus){
   const [id,key,act]=focus
   document.getElementById(id)?.querySelector(key?'details.'+key+' summary':'[data-do="'+act+'"]')?.focus({preventScroll:true})
 }
 main.scrollTop=scroll
 if(target){
   const next=document.getElementById(target.id)
   if(next)main.scrollTop+=next.getBoundingClientRect().top-offset
 }
 if(focusTicket){document.getElementById(focusTicket)?.scrollIntoView({block:'nearest'});focusTicket=''}
}
async function refresh(text){
 const current=++revision
 modal.close()
 clearPreview()
 if(text)notice(text)
 try{
   const next=await api(admin?'admin':'my')
   if(current!==revision)return
   data=next;paint()
 }catch(e){
   if(!data)throw e
   if(current!==revision)return
   notice((text?text+'. ':'')+'Не удалось обновить список. Повторите обновление.')
 }
}
document.addEventListener('click',async e=>{
 const b=e.target.closest('button')
 if(!b||inFlight)return
 if(b.hasAttribute('data-choice')){
   const p=b.closest('details'),input=p.previousElementSibling
   input.value=b.dataset.choice
   const choice=b.querySelector('span').textContent
   p.querySelector('summary span').textContent=choice
   p.querySelector('summary').setAttribute('aria-label',p.parentElement.firstElementChild.textContent+' — '+choice)
   for(const opt of p.querySelectorAll('button'))opt.setAttribute('aria-pressed',String(opt===b))
   p.open=false;p.querySelector('summary').focus()
   input.dispatchEvent(new Event('change',{bubbles:true}))
   if(input.name==='role')$('#unit').hidden=input.value!=='staff'
   return
 }
 const {do:act,id}=b.dataset
 if(!act||act==='join')return
 try{
   if(!admin&&act==='connections')return await connections()
   if(act==='subscriptions'){
     form('Уведомления о сбоях','<p>Выберите темы, по которым хотите узнавать о сбоях и восстановлении работы.</p><div>'+data.publicTypes.map((name,i)=>'<label class="tick"><input type="checkbox" name="sub'+i+'" '+(data.subscriptions.includes(name)?'checked':'')+'>'+h(name)+'</label>').join('')+'</div>','Сохранить',async values=>{
       await api('subscriptions',{types:data.publicTypes.filter((name,i)=>values['sub'+i])})
       await refresh('Подписки сохранены')
     })
     return
   }
   if(act==='logout'){
     const f=form('Выйти из UniPulse?','','Выйти',async()=>{await api('logout',{});location.replace('/')},true,'Остаться')
     f.querySelector('.actions').classList.add('logout-actions')
     return
   }
   if(act==='close'){modal.close();return}

   if(admin){manage(act,id);return}
   if(act==='new'){create();return}
   if(act==='telegram')return await linkTelegram()
   if(act==='email')return data.email.pending?confirmEmail(data.email.pending):requestEmail()
   if(act==='resend')return
   if(act==='change-email'){
     inFlight=true
     try{await api('email',{action:'cancel'})}finally{inFlight=false}
     if(modal.open)requestEmail()
     return
   }
   if(act==='disconnect'){
     const name=id==='telegram'?'Telegram':'почту'
     channelForm('Отключить '+name+'?','<p>'+(id==='telegram'?'Бот перестанет принимать обращения и отправлять уведомления.':'Уведомления больше не будут приходить на '+h(data.email.address)+'.')+'</p>','Отключить',async()=>{
       await api(id,{action:'unlink'})
       await refresh(id==='telegram'?'Telegram отключён':'Почта отключена')
     },true)
     return
   }
   const t=data.tickets.find(x=>x.id===id)
   const answer=async o=>{await api('reply',{id,expected:t.version,action:act,...o});focusTicket=id;await refresh('Ответ принят')}
   if(act==='yes'){inFlight=true;try{await answer({})}finally{inFlight=false}return}
   const check=act==='no'||act==='again'
   form(check?'Повторная проверка':b.textContent,area(check?'Что по-прежнему не работает?':'Ваше сообщение'),'Отправить',answer)
 }catch(err){fail(err)}
})
document.addEventListener('click',event=>{
 const panel=event.target.closest('.inline-menu')
 if(panel&&event.target.closest('a'))panel.open=false
})
window.addEventListener('hashchange',()=>{
 if(!admin||!data)return
 tab=currentTab()
 if($('#search'))$('#search').value=''
 modal.close()
 paint()
 main.scrollTop=0
 const active=document.querySelector('#navigation [aria-current="page"]')
 if(active?.getClientRects().length)active.focus({preventScroll:true})
 else main.querySelector('.inline-menu summary')?.focus({preventScroll:true})
})
refresh().catch(e=>{main.textContent=e.message})
async function syncTickets(){
 if(document.hidden||!data||inFlight||modal.open||document.getSelection()?.isCollapsed===false)return
 const current=revision
 try{
  const fresh=await api(admin?'admin':'my')
  if(fresh.me.login!==data.me.login||fresh.me.role!==data.me.role||fresh.me.unit!==data.me.unit){location.replace('/');return}
  if(current===revision&&!modal.open&&!inFlight&&!document.activeElement.matches('input,textarea')&&JSON.stringify(fresh)!==JSON.stringify(data)){data=fresh;paint()}
 }catch(e){fail(e)}
 }
setInterval(syncTickets,20000)
window.addEventListener('focus',syncTickets)
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
})()
