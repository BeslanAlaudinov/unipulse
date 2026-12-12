import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyAppeals, groupIncidents, sameSeries } from './analysis.ts'
import { importAppeals } from './data.ts'

const analyze = rows => groupIncidents(classifyAppeals(rows), [])
const day = 86_400_000
const start = Date.UTC(2026, 10, 4, 10)
const row = (id, text, room = '215', building = 'Корпус А', time = start) => ({id,text,room,building,time})

test('Локальный сервис, сетевой эпизод, отопление и повтор в другой день', () => {
  const cases = analyze([
    row('a','В кабинете 215 не открывается UComplex'),
    row('b','В аудитории 215 нет сети','215','Корпус А',start+60000),
    row('c','В аудитории 215 холодно'),
    row('d','В аудитории 215 пропал интернет','215','Корпус А',start+day),
    row('e','Не могу зайти в UComplex даже через мобильный интернет','',''),
  ])
  const find = id => cases.find(x => x.sources.some(s=>s.id===id))
  assert.equal(cases.length,4)
  assert.equal(find('a'),find('b'))
  assert.equal(find('b').ownerId,'D12')
  assert.equal(find('e').ownerId,'D11')
  assert.equal(sameSeries(find('b'),find('d')),true)
  assert.equal(sameSeries(find('c'),find('d')),false)
})
test('Совпавшие номера аудиторий в разных корпусах и пропуски', () => {
  const cases = analyze([row('a','Нет сети','215',''),row('b','Нет сети'),row('c','Нет сети','215','Корпус Б'),row('d','Нет сети','215','Корпус А',null)])
  assert.equal(cases.length,4)
})
test('При группировке заявлений учитываются даты заказов', () => {
  const cases=analyze([row('a','Заказал справку 10.11, до сих пор не получил','',''),row('b','Справка не готова, заказ от 11 ноября','',''),row('c','Заказал справку 10 ноября, до сих пор не получил','','')])
  assert.equal(cases.length,2)
  assert.deepEqual(cases.find(x=>x.sources.length===2).sources.map(x=>x.id),['a','c'])
})
test('Весь исходный набор восстанавливается из эпизодов без пропусков или повторов', () => {
  const raw='appeal_id,created_at,building,room,text\n'+Array.from({length:500},(_,i)=>
    ['R-'+i,'2026-12-09 09:00','Корпус А',100+i%31,i%2?'Не работает проектор':'Не закрывается окно'].join(',')
  ).join('\n')
  const batch=importAppeals('appeals.csv',raw)
  assert.equal(batch.rows.length,500)
  assert.equal(batch.issues.length,0)
  assert.deepEqual(analyze(batch.rows).flatMap(p=>p.sources.map(x=>x.id)).sort(),batch.rows.map(x=>x.id).sort())
})


test('Окно входа отделено от ремонта окна, техника от расписания',()=>{
  for(const [text,signal,dept] of [
    ['После авторизации в UComplex опять появляется окно входа','login','D11'],
    ['Не закрывается окно в аудитории','window','D02'],
    ['У двери кабинета сломался доводчик','other','D02'],
    ['Электронное табло в холле показывает вчерашнее расписание','other','D12'],
    ['С монитора упала пластиковая рамка','other','D12']
  ]){
    const [item]=analyze([row('a',text)])
    assert.equal(item.signal,signal)
    assert.equal(item.ownerId,dept)
  }
})
