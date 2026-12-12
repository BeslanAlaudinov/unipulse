window.UniNav = (() => {
  const views = {overview:'Обзор', appeals:'Обращения', analytics:'Аналитика', agent:'ИИ-ассистент'}
  const adminTabs = {people:'Аккаунты',rules:'Маршруты',events:'Журнал'}
  const icons = {
    overview:'M3 4h18v16H3z M9 4v16 M12 9h6m-6 4h4',
    appeals:'M3 4v5h5 M3 9a9 9 0 1 1 0 6 M12 7v5l4 2',
    analytics:'M4 4v16h16M8 16v-5m5 5V7m5 9v-7',
    agent:'M4 20v-4a9 9 0 1 1 4 4H4ZM8 10h8m-8 4h5',
    admin:'M12 3 4 6v6q0 6 8 10 8-4 8-10V6ZM9 12l2 2 4-4',
    down:'m6 9 6 6 6-6',
    my:'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6m-6 4h5',
    people:'M4 20v-1a8 7 0 0 1 16 0v1 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    rules:'M5 4v12a4 4 0 0 0 4 4h10m-4-4 4 4-4 4M5 8h14m-4-4 4 4-4 4',
    events:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l4 2'
  }
  const glyph = key => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[key]+'"/></svg>'
  const label = (key,title) => glyph(key)+'<span class="navlabel">'+title+'</span>'
  const current = active => active ? ' aria-current="page"' : ''
  function menu(tab='',inline=false) {
    const links=Object.entries(adminTabs).map(([key,title])=>
      '<a href="/admin#'+key+'"'+current(tab===key)+'>'+label(key,title)+'</a>').join('')
    return '<details class="admin-menu'+(inline?' inline-menu':'')+'"'+(tab&&!inline?' open':'')+'>'+
      '<summary>'+label('admin','Админ-панель')+glyph('down')+'</summary><div>'+links+'</div></details>'
  }
  function personal(active=false){
    return '<a class="personal-link" href="/my"'+current(active)+'>'+label('my','Мои обращения')+'</a>'
  }
  function rail(me,active,tab=''){
    const links=Object.entries(views).map(([key,title])=>{
      const content=label(key,title)
      if(!active)return '<a href="'+(key==='overview'?'/':'/?view='+key)+'">'+content+'</a>'
      return '<button type="button" data-page="'+key+'"'+current(active===key)+'>'+content+'</button>'
    }).join('')
    return links+(me.admin?menu(tab):personal(!active))
  }
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return
    const node=e.target.closest('.admin-menu[open]')
    if(!node)return
    e.preventDefault()
    node.open=false
    node.querySelector('summary').focus()
  })
  return {views,adminTabs,rail,menu,personal}
})()
