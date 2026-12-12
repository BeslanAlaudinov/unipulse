import { RequestError } from './store.ts'

const key = process.env.OPENAI_API_KEY?.trim()
const model = process.env.OPENAI_TRANSCRIPTION_MODEL?.trim() || 'gpt-transcribe'
export const speechEnabled = Boolean(key)
export const audioLimit = 8 * 1024 * 1024
const active = new Set<string>()
const usage = new Map<string, number[]>()
const minute = 60_000
setInterval(() => {
  for (const [login,times] of usage) if (times.at(-1)! < Date.now()-minute) usage.delete(login)
},minute).unref()

function format(type:string, bytes:Buffer) {
  if (type==='audio/webm' && bytes.readUInt32BE(0)===0x1a45dfa3) return 'webm'
  if (type==='audio/mp4' && bytes.toString('ascii',4,8)==='ftyp') return 'mp4'
  if (type==='audio/ogg' && bytes.toString('ascii',0,4)==='OggS') return 'ogg'
  if (type==='audio/wav' && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WAVE') return 'wav'
  throw new RequestError(415,'Не удалось прочитать запись. Попробуйте другой браузер.')
}

// Only the audio buffer is sent. No ticket, chat, user data or text-provider credentials.
export async function transcribe(login:string, type:string, bytes:Buffer, signal:AbortSignal){
  if (!key) throw new RequestError(503,'Голосовой ввод пока недоступен. Введите текст с клавиатуры.')
  if (bytes.length<32) throw new RequestError(400,'Запись слишком короткая. Повторите ещё раз.')
  const ext=format(type,bytes)
  const now=Date.now(), times=(usage.get(login)||[]).filter(t=>t>now-minute)
  if (active.has(login) || times.length>=10) throw new RequestError(429,'Слишком много записей. Попробуйте через минуту.')
  active.add(login)
  usage.set(login,[...times,now])
  try {
    const data=new FormData()
    data.set('model',model)
    data.set('language','ru')
    data.set('file',new Blob([new Uint8Array(bytes)],{type}),'voice.'+ext)
    const result=await fetch('https://api.openai.com/v1/audio/transcriptions',{
      method:'POST',headers:{Authorization:'Bearer '+key},body:data,redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(60000)])
    })
    if (result.status===429) throw new RequestError(429,'Сервис распознавания перегружен. Повторите позже.')
    if (result.status===400 || result.status===422) throw new RequestError(422,'Не удалось распознать запись. Запишите ещё раз.')
    if (!result.ok) throw new RequestError(502,'Распознавание речи недоступно. Попробуйте позже.')
    const {text}=await result.json()
    if (typeof text!=='string' || !text.trim()) throw new RequestError(422,'Не удалось расслышать речь. Попробуйте ещё раз.')
    return {text:text.trim()}
  } catch (error) {
    if (error instanceof RequestError) throw error
    throw new RequestError(502,'Не удалось получить текст. Проверьте соединение и повторите попытку.')
  } finally { active.delete(login) }
}
