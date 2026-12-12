import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'

test('Диктовка доступна после входа и передаёт OpenAI только запись и параметры распознавания',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'unipulse-speech-'))
  const reservation=createServer().listen(0,'127.0.0.1')
  await once(reservation,'listening')
  const port=reservation.address().port
  await new Promise(resolve=>reservation.close(resolve))
  const url='http://127.0.0.1:'+port
  const mock=join(dir,'speech-mock.mjs')
  await writeFile(mock, String.raw`
    import assert from 'node:assert/strict'
    globalThis.fetch=async (url,{method,headers,body,redirect})=>{
      assert.equal(url,'https://api.openai.com/v1/audio/transcriptions')
      assert.equal(method,'POST')
      assert.equal(redirect,'error')
      assert.equal(headers.Authorization,'Bearer test-speech')
      assert.deepEqual([...body.keys()].sort(),['file','language','model'])
      assert.equal(body.get('language'),'ru')
      assert.equal(body.get('model'),'gpt-transcribe')
      const file=body.get('file')
      assert.equal(file.name,'voice.webm')
      assert.equal(file.type,'audio/webm')
      if(file.size===33)return Response.json({text:'  '})
      if(file.size===34)return new Response('private provider details',{status:429})
      assert.equal(file.size,32)
      return Response.json({text:'  Не работает проектор.  '})
    }
  `)
  const server=spawn(process.execPath,['--import',pathToFileURL(mock).href,'server/main.ts'],{env:{
    ...process.env,PORT:String(port),UNIPULSE_DATA_DIR:dir,UNIPULSE_SEED_APPEALS:'0',
    UNIPULSE_ADMIN:'owner',UNIPULSE_PASSWORD:'pw',TELEGRAM_BOT_TOKEN:'',
    OPENAI_API_KEY:'test-speech',OPENAI_TRANSCRIPTION_MODEL:''
  }})
  t.after(async()=>{
    if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited}
    await rm(dir,{recursive:true,force:true})
  })
  server.stderr.pipe(process.stderr)
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('Server exited')})])
  const audio=Buffer.alloc(32)
  audio.writeUInt32BE(0x1a45dfa3)
  let cookie=''
  const upload=(body,headers={})=>fetch(url+'/api/transcribe',{method:'POST',body,
    headers:{cookie,'content-type':'audio/webm;codecs=opus',...headers}})
  assert.equal((await upload(audio)).status,401)
  const login=await fetch(url+'/login',{method:'POST',redirect:'manual',body:new URLSearchParams({login:'owner',password:'pw'})})
  cookie=login.headers.get('set-cookie').split(';')[0]
  assert.equal((await (await fetch(url+'/api/state',{headers:{cookie}})).json()).speech,true)
  assert.equal((await upload(audio,{origin:'https://example.org'})).status,403)
  assert.equal((await upload(audio,{'content-type':'text/plain'})).status,415)
  assert.equal((await upload(Buffer.alloc(32))).status,415)
  assert.equal((await upload(Buffer.alloc(0))).status,400)
  assert.equal((await upload(Buffer.alloc(8*1024*1024+1))).status,413)
  assert.deepEqual(await (await upload(audio)).json(),{text:'Не работает проектор.'})
  assert.equal((await upload(Buffer.concat([audio,Buffer.alloc(1)]))).status,422)
  const limited=await upload(Buffer.concat([audio,Buffer.alloc(2)]))
  assert.equal(limited.status,429)
  assert.doesNotMatch(await limited.text(),/private provider details/)
  for(let i=0;i<7;i++)assert.equal((await upload(audio)).status,200)
  assert.equal((await upload(audio)).status,429)
})
