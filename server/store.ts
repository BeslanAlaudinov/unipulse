import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { importAppeals, readCsv, type Appeal, type Incident } from '../src/data.ts'
import { classifyType } from '../src/types.ts'
import { ModelError, openAIKey } from './model.ts'
import { historicalReply } from './chat-intent.ts'
import type { ReportImport } from './import-progress.ts'

import { departments } from '../src/catalog.ts'
export { departments }
export const dataDir = resolve(process.env.UNIPULSE_DATA_DIR || '.unipulse')
mkdirSync(dataDir, { recursive: true, mode: 0o700 })
export const db = new DatabaseSync(join(dataDir, 'unipulse.sqlite'))
db.exec(`
 PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS appeals(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ai_classification(fingerprint TEXT PRIMARY KEY, payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS imports(id INTEGER PRIMARY KEY, actor TEXT, filename TEXT, stamp TEXT, result TEXT);
 CREATE TABLE IF NOT EXISTS employees(login TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, login TEXT REFERENCES employees(login), expires INTEGER);
 CREATE TABLE IF NOT EXISTS turns(id INTEGER PRIMARY KEY, login TEXT REFERENCES employees(login), scope TEXT, payload TEXT);
 CREATE TABLE IF NOT EXISTS accounts(
   login TEXT PRIMARY KEY REFERENCES employees(login),role TEXT NOT NULL CHECK(role IN ('admin','staff','teacher','student')),
   unit TEXT NOT NULL DEFAULT '',active INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS submissions(
   id TEXT PRIMARY KEY REFERENCES appeals(id),author TEXT NOT NULL REFERENCES employees(login),
   incident TEXT NOT NULL, interrupted INTEGER NOT NULL DEFAULT 0,confirmed TEXT, UNIQUE(author,incident));
 CREATE INDEX IF NOT EXISTS by_incident ON submissions(incident);
 CREATE TABLE IF NOT EXISTS photos(ticket TEXT PRIMARY KEY REFERENCES submissions(id),jpeg BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS web_receipts(
   author TEXT, request TEXT, fingerprint TEXT NOT NULL, ticket TEXT REFERENCES submissions(id), PRIMARY KEY(author,request));
 CREATE TABLE IF NOT EXISTS telegram_receipts(ref TEXT PRIMARY KEY,ticket TEXT REFERENCES submissions(id));
 CREATE TABLE IF NOT EXISTS messages(
   seq INTEGER PRIMARY KEY, ticket TEXT NOT NULL REFERENCES submissions(id),kind TEXT NOT NULL,body TEXT NOT NULL,stamp TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS by_ticket ON messages(ticket,seq);
 CREATE TABLE IF NOT EXISTS audiences(unit TEXT PRIMARY KEY,epoch TEXT NOT NULL, scope TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS routing(type TEXT PRIMARY KEY,unit TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS group_edits(seq INTEGER PRIMARY KEY, actor TEXT, stamp TEXT, source TEXT,destination TEXT,members TEXT);
 CREATE TABLE IF NOT EXISTS manual_groups(id TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS solution_notes(id TEXT PRIMARY KEY,signal TEXT NOT NULL,unit TEXT NOT NULL,body TEXT NOT NULL,stamp TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS bulletins(id TEXT PRIMARY KEY,type TEXT NOT NULL,body TEXT NOT NULL,stamp TEXT NOT NULL,ended TEXT);
 CREATE TABLE IF NOT EXISTS subscriptions(login TEXT, type TEXT,PRIMARY KEY(login,type));
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,actor TEXT,action TEXT,target TEXT,stamp TEXT);
 CREATE TABLE IF NOT EXISTS telegram(login TEXT PRIMARY KEY REFERENCES accounts(login), chat TEXT UNIQUE, code TEXT UNIQUE, expires INTEGER);
 CREATE TABLE IF NOT EXISTS notices(seq INTEGER PRIMARY KEY, login TEXT, body TEXT, tries INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS email_links(login TEXT PRIMARY KEY REFERENCES accounts(login), address TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS email_codes(login TEXT PRIMARY KEY REFERENCES accounts(login), address TEXT NOT NULL,
   digest TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS email_limits(login TEXT NOT NULL, recipient TEXT NOT NULL, stamp INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS email_outbox(id TEXT PRIMARY KEY, login TEXT NOT NULL REFERENCES email_links(login) ON DELETE CASCADE,
   body TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS email_due ON email_outbox(due);
 CREATE INDEX IF NOT EXISTS turns_employee_scope ON turns(login,scope,id);
`)

if(!db.prepare("PRAGMA table_info(turns)").all().some(c=>c.name==='audience'))
  db.exec("ALTER TABLE turns ADD COLUMN audience TEXT NOT NULL DEFAULT ''")

// Delivered questions stay addressable for Telegram replies until answered or closed.
const noticeColumns=db.prepare("PRAGMA table_info(notices)").all()
if(!noticeColumns.some(c=>c.name==='question'))
  db.exec('ALTER TABLE notices ADD COLUMN question INTEGER REFERENCES messages(seq) ON DELETE CASCADE')
if(!noticeColumns.some(c=>c.name==='telegram_message'))
  db.exec('ALTER TABLE notices ADD COLUMN telegram_message INTEGER')
db.exec(`CREATE INDEX IF NOT EXISTS pending_notices ON notices(seq) WHERE telegram_message IS NULL AND tries<5;
  CREATE INDEX IF NOT EXISTS prompt_by_login ON notices(login,telegram_message) WHERE question IS NOT NULL;
  CREATE INDEX IF NOT EXISTS prompt_by_question ON notices(question) WHERE question IS NOT NULL;`)

export function transaction<T>(job:()=>T){
  db.exec('BEGIN IMMEDIATE')
  try{const result=job();db.exec('COMMIT');return result}
  catch(e){db.exec('ROLLBACK');throw e}
}
// Only one pre-existing login receives administrator privileges during migration.
transaction(()=>{
  if(!db.prepare('SELECT 1 FROM accounts LIMIT 1').get()){
    db.prepare(`INSERT INTO accounts(login,role) SELECT login,'admin' FROM employees
      ORDER BY (login=?) DESC,(lower(login)='admin') DESC,rowid LIMIT 1`).run(process.env.UNIPULSE_ADMIN||'Admin')
  }
  db.exec("INSERT OR IGNORE INTO accounts(login,role) SELECT login,'staff' FROM employees")
})
export class RequestError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status=status }
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
function credentials(password:string){
  if(!password.length)throw new Error('Введите пароль.')
  const salt=randomBytes(16).toString('hex')
  return {salt,hash:scryptSync(password,salt,64).toString('hex')}
}
export function createEmployee(login: string, password: string, role='staff',unit='') {
  if(!/^[\p{L}\p{N}_.-]{1,64}$/u.test(login))throw new Error('Укажите логин до 64 знаков.')
  const {salt,hash}=credentials(password)
  transaction(()=>{
    const first=!db.prepare('SELECT 1 FROM employees LIMIT 1').get()
    db.prepare('INSERT INTO employees VALUES(?,?,?)').run(login,salt,hash)
    db.prepare('INSERT INTO accounts(login,role,unit) VALUES(?,?,?)').run(login,first?'admin':role,unit)
  })
}
export function changePassword(login:string,password:string){
  const {salt,hash}=credentials(password)
  db.exec('BEGIN IMMEDIATE')
  try{
    const updated=db.prepare('UPDATE employees SET salt=?,hash=? WHERE login=?').run(salt,hash,login)
    if(!updated.changes)throw new Error('Аккаунт не найден.')
    db.prepare('DELETE FROM sessions WHERE login=?').run(login)
    db.exec('COMMIT')
  }catch(error){db.exec('ROLLBACK');throw error}
}
export function provision(){
  if(db.prepare('SELECT login FROM employees LIMIT 1').get())return
  const login=process.env.UNIPULSE_ADMIN || 'admin'
  const password=process.env.UNIPULSE_PASSWORD || randomBytes(18).toString('base64url')
  if(!process.env.UNIPULSE_PASSWORD)writeFileSync(join(dataDir,'initial-login.txt'),login+'\n'+password+'\n',{mode:0o600})
  createEmployee(login,password)
}
const derivePassword = promisify(scrypt)
export async function signIn(login:string,password:string){
  const employee=db.prepare('SELECT e.* FROM employees e JOIN accounts a USING(login) WHERE a.active=1 AND login=?').get(login)
  const hash=await derivePassword(password,String(employee?.salt || 'unused-account'),64) as Buffer
  if(!employee || !timingSafeEqual(hash,Buffer.from(String(employee.hash),'hex')))throw new RequestError(401,'Проверьте логин и пароль.')
  const token=randomBytes(32).toString('hex')
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now())
  const issued=db.prepare('INSERT INTO sessions SELECT ?,login,? FROM employees JOIN accounts USING(login) WHERE active=1 AND login=? AND hash=?').run(digest(token),Date.now()+12*3600_000,login,employee.hash)
  if(!issued.changes)throw new RequestError(401,'Проверьте логин и пароль.')
  return token
}
export function session(token:string){return db.prepare('SELECT login FROM sessions JOIN accounts USING(login) WHERE active=1 AND token=? AND expires>?').get(digest(token),Date.now())?.login as string|undefined}
export function logout(token:string){db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token))}
function rows<T>(table:'appeals'|'incidents'):T[]{return db.prepare('SELECT payload FROM '+table+' ORDER BY rowid').all().map(row=>JSON.parse(String(row.payload)))}
export let appeals=rows<Appeal>('appeals'), groups=rows<Incident>('incidents')
for(const g of groups)Object.assign(g,classifyType(g.signal))
export const reviews=()=>Object.fromEntries(db.prepare('SELECT * FROM reviews').all().map(r=>[r.id,JSON.parse(String(r.payload))]))
export const snapshot=()=>({appeals,groups,reviews:reviews()})
export function selectionPage(login:string,id:number,page:number,audience=''){
  if(!Number.isSafeInteger(page)||page<1)throw new RequestError(400,'Некорректная страница.')
  const row=db.prepare('SELECT json_extract(payload,\'$.appealIds\') AS ids FROM turns WHERE login=? AND id=? AND audience=?').get(login,id,audience)
  if(typeof row?.ids!=='string')throw new RequestError(404,'Подборка не найдена.')
  const ids:string[]=JSON.parse(row.ids),size=5,pages=Math.ceil(ids.length/size)
  if(page>Math.max(1,pages))throw new RequestError(400,'Страница не найдена.')
  const read=db.prepare('SELECT payload FROM appeals WHERE id=?')
  const records=ids.slice((page-1)*size,page*size).map(key=>JSON.parse(String(read.get(key)!.payload)) as Appeal)
  return {id,page,pages,records}
}
export function history(login:string,audience=''){return db.prepare('SELECT id,scope,payload FROM turns WHERE login=? AND audience=? ORDER BY id').all(login,audience).map(t=>{
  const {appealIds,selectionId,showSelection,...turn}=JSON.parse(String(t.payload))
  if(selectionId||showSelection)turn.selection=selectionPage(login,selectionId||Number(t.id),1,audience)
  return historicalReply({...turn,scope:t.scope})
})}
function analyze(all:Appeal[],semantic:boolean,report?:ReportImport):Promise<Incident[]>{
  return new Promise((ok,fail)=>{
    const worker=new Worker(new URL('./analysis-worker.ts',import.meta.url),{workerData:{appeals:all,departments,database:join(dataDir,'unipulse.sqlite'),semantic}})
    worker.on('message',result=>{
      if(result.progress)report?.(result.progress)
      else if(result.error)fail(new ModelError(result.error))
      else ok(result.groups)
    })
    worker.once('error',fail);worker.once('exit',code=>{if(code)fail(new Error('Ошибка анализа файла.'))})
  })
}
function signature(row:Appeal){return JSON.stringify([row.text,row.time,row.building,row.room,row.role||'',row.channel||''])}
let queue:Promise<unknown>=Promise.resolve()
export function enqueue<T>(job:()=>T){
  const next=queue.then(job)
  queue=next.catch(()=>{})
  return next
}
// Publish the in-memory snapshot only after the entire manual edit has committed.
export function replaceCases(ids:string[],cases:Incident[],changes:()=>void){
  const next=groups.filter(g=>!ids.includes(g.id)).concat(cases)
  transaction(()=>{
    for(const id of ids){
      db.prepare('DELETE FROM incidents WHERE id=?').run(id)
      db.prepare('DELETE FROM manual_groups WHERE id=?').run(id)
    }
    for(const g of cases){
      db.prepare('INSERT INTO incidents VALUES(?,?)').run(g.id,JSON.stringify(g))
      db.prepare('INSERT INTO manual_groups VALUES(?)').run(g.id)
      for(const row of g.sources)db.prepare('UPDATE submissions SET incident=? WHERE id=?').run(g.id,row.id)
    }
    changes()
  })
  groups=next
}
export function saveSubmission(row:Appeal,g:Incident,login:string,interrupted:boolean,photo?:Buffer,ref?:string,receipt?:{request:string,fingerprint:string}){
  transaction(()=>{
    db.prepare('INSERT INTO appeals VALUES(?,?)').run(row.id,JSON.stringify(row))
    db.prepare('INSERT OR REPLACE INTO incidents VALUES(?,?)').run(g.id,JSON.stringify(g))
    db.prepare('INSERT INTO submissions(id,author,incident,interrupted) VALUES(?,?,?,?)').run(row.id,login,g.id,Number(interrupted))
    if(photo)db.prepare("INSERT INTO photos VALUES(?,?)").run(row.id,photo)
    if(receipt)db.prepare("INSERT INTO web_receipts VALUES(?,?,?,?)").run(login,receipt.request,receipt.fingerprint,row.id)
    if(ref)db.prepare("INSERT INTO telegram_receipts VALUES(?,?)").run(ref,row.id)
  })
  appeals.push(row)
  groups=groups.filter(x=>x.id!==g.id).concat(g)
}
export function importCsv(name:string,bytes:Buffer,login:string,report?:ReportImport,authorize?:()=>void){
  report?.({step:'file',status:'active',detail:'Файл получен. Ожидает обработки.'})
  return enqueue(()=>{
    authorize?.()
    return applyImport(name,bytes,login,true,report,authorize)
  })
}
async function applyImport(name:string,bytes:Buffer,login:string,semantic=true,report?:ReportImport,authorize?:()=>void){
  report?.({step:'file',status:'active',detail:'Проверяем формат и читаем строки.'})
  if(!/\.csv$/i.test(name)||name.length>255)throw new RequestError(400,'Выберите CSV-файл.')
  let parsed
  const lines=new Map<Appeal,number>()
  try{
    const text=readCsv(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer)
    if(/[\u0000-\u0008]/u.test(text))throw new Error('Файл не является текстовым CSV.')
    parsed=importAppeals(name,text,(id,row,line)=>{lines.set(row,line);return id||'CSV-'+digest(signature(row)).slice(0,20)})
  }catch(err){throw new RequestError(422,(err as Error).message)}
  report?.({step:'file',status:'done',detail:`Принято строк: ${parsed.rows.length}. Замечаний: ${parsed.issues.length}.`})
  report?.({step:'duplicates',status:'active',detail:'Сверяем идентификаторы и текст с базой и внутри файла.'})
  const known=new Map(appeals.map(r=>[r.id,r])),fresh:Appeal[]=[]
  let duplicates=0,conflicts=0
  for(const row of parsed.rows){
    const previous=known.get(row.id)
    if(previous){
      if(signature(row)===signature(previous))duplicates++
      else {
        conflicts++
        parsed.issues.push({row:lines.get(row)!,message:'ID '+row.id+' уже используется для других данных. Строка пропущена.'})
      }
      continue
    }
    known.set(row.id,row);fresh.push(row)
  }
  report?.({step:'duplicates',status:'done',detail:`Новых: ${fresh.length}. Повторов: ${duplicates}. Конфликтов ID: ${conflicts}.`})
  return persistAnalysis(fresh,{name,login,duplicates,conflicts,issues:parsed.issues},semantic,report,authorize)
}
type ImportInfo = {name:string; login:string; duplicates:number; conflicts:number; issues:{row:number;message:string}[]}
async function persistAnalysis(fresh:Appeal[],info:ImportInfo|null,semantic:boolean,report?:ReportImport,authorize?:()=>void){
  const all=fresh.length ? appeals.concat(fresh) : appeals
  const rebuild=Boolean(fresh.length)||!info
  if(!rebuild)for(const step of ['topics','ai','groups'] as const)report?.({step,status:'skipped',detail:'Новых обращений в файле нет.'})
  // Explicit joins and conversations keep their incident identity across CSV rebuilds.
  const pinned=new Set(db.prepare('SELECT incident FROM submissions UNION SELECT id FROM manual_groups UNION SELECT id FROM bulletins UNION SELECT id FROM solution_notes').all().map(r=>r.incident))
  const fixed=groups.filter(g=>pinned.has(g.id))
  const held=new Set(fixed.flatMap(g=>g.sources.map(s=>s.id)))
  const next=rebuild?fixed.concat(await analyze(all.filter(r=>!held.has(r.id)),semantic,report)):groups
  authorize?.()
  const created:string[]=[],updated:string[]=[]
  if(rebuild){
    const newlyAdded=new Set(fresh.map(row=>row.id))
    const previousOwners=new Map(groups.flatMap(g=>g.sources.map(s=>[s.id,g.id] as const)))
    const memberships=next.map(g=>new Set(g.sources.map(s=>previousOwners.get(s.id)).filter((id):id is string=>!!id)))
    const reuseCount=new Map<string,number>()
    for(const ids of memberships)for(const id of ids)reuseCount.set(id,(reuseCount.get(id)||0)+1)
    next.forEach((g,i)=>{
      const ids=memberships[i],first=[...ids][0]
      if(ids.size===1&&reuseCount.get(first)===1)g.id=first
      else if(ids.size)g.id='EP-'+digest(g.sources.map(s=>s.id).sort().join('\u0000')).slice(0,20)
      if(g.sources.some(s=>newlyAdded.has(s.id)))(ids.size?updated:created).push(g.id)
    })
  }
  const result={added:fresh.length,duplicates:info?.duplicates||0,conflicts:info?.conflicts||0,issues:info?.issues||[],created,updated}
  if(rebuild)report?.({step:'groups',status:'done',detail:`Новых проблем: ${created.length}. Дополнено: ${updated.length}.`})
  report?.({step:'save',status:'active',detail:'Записываем результат импорта.'})
  db.exec('BEGIN IMMEDIATE')
  try{
    const insert=db.prepare('INSERT INTO appeals VALUES(?,?)')
    for(const row of fresh)insert.run(row.id,JSON.stringify(row))
    if(rebuild){
      db.exec('DELETE FROM incidents');const save=db.prepare('INSERT INTO incidents VALUES(?,?)')
      for(const g of next)save.run(g.id,JSON.stringify(g))
    }
    if(info)db.prepare('INSERT INTO imports(actor,filename,stamp,result) VALUES(?,?,?,?)').run(info.login,info.name,new Date().toISOString(),JSON.stringify(result))
    db.exec('COMMIT')
  }catch(e){db.exec('ROLLBACK');throw e}
  appeals=all;groups=next
  report?.({step:'save',status:'done',detail:`Добавлено обращений: ${fresh.length}. Импорт записан в журнал.`})
  return {result,state:snapshot()}
}
export async function initialize(){
  provision()
  if(openAIKey&&appeals.length){
    queue=queue.then(()=>persistAnalysis([],null,true)).catch(error=>{
      console.error('Анализ сохранённых обращений:',error instanceof ModelError?error.message:'Ошибка обработки.')
    })
  }
}
