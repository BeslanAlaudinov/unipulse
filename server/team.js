window.createWorkspaceTools=({service,h,icon,api,openModal,notify,update,el,btn})=>{
 const me=service.me

 const policy=g=>service.permissionsById[g.id]
 const trigger=(name,action,ticket='',primary=false)=>'<button class="'+(primary?'primary-action':'quiet')+'" type="button" data-work="'+action+'" data-ticket="'+h(ticket)+'">'+name+'</button>'
 function tools(g,r){
   const parts=[],can=policy(g)
   if(r.reopened)parts.push('<p class="return-label">Заявитель сообщил, что проблема осталась</p>')
   if(r.reason)parts.push('<p>Причина передачи — '+h(r.reason)+'</p>')
   const tickets=service.linked[g.id]||[]
   if(tickets.some(t=>t.interrupted))parts.push('<p class="return-label">Проблема мешает провести занятие</p>')
   const allowed=status=>can.statuses.includes(status)
   const extra=[]
   let primary='',finish=''
   if(allowed('working'))primary=trigger('Взять в работу','take','',true)
   if(allowed('done')&&!service.alerts.some(a=>a.id===g.id)){
     const done=trigger('Завершить работу','done')
     if(primary)finish=done
     else primary=done
   }
   const transfer=allowed('sent')?trigger(r.status==='sent'?'Передать дальше':'Передать','sent'):''
   if(can.assign&&service.team.some(a=>a.unit===g.ownerId&&a.login!==r.assignee&&a.login!==me.login))extra.push(trigger('Назначить исполнителя','assign'))
   if(can.classify)extra.push(trigger('Изменить тип проблемы','classify'))
   if(allowed('new')){
     const reopen=trigger('Вернуть на разбор','new','',r.status==='done')
     if(r.status==='done')primary=reopen
     else extra.push(reopen)
   }
   if(tickets.length){
     const latest=tickets.flatMap(t=>t.messages.map(m=>({...m,id:t.id}))).filter(m=>m.kind==='answer').sort((a,b)=>b.stamp.localeCompare(a.stamp))[0]
     if(latest)parts.push('<p><strong>Уточнение '+h(latest.id)+'</strong><br>'+h(latest.body)+'</p>')
     const list=tickets.map(t=>'<div class="ticket-thread"><strong>'+h(t.id)+(t.confirmed?'　Решение подтверждено':'')+'</strong>'+
       (t.photo?'<a class="ticket-photo" href="/api/photo?id='+encodeURIComponent(t.id)+'" target="_blank" rel="noopener"><img src="/api/photo?id='+encodeURIComponent(t.id)+'" alt="Фото к обращению" loading="lazy"></a>':'')+
       t.messages.map(m=>'<div><small>'+({answer:'Заявитель',question:'Вопрос',status:'Статус',confirmation:'Подтверждение',result:'Ответ подразделения'}[m.kind])+'　'+new Date(m.stamp).toLocaleString('ru-RU')+'</small><p>'+h(m.body)+'</p></div>').join('')+
       (can.question?trigger('Запросить уточнение','question',t.id):'')+'</div>').join('')
     parts.push('<details class="threads"><summary>Связь с заявителями ('+tickets.length+')</summary>'+list+'</details>')
   }
   return {primary,transfer,extra,finish,notes:parts.join('')}
 }
 const option=(value,name,selected)=>'<button type="button" data-pick="'+h(value)+'" aria-pressed="'+selected+'"><span>'+h(name)+'</span><svg viewBox="0 0 24 24"><path d="m4 12 5 5 11-11"/></svg></button>'
 function change(g,review,action,ticket){
   const can=policy(g)
   if(action==='deadline'?!can.deadline:action==='assign'?!can.assign:action==='question'?!can.question:action==='classify'?!can.classify:!can.statuses.includes(action==='take'?'working':action))return
   let title='',content='',submit='',body={},value='',field=''
   let previousType=''
   const input=(key,label)=>'<label>'+label+'<textarea name="'+key+'" required maxlength="1200"></textarea></label>'
   switch(action){
    case 'deadline':{
      title='Срок решения';submit='Сохранить';field='hours'
      const periods=[[4,'4 часа'],[24,'1 день'],[72,'3 дня'],[168,'7 дней'],[336,'14 дней'],[720,'30 дней']]
      if(review.dueAt)periods.push([0,'Снять срок'])
      const now=Date.now()
      content=(review.dueAt?'<p>Текущий срок — '+dueDate(review.dueAt)+'</p>':'')+
        '<p class="insight-note">От момента сохранения, включая выходные. Время московское.</p><div class="office-options deadline-options">'+
        periods.map(([n,t])=>option(String(n),n?t+' — до '+dueDate(now+n*3600000):t,false)).join('')+'</div>'
      body.action=action;break
    }
    case 'sent':
      title='Передать проблему';submit='Передать';field='to'
      const allowCurrent=me.admin&&(!review.status||review.status==='new')
      value=allowCurrent?g.ownerId:''
      content='<div class="office-options">'+service.departments.filter(d=>allowCurrent||d.id!==g.ownerId).map(d=>option(d.id,d.name,d.id===value)).join('')+'</div><div id="routeReason" hidden>'+input('reason','Почему меняете подразделение?')+'</div>'
      body.status='sent';break
    case 'classify':
      title='Тип проблемы';submit='Сохранить';field='signal'
      const types=[...new Map(service.types.map(t=>[t.type,t])).values()].sort((a,b)=>a.category.localeCompare(b.category,'ru'))
      value=types.find(t=>t.type===g.type)?.key||''
      previousType=value
      const categories=[...new Set(types.map(t=>t.category))]
     content='<div class="office-options">'+categories.map(category=>'<section><h3>'+h(category)+'</h3>'+types.filter(t=>t.category===category).map(t=>option(t.key,t.type,t.key===value)).join('')+'</section>').join('')+'</div>'
      body.action=action;break
    case 'assign':
      title='Назначить исполнителя';submit='Назначить';field='assignee';value=''
      content='<div class="office-options">'+service.team.filter(a=>a.unit===g.ownerId&&a.login!==me.login&&a.login!==review.assignee).map(a=>option(a.login,a.login,a.login===value)).join('')+'</div>'
      body.status='working';break
    case 'take':case 'working':
      title='Взять проблему в работу?';submit='Взять в работу';body.status='working';break
    case 'question':
      title='Уточнить у заявителя';submit='Отправить';content=input('text','Вопрос по обращению '+h(ticket));body={ticket,action};break
    case 'done':
      title='Завершить работу';submit='Подтвердить решение';body.status='done'
      content=input('result',service.linked[g.id]?'Что сделали? Ответ увидят все заявители по этой проблеме.':'Что сделали?');break
    case 'new':
      title='Вернуть на разбор?';submit='Вернуть на разбор';body.status='new';break
    default:return
   }
   if(field&&field!=='hours')content='<input type="search" class="office-search" aria-label="Поиск по списку" placeholder="Поиск"><p class="no-options" hidden>Ничего не найдено</p>'+content
   openModal(title,g.title,'<form id="workForm" class="state-panel">'+content+'<p class="file-error" role="alert" hidden></p><div class="actions">'+btn('close','Отмена')+'<button type="submit" class="'+(action==='done'?'quiet finish-confirm':'primary-action')+'">'+submit+'</button></div></form>')
   const form=el('workForm'),confirm=form.querySelector('[type=submit]')
   const search=form.querySelector('input[type=search]')
   const options=[...form.querySelectorAll('[data-pick]')]
   if(search){
     search.oninput=()=>{
       const q=search.value.toLowerCase().trim()
       for(const row of options){
         const category=row.closest('section')?.querySelector('h3')?.textContent||''
         row.hidden=!(category+' '+row.textContent).toLowerCase().includes(q)
       }
       for(const section of form.querySelectorAll('section'))section.hidden=!section.querySelector('button:not([hidden])')
       form.querySelector('.no-options').hidden=options.some(row=>!row.hidden)
       sync()
     }
     form.addEventListener('keydown',e=>{
       if(e.target.matches('textarea'))return
       if(e.key==='Escape'&&search.value){
         e.preventDefault();search.value='';search.oninput();search.focus();return
       }
       const rows=options.filter(row=>!row.hidden)
       if(e.target===search&&e.key==='Enter'){e.preventDefault();if(rows.length===1)rows[0].click();else rows[0]?.focus();return}
       if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key)||!rows.length)return
       e.preventDefault()
       const i=rows.indexOf(e.target)
       rows[e.key==='Home'?0:e.key==='End'?rows.length-1:i<0?(e.key==='ArrowUp'?rows.length-1:0):(i+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length].focus()
     })
   }
   function sync(){
     const reason=el('routeReason')
     if(reason){
       reason.hidden=!value||!g.ownerId||value===g.ownerId
       reason.querySelector('textarea').disabled=reason.hidden
     }
     confirm.disabled=!!field&&(!value||previousType===value||!options.some(o=>o.dataset.pick===value&&!o.hidden)||action==='sent'&&review.status==='sent'&&value===g.ownerId)
   }
   sync()
   form.onclick=e=>{
     const opt=e.target.closest('[data-pick]')
     if(!opt)return
     value=opt.dataset.pick
     for(const row of form.querySelectorAll('[data-pick]'))row.setAttribute('aria-pressed',String(row===opt))
     sync()
   }
   form.onsubmit=async e=>{
     e.preventDefault()
     if(confirm.disabled)return
     confirm.disabled=true
     const dialog=el('modal')
     const guard=e=>e.preventDefault()
     dialog.addEventListener('cancel',guard)
     const lock=[...dialog.querySelectorAll('button:enabled,input:enabled')]
     lock.forEach(b=>b.disabled=true)
     const input=form.querySelector('textarea')
     if(input)input.readOnly=true
     try{
       if(field)body[field]=field==='hours'?(Number(value)||null):value
       await api('reviews',{...body,...Object.fromEntries(new FormData(form)),expected:review.at||null,id:g.id})
       if(!form.isConnected)return
       dialog.close()
       notify(action==='question'?'Вопрос отправлен':'Изменения сохранены')
       try{update(await api('state'))}
       catch{notify('Изменения сохранены. Обновите список.')}
     }catch(err){
       const box=form.querySelector('.file-error')
       box.hidden=false;box.textContent=err.message;confirm.disabled=false
     }finally{
       dialog.removeEventListener('cancel',guard)
       lock.forEach(b=>b.disabled=false)
       if(input)input.readOnly=false
     }
   }
   ;(search||form.querySelector('textarea:enabled')||options[0]||confirm).focus()
   form.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
 }
 const axes={type:'Типы',status:'Статусы',channel:'Каналы',role:'Заявители'}
 function analytics(groups,reviews,roles,channels,statusNames){
   const metric=view.axis
   const counts=new Map()
   const count=(label,n=1)=>counts.set(label,(counts.get(label)||0)+n)
   for(const g of groups){
     if(metric==='type')count(g.type,g.sources.length)
     else if(metric==='status')count(statusNames[reviews[g.id]?.status||'new'])
     else for(const s of g.sources)count((metric==='role'?roles[s.role]:channels[s.channel])||'Не указано')
   }
   const rows=[...counts].sort((a,b)=>b[1]-a[1])
   const max=rows[0]?.[1]||1
   const tabs=Object.entries(axes).map(([k,t])=>'<button data-axis="'+k+'" aria-pressed="'+(k===metric)+'">'+t+'</button>').join('')
   const row=([t,n])=>`<div class="office-bar"><span>${h(t)}</span><span class="meter"><i style="width:${100*n/max}%"></i></span><strong>${n}</strong></div>`
   return `<section class="office-analytics">
     <header class="breakdown-head"><h2>${metric==='status'?'Проблемы по статусам':'Распределение обращений'}</h2>
       <div class="insight-tabs" role="group" aria-label="Группировка">${tabs}</div></header>
     ${rows.slice(0,8).map(row).join('')}
     ${rows.length>8?`<details class="more-values"><summary><span>Показать ещё ${rows.length-8}</span><span>Свернуть</span></summary>${rows.slice(8).map(row).join('')}</details>`:''}
   </section>`
 }
 const hour=3600000
 const dateFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})
 const dueDate=value=>dateFormat.format(new Date(value))
 const clock='<svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
 function timing(r,now=Date.now()){
   const due=Date.parse(r.dueAt)
   if(!Number.isFinite(due))return 'none'
   if(r.status==='done'){
     const end=Date.parse(r.resolvedAt)
     return !Number.isFinite(end)?'unknown':end<=due?'met':'missed'
   }
   return due<=now?'late':due-now<=24*hour?'soon':'later'
 }
 const timeLabels={none:'Назначить срок',late:'Просрочено',soon:'В ближайшие сутки',later:'Срок',met:'Решено в срок',missed:'Решено с опозданием',unknown:'Срок'}
 function dueControl(g,compact=false){
   const r=service.reviews[g.id]||{},state=timing(r)
   if(compact)return ['late','soon'].includes(state)?'<span class="time-mark" data-timing="'+state+'">'+timeLabels[state]+'</span>':''
   const edit=policy(g).deadline
   if(!edit&&state==='none')return ''
   const value=timeLabels[state]+(state==='none'?'':' — '+dueDate(r.dueAt)+' МСК')
   const caption=clock+'<span>'+value+'</span>'
   const attrs=' class="due-control" data-timing="'+state+'"'
   return edit?'<button type="button" data-work="deadline"'+attrs+' aria-label="'+(state==='none'?'':'Изменить срок. ')+value+'">'+caption+icon('down')+'</button>':'<span'+attrs+'>'+caption+'</span>'
 }
 const sections={summary:'Сводка',map:'Карта',units:'Эффективность',dates:'Сроки'}
 let view={section:'summary',axis:'type',building:null,room:null,unit:null,when:'open',limit:20}
 const insightState=()=>({...view})
 function selectInsight(key,value){
   if(key==='more'){view.limit+=20;return}
   view.limit=20
   if(key==='building')view.room=null
   view[key]=value
 }
 function insightTabs(){
   return '<div class="insight-tabs" role="group" aria-label="Раздел аналитики">'+Object.entries(sections).map(([k,label])=>
     '<button type="button" data-insight="section" data-key="'+k+'" aria-pressed="'+(view.section===k)+'">'+label+'</button>').join('')+'</div>'
 }
 let exportSelection=null
 function issueRows(items,heading,empty){
   exportSelection=items.map(x=>x.g)
   if(!items.length)return '<p class="insight-note empty-data" role="status">'+h(empty||'Нет проблем')+'</p>'
   const more=items.length>view.limit?'<button class="quiet" data-insight="more">Показать ещё '+Math.min(items.length-view.limit,20)+'</button>':''
   const firstUndated=view.section==='dates'?items.findIndex(x=>x.state==='none'):-1
   const rows=items.slice(0,view.limit).map(({g,r,state},index)=>{
     const status=({done:'Решена',new:'На разборе',sent:'Передана',working:'В работе'})[r.status||'new']
     const showLocation=view.section!=='map'
     const location=[showLocation&&g.building,(showLocation||view.room===null)&&g.room?'ауд. '+g.room:''].filter(Boolean).join(', ')
     const sub=[location||(!g.building&&g.category),view.section!=='units'&&g.department,r.assignee].filter(Boolean)
     const timingLabel=view.section==='dates'&&view.when===state?'':timeLabels[state]+' — '
     const groupLabel=firstUndated>0&&index===firstUndated?'<h3>Без срока</h3>':''
     const deadline=state==='none'?'':`<span data-timing="${state}">${timingLabel}${dueDate(r.dueAt)} МСК</span>`
     return groupLabel+`<button type="button" class="report-row" data-inspect="${h(g.id)}">
       <span class="issue-name"><strong>${h(g.title)}</strong>${sub.length?'<span>'+h(sub.join(' — '))+'</span>':''}</span>
       <span class="issue-state"><span class="case-status">${status}</span>${deadline}</span>${icon('next')}
     </button>`
   }).join('')
   return `<section class="insight-list" aria-label="${h(heading)}">${rows}${more}</section>`
 }
 function bucket(map,key,item){
   if(!map.has(key))map.set(key,new Set())
   map.get(key).add(item)
 }
 const unresolved=items=>items.filter(x=>x.r.status!=='done').length
 const locationCount=(open,total)=>open===total?String(open):open+' из '+total
 function tiles(map,field){
   const rows=Array.from(map,([key,set])=>({key,open:unresolved([...set]),total:set.size}))
   const rooms=field==='room'
   const peak=rows.reduce((max,row)=>row.key?Math.max(max,row.open):max,1)
   rows.sort((a,b)=>!a.key-!b.key||(rooms?0:b.open-a.open)||a.key.localeCompare(b.key,'ru',{numeric:true}))
   return rows.map(({key,open,total})=>{
     const title=rooms?(key?'Ауд. '+key:'Без аудитории'):(key||'Корпус не указан')
     if(rooms)return `<button type="button" data-insight="room" data-key="${h(key)}" aria-pressed="${view.room===key}">${h(title)} <span>${locationCount(open,total)}</span></button>`
     return `<button type="button" data-insight="building" data-key="${h(key)}">
       <span class="place-name"><strong>${h(title)}</strong>${icon('next')}</span>
       <span class="place-count"><b>${open}</b> ${open===total?'':`<span>Всего ${total}</span>`}</span>
       ${key?`<span class="meter"><i style="width:${100*open/peak}%"></i></span>`:''}
     </button>`
   }).join('')
 }
 function mapView(items){
   const blocks=new Map(),rooms=new Map()
   for(const item of items){
     const sites=new Map()
     for(const source of item.g.sources){
       const building=(source.building||'').trim()
       const room=(source.room||'').trim()
       bucket(sites,building,room)
     }
     // Missing details in a duplicate message are not another location.
     if(sites.size>1)sites.delete('')
     for(const [building,numbers] of sites){
       bucket(blocks,building,item)
       if(building!==view.building)continue
       if(numbers.size>1)numbers.delete('')
       for(const room of numbers)bucket(rooms,room,item)
     }
   }
   if(!blocks.has(view.building))view.building=view.room=null
   if(!rooms.has(view.room))view.room=null
   if(view.building===null)return `<h2>Открытые проблемы по корпусам</h2><div class="place-grid">${tiles(blocks,'building')}</div>`
   const building=blocks.get(view.building)
   let result=`<div class="insight-head"><button class="quiet" data-insight="building" data-clear>${icon('prev')}Все корпуса</button>
     <h2>${h(view.building||'Корпус не указан')}</h2></div>`
   if(rooms.size>1||!rooms.has('')){
     result+=`<h3>Открытые проблемы по аудиториям</h3><div class="room-choices" role="group" aria-label="Аудитории">
       <button data-insight="room" data-clear aria-pressed="${view.room===null}">Все <span>${locationCount(unresolved([...building]),building.size)}</span></button>
       ${tiles(rooms,'room')}</div>`
   }
   const matches=[...(rooms.get(view.room)||blocks.get(view.building))]
   matches.sort((a,b)=>Number(a.r.status==='done')-Number(b.r.status==='done')||b.g.end-a.g.end)
   return result+issueRows(matches,'Проблемы по месту')
 }
 function duration(ms){
   if(ms<60000)return 'Меньше минуты'
   const minutes=Math.round(ms/60000),days=Math.floor(minutes/1440),hours=Math.floor(minutes/60)%24
   return [days&&days+' дн.',hours&&hours+' ч',!days&&minutes%60&&minutes%60+' мин'].filter(Boolean).join(' ')
 }
 const columns=['Решено','Медиана решения','В срок','Просрочено']
 function performance(items){
   const done=items.filter(x=>x.r.status==='done')
   // Source dates use the campus wall clock stored as UTC. Workflow events are actual UTC.
   const times=done.filter(x=>Number.isFinite(x.g.start)).map(x=>Date.parse(x.r.resolvedAt)-(x.g.start-3*hour)).filter(t=>t>=0).sort((a,b)=>a-b)
   const n=times.length,median=n?duration((times[(n-1)>>1]+times[n>>1])/2):'—'
   const met=done.filter(x=>x.state==='met').length,tracked=met+done.filter(x=>x.state==='missed').length
   const rate=Math.round(done.length/items.length*100)
   const late=items.filter(x=>x.state==='late').length
   const values=[done.length+' из '+items.length+(done.length?' ('+rate+'%)':''),median,tracked?met+' из '+tracked:'—',late]
   return values.map((value,i)=>`<span class="unit-value"${i===3&&late?' data-timing="late"':''}>
     <span class="fact-name">${columns[i]}</span><strong>${value}</strong>
     ${i===0&&done.length?`<span class="meter"><i style="width:${rate}%"></i></span>`:''}
   </span>`).join('')
 }
 function unitsView(items){
   const units=new Map()
   for(const item of items)bucket(units,item.g.ownerId||'',item)
   if(!units.has(view.unit))view.unit=null
   const sorted=[...units].sort((a,b)=>b[1].size-a[1].size)
   let result=`<div class="unit-title"><h2>Эффективность подразделений</h2>
     <details class="method"><summary>Как считаем ${icon('down')}</summary>
       <p>Проблемы относятся к текущему подразделению. Медиану считаем от первого обращения до закрытия. В столбец «В срок» попадают решённые проблемы с известными сроком и датой закрытия. Прочерк означает, что данных нет.</p>
     </details></div>
     <div class="unit-grid unit-header" aria-hidden="true"><span>Подразделение</span>${columns.map(name=>'<span>'+name+'</span>').join('')}</div>`
   if(me.admin&&units.size>1)result+='<div class="unit-grid unit-all"><strong>Всего</strong>'+performance(items)+'</div>'
   for(const [key,set] of sorted){
     const list=[...set],label=key?list[0].g.department:'Подразделение не назначено'
     const selected=view.unit===key
     result+=`<section class="unit-block">
       <button class="unit-grid report-row" data-insight="unit" data-key="${h(key)}" aria-expanded="${selected}">
         <strong>${h(label)}</strong>${performance(list)}${icon('down')}
       </button>${selected?issueRows(list,label):''}</section>`
   }
   return result
 }
 function datesView(items){
   const open=items.filter(x=>x.r.status!=='done')
   const choices={open:'Все открытые',late:'Просрочены',soon:'В течение суток',later:'Позже',none:'Без срока'}
   const result=`<h2>Сроки решения</h2><div class="date-buckets" role="group" aria-label="Срок решения">${Object.entries(choices).map(([key,title])=>{
     const count=key==='open'?open.length:open.filter(x=>x.state===key).length
     return `<button data-insight="when" data-key="${key}" aria-pressed="${key===view.when}">${title} <strong${key==='late'&&count?' data-timing="late"':''}>${count}</strong></button>`
   }).join('')}</div>`
   const byDeadline=x=>x.state==='none'?Infinity:Date.parse(x.r.dueAt)
   const list=open.filter(x=>view.when==='open'||x.state===view.when).sort((a,b)=>byDeadline(a)-byDeadline(b)||b.g.end-a.g.end)
   return result+issueRows(list,choices[view.when],open.length?'Нет проблем с таким сроком':'Все проблемы решены')
 }
 function insights(groups){
   exportSelection=null
   if(!groups.length)return ''
   const now=Date.now()
   const items=groups.map(g=>{const r=service.reviews[g.id]||{};return {g,r,state:timing(r,now)}})
   const body={map:mapView,dates:datesView,units:unitsView}[view.section](items)
   return '<div class="insight-content">'+body+'</div>'
 }
 function exportGroups(groups){
   return !groups.length||view.section==='summary'||!exportSelection?groups:exportSelection
 }
 return {tools,change,analytics,setAxis:key=>{view.axis=key},dueControl,insightTabs,insights,selectInsight,insightState,restoreInsight:state=>{view={...state}},exportGroups}
}
