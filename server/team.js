window.createWorkspaceTools=({service,h,icon,api,openModal,notify,update,el,btn})=>{
 const me=service.me
 const links=(mobile=false)=>{
   const link=(name,url,glyph)=>'<button type="button" class="'+(mobile?'quiet':'office-link')+'" data-office="'+url+'">'+icon(glyph)+'<span class="navlabel">'+name+'</span></button>'
   return link('Мои обращения','/my','note')+(me.admin?link('Управление','/admin','unit'):'')
 }
 const policy=g=>service.permissionsById[g.id]
 const trigger=(name,action,ticket='',primary=false)=>'<button class="'+(primary?'primary-action':'quiet')+'" type="button" data-work="'+action+'" data-ticket="'+h(ticket)+'">'+name+'</button>'
 function tools(g,r){
   const parts=[],can=policy(g)
   if(r.reopened)parts.push('<p class="return-label">Заявитель сообщил, что проблема осталась</p>')
   if(r.reason)parts.push('<p>Причина передачи — '+h(r.reason)+'</p>')
   if(r.result)parts.push('<p>Результат — '+h(r.result)+'</p>')
   const tickets=service.linked[g.id]||[]
   if(tickets.some(t=>t.interrupted))parts.push('<p class="return-label">Проблема мешает провести занятие</p>')
   const actions=[]
   const allowed=status=>can.statuses.includes(status)
   if(allowed('working'))actions.push(trigger('Взять в работу','take','',true))
   if(allowed('done')&&!service.alerts.some(a=>a.id===g.id))actions.push(trigger('Завершить работу','done','',!allowed('working')))
   if(allowed('sent'))actions.push(trigger(r.status==='sent'?'Передать дальше':'Передать','sent'))
   if(can.assign&&service.team.some(a=>a.unit===g.ownerId&&a.login!==r.assignee&&a.login!==me.login))actions.push(trigger('Назначить','assign'))
   if(can.classify)actions.push(trigger('Изменить тип','classify'))
   if(allowed('new'))actions.push(trigger('Вернуть на разбор','new','',r.status==='done'))
   if(actions.length)parts.push('<div class="actions">'+actions.join('')+'</div>')
   if(tickets.length){
     const latest=tickets.flatMap(t=>t.messages.map(m=>({...m,id:t.id}))).filter(m=>m.kind==='answer').sort((a,b)=>b.stamp.localeCompare(a.stamp))[0]
     if(latest)parts.push('<p><strong>Уточнение '+h(latest.id)+'</strong><br>'+h(latest.body)+'</p>')
     const list=tickets.map(t=>'<div class="ticket-thread"><strong>'+h(t.id)+(t.confirmed?'　Решение подтверждено':'')+'</strong>'+
       (t.photo?'<a class="ticket-photo" href="/api/photo?id='+encodeURIComponent(t.id)+'" target="_blank" rel="noopener"><img src="/api/photo?id='+encodeURIComponent(t.id)+'" alt="Фото к обращению" loading="lazy"></a>':'')+
       t.messages.map(m=>'<div><small>'+({answer:'Заявитель',question:'Вопрос',status:'Статус',confirmation:'Подтверждение',result:'Ответ подразделения'}[m.kind])+'　'+new Date(m.stamp).toLocaleString('ru-RU')+'</small><p>'+h(m.body)+'</p></div>').join('')+
       (can.question?trigger('Запросить уточнение','question',t.id):'')+'</div>').join('')
     parts.push('<details class="threads"><summary>Связь с заявителями ('+tickets.length+')</summary>'+list+'</details>')
   }
   return parts.length?'<div class="office-tools">'+parts.join('')+'</div>':''
 }
 const option=(value,name,selected)=>'<button type="button" data-pick="'+h(value)+'" aria-pressed="'+selected+'"><span>'+h(name)+'</span><svg viewBox="0 0 24 24"><path d="m4 12 5 5 11-11"/></svg></button>'
 function change(g,review,action,ticket){
   const can=policy(g)
   if(action==='assign'?!can.assign:action==='question'?!can.question:action==='classify'?!can.classify:!can.statuses.includes(action==='take'?'working':action))return
   let title='',content='',submit='',body={},value='',field=''
   let previousType=''
   const input=(key,label)=>'<label>'+label+'<textarea name="'+key+'" required maxlength="1200"></textarea></label>'
   switch(action){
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
   if(field)content='<input type="search" class="office-search" aria-label="Поиск по списку" placeholder="Поиск"><p class="no-options" hidden>Ничего не найдено</p>'+content
   openModal(title,g.title,'<form id="workForm" class="state-panel">'+content+'<p class="file-error" role="alert" hidden></p><div class="actions">'+btn('close','Отмена')+'<button type="submit" class="primary-action">'+submit+'</button></div></form>')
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
       if(field)body[field]=value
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
   ;(search||form.querySelector('textarea:enabled')||confirm).focus()
   form.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'})
 }
 let metric='type'
 const axes={type:'Типы',status:'Статусы',channel:'Каналы',role:'Заявители'}
 function analytics(groups,reviews,roles,channels,statusNames){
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
   return '<section class="office-analytics"><h2>'+(metric==='status'?'Проблемы по статусам':'Распределение обращений')+'</h2><div class="sectiontabs">'+tabs+'</div>'+rows.map(([t,n])=>'<div class="office-bar"><span>'+h(t)+'</span><div><i style="width:'+100*n/max+'%"></i></div><strong>'+n+'</strong></div>').join('')+'</section>'
 }
 return {links,tools,change,analytics,setAxis:key=>{metric=key}}
}
