window.createDecisionTools=({service,h,api,el,openModal,notify,update,go,reportGroups,period})=>{
 const when=t=>t==null?'Без даты':new Date(t).toLocaleString('ru-RU',{timeZone:'UTC',dateStyle:'short',timeStyle:'short'})
 const place=g=>[g.building,g.room&&'ауд. '+g.room].filter(Boolean).join(', ')
 const action=(key,label,id='')=>'<button type="button" class="quiet" data-decision="'+key+'" data-case="'+h(id)+'">'+h(label)+'</button>'
 const current=()=>service.groups
 const status=g=>service.reviews[g.id]?.status||'new'
 const active=g=>service.alerts.find(a=>a.id===g.id)
 const common=g=>service.publicTypes.includes(g.type)
 const display=g=>[g.title,place(g),when(g.start)].filter(Boolean).join(' — ')
 const item=g=>'<button class="case-link" type="button" data-decision="open" data-case="'+h(g.id)+'"><span>'+h(display(g))+'</span><span>›</span></button>'
 const collection=(label,content)=>'<details class="case-notes"><summary>'+h(label)+'</summary><div class="case-content">'+content+'</div></details>'
 const line=text=>'<p>'+h(text)+'</p>'
 const normalize=s=>s.toLowerCase().trim().replace(/\s+/g,' ')
 const repeatKey=g=>g.room&&g.building&&g.signal!=='other'?JSON.stringify([g.signal,normalize(g.building),normalize(g.room)]):''
 function repeatSets(list){
   const series=new Map()
   for(const g of list){
     const key=repeatKey(g)
     const first=g.sources.find(s=>s.time!==null)
     if(!key||!first)continue
     if(!series.has(key))series.set(key,[])
     series.get(key).push({...g,start:first.time})
   }
   return [...series.values()].filter(matches=>new Set(matches.map(g=>Math.floor(g.start/86400000))).size>=2).sort((a,b)=>b.length-a.length)
 }
 // Rolling window within a single incident. Never count multiple imports of one ID.
 function spike(g){
   if(!common(g)||g.sources.length<5)return 0
   const times=g.sources.filter(s=>s.time!==null).map(s=>s.time).sort((a,b)=>a-b)
   let left=0,peak=0
   for(let i=0;i<times.length;i++){
     while(times[i]-times[left]>1800000)left++
     peak=Math.max(peak,i-left+1)
   }
   return peak>=5?peak:0
 }
 const warning=g=>active(g)?'Сбой подтверждён':'Всплеск обращений'
 function alerts(){
   const list=current().filter(g=>status(g)!=='done'&&(active(g)||spike(g)))
   return list.length?'<div class="case-alert">'+collection('Сбои и всплески ('+list.length+')',list.map(g=>line(warning(g)+(spike(g)?' — за 30 минут поступило '+spike(g):''))+item(g)).join(''))+'</div>':''
 }
 function card(g,r){
   const saved=service.solutions.find(s=>s.id===g.id)
   const past=service.solutions.filter(s=>s.id!==g.id&&s.signal===g.signal&&s.unit===g.ownerId)
   const similar=repeatSets(current()).find(list=>repeatKey(list[0])===repeatKey(g))||[]
   const can=service.me.admin||r.assignee===service.me.login
   const manage=service.me.admin||r.actor===service.me.login
   const tools=[],hints=[]
   const alert=active(g),peak=spike(g)
   if(alert)hints.push('<strong>Опубликовано оповещение</strong>'+line(alert.body))
   else if(peak&&r.status!=='done')hints.push('<strong>Возможен массовый сбой</strong>'+line('За 30 минут поступило '+peak+' обращений. Проверьте масштаб перед публикацией.'))
   if(similar.length>1)hints.push(collection('Похожие случаи в другие дни',similar.filter(other=>other.id!==g.id&&Math.floor(g.start/86400000)!==Math.floor(other.start/86400000)).map(item).join('')))
   if(past.length)hints.push(collection('Как решали раньше ('+past.length+')',past.map(s=>line(s.body)+item(current().find(x=>x.id===s.id))).join('')))
   if(r.status==='done'){
     if(saved)hints.push(collection('Сохранено в базе решений',line(saved.body)))
     if(manage&&g.signal!=='other')tools.push(action(saved?'forget':'remember',saved?'Убрать из базы':'Сохранить решение',g.id))
   }else{

     if(can&&(alert||common(g)))tools.push(action(alert?'restore':'publish',alert?'Сообщить о восстановлении':'Сообщить о сбое',g.id))
   }
   return (hints.length?'<div class="case-hints">'+hints.join('')+'</div>':'')+(tools.length?'<div class="case-actions">'+tools.join('')+'</div>':'')
 }
 function report(){
   const list=reportGroups(),series=repeatSets(list)
   const n=list.reduce((s,g)=>s+g.sources.length,0)
   const count=key=>list.filter(g=>status(g)===key).length
   const peaks=list.filter(spike)
   const weeks=new Map()
   for(const g of list)for(const s of g.sources){
     if(s.time===null)continue
     const d=new Date(s.time)
     d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7)
     const monday=d.toISOString().slice(0,10)
     const week=weeks.get(monday)||{count:0,cases:new Set()}
     week.count++
     week.cases.add(g.id)
     weeks.set(monday,week)
   }
   const trend=[...weeks].sort(([a],[b])=>a.localeCompare(b)).map(([date,w])=>'Неделя с '+new Date(date).toLocaleDateString('ru-RU',{timeZone:'UTC'})+' — обращений '+w.count+', проблем '+w.cases.size)
   const totals=new Map()
   for(const g of list)totals.set(g.type,(totals.get(g.type)||0)+g.sources.length)
   const ordered=[...totals].sort((a,b)=>b[1]-a[1])
   const lines=['UniPulse. Сводка за период '+period(),service.me.department||'Все подразделения',
     'Обращений — '+n+'. Проблем — '+list.length+'.',
     'Текущие статусы. На разборе — '+count('new')+', передано — '+count('sent')+', в работе — '+count('working')+', решено — '+count('done')+'.',
     'Чаще всего обращались по темам','',...ordered.slice(0,5).map(([k,v])=>k+' — '+v),
     'Всплески от пяти обращений за 30 минут — '+peaks.length+'.','Повторы в разные дни — '+series.length+'.']
   const refs=g=>g.sources.map(s=>s.id).join(', ')
   const repeats=series.map(matches=>matches[0].type+' — '+place(matches[0])+' — '+matches.length+' случаев, обращений — '+matches.reduce((n,g)=>n+g.sources.length,0))
   const text=[...lines,...trend,...repeats,...peaks.map(g=>'Пик '+spike(g)+' за 30 минут — '+display(g)),
     'Меры и открытые вопросы по проблемам за период',...list.map(g=>display({...g,start:g.sources[0].time})+' — '+(status(g)==='done'?service.reviews[g.id].result:'Следующий шаг — '+g.recommendation)+' ('+refs(g)+')')].join('\n')
   const saved=service.solutions.map(s=>({g:current().find(g=>g.id===s.id),note:s})).filter(x=>x.g)
   const library=collection('База решений за всё время ('+saved.length+')',saved.length?saved.map(x=>line(x.note.body)+item(x.g)).join(''):line('Проверенное решение можно сохранить из закрытой проблемы.'))
   const markup=(n?collection('Сводка для руководства',lines.filter(Boolean).slice(2).map(line).join('')+(trend.length>1?collection('Динамика по неделям',trend.map(line).join('')):'')+action('download','Скачать отчёт (.txt)')):'')+
     (series.length?collection('Повторяющиеся проблемы ('+series.length+')',series.map((matches,i)=>line(repeats[i])+matches.map(item).join('')).join('')):'')+
     (peaks.length?collection('Всплески за период ('+peaks.length+')',peaks.map(item).join('')):'')
   return {markup:'<div class="case-report">'+markup+library+'</div>',text}
 }
 function editor(g,split){
   const origin=split?g.sources:current().filter(other=>other.id!==g.id&&status(other)==='new'&&!active(other))
   const list=split?origin:origin.sort((a,b)=>Number(b.type===g.type)-Number(a.type===g.type)||Number(b.room===g.room)-Number(a.room===g.room))
   const data=list.map(x=>({id:x.id,title:split?x.text:x.title,subtitle:split?[x.id,when(x.time),place(x)].filter(Boolean).join(' — '):[place(x),when(x.start),x.department,'Обращений — '+x.sources.length].filter(Boolean).join(' — '),index:split?'':x.sources.map(s=>s.id+' '+s.text).join(' ')}))
   const content='<div class="sectiontabs">'+action('merge-tab','Объединить',g.id)+(g.sources.length>1?action('split-tab','Разделить',g.id):'')+'</div>'+
     line(split?'Выберите сообщения для новой проблемы. Она поступит на разбор отдельно.':'Выберите проблему на разборе. Её обращения, фото и переписка перейдут в эту группу. Статус и исполнитель текущей проблемы сохранятся.')+
     '<input type="search" class="office-search" aria-label="Поиск по обращениям" placeholder="Поиск по описанию, месту или номеру"><div class="office-options case-options"></div><small role="status"></small>'
   const f=dialog(g,split?'split':'merge','Состав группы',content,split?'Выделить в новую проблему':'Объединить')
   const set=new Set(),box=f.querySelector('.case-options'),search=f.querySelector('input')
   f.querySelector('[data-decision="'+(split?'split':'merge')+'-tab"]').setAttribute('aria-pressed','true')
   function sync(){
     const ok=set.size>0&&(!split||set.size<g.sources.length)
     f.querySelector('[type=submit]').disabled=!ok
     f.querySelector('small[role=status]').textContent=split?'Выбрано '+set.size+' из '+g.sources.length:set.size?'Всего обращений после объединения — '+(g.sources.length+list.find(x=>set.has(x.id)).sources.length):''
     if(!split&&set.size){
       const source=list.find(x=>set.has(x.id))
       if(source.ownerId!==g.ownerId)f.querySelector('small[role=status]').textContent+='. Изменится доступ. Новое подразделение — '+(g.department||'не назначено')+'.'
     }
     f.payload=split?{ids:[...set]}:{other:[...set][0]}
   }
   function render(){
     const q=normalize(search.value)
     const rows=data.filter(x=>normalize(x.title+' '+x.subtitle+' '+x.index).includes(q))
     box.innerHTML=rows.map(x=>'<button type="button" data-choose="'+h(x.id)+'" aria-pressed="'+set.has(x.id)+'"><span>'+h(x.title)+'<small>'+h(x.subtitle)+'</small></span><svg viewBox="0 0 24 24"><path d="m4 12 5 5 11-11"/></svg></button>').join('')||line('Нет подходящих обращений')
     sync()
   }
   box.onclick=e=>{
     const row=e.target.closest('[data-choose]')
     if(!row)return
     const key=row.dataset.choose
     if(!split)set.clear()
     if(set.has(key))set.delete(key);else set.add(key)
     for(const opt of box.querySelectorAll('button'))opt.setAttribute('aria-pressed',String(set.has(opt.dataset.choose)))
     sync()
   }
   search.oninput=render;render();search.focus()
 }
 function dialog(g,key,title,content,label){
   const revision=service.revision
   openModal(title,g.title,'<form id="workForm" class="state-panel case-form">'+content+'<p class="file-error" hidden role="alert"></p><div class="actions"><button type="button" class="quiet" data-act="close">Отмена</button><button type="submit" class="primary-action">'+label+'</button></div></form>')
   const f=el('workForm'),modal=el('modal')
   f.onsubmit=async e=>{
     e.preventDefault()
     if(f.inert||f.querySelector('[type=submit]').disabled)return
     const guard=e=>e.preventDefault()
     modal.addEventListener('cancel',guard)
     modal.inert=true
     f.inert=true
     try{
       const changed=await api('cases',{id:g.id,action:key,revision,...f.payload,text:f.querySelector('textarea')?.value})
       modal.close()
       try{
         update(await api('state'))
         if(changed.created)go(changed.created)
         notify('Изменения сохранены')
       }catch{notify('Изменения сохранены. Обновите страницу.')}
     }catch(err){
       const box=f.querySelector('.file-error')
       box.hidden=false;box.textContent=err.message
     }finally{modal.removeEventListener('cancel',guard);f.inert=false;modal.inert=false}
   }
   f.querySelector('textarea')?.focus()
   return f
 }
 function click(b){
   const key=b.dataset.decision
   if(key==='download'){
     const a=document.createElement('a')
     a.href=URL.createObjectURL(new Blob(['\ufeff',report().text],{type:'text/plain;charset=utf-8'}))
     a.download='UniPulse — '+period()+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);return
   }
   const g=current().find(g=>g.id===b.dataset.case)
   if(!g)return
   if(key==='open')return go(g.id)
   if(['edit','merge-tab','split-tab'].includes(key))return editor(g,key==='split-tab')
   const meta={
    publish:['Подтвердить сбой','Что затронуто и где? Уведомление увидят заявители и подписчики темы «'+g.type+'» в кабинете и подключённом Telegram. Не указывайте личные данные.','Опубликовать'],
    restore:['Сообщить о восстановлении?','Подтвердите, что работа восстановлена. Заявители и подписчики получат уведомление.','Подтвердить'],
    remember:['Сохранить решение','Что проверили и что помогло? Укажите только проверенные действия без личных данных. Решение будет доступно сотрудникам подразделения.','Сохранить'],
    forget:['Убрать из базы решений?','Итог работы останется в истории обращения.','Убрать']
   }[key]
   if(!meta)return
   dialog(g,key,meta[0],line(meta[1])+(['remember','publish'].includes(key)?'<textarea minlength="5" required maxlength="500" aria-label="Текст"></textarea>':''),meta[2])
 }
 function editButton(g){
   return service.me.admin&&status(g)!=='done'&&!active(g)?action('edit','Состав группы',g.id):''
 }
 return {alerts,card,report,click,editButton}
}
