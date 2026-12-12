import { redact } from '../src/data.ts'

// Credentials for OpenAI are only ever sent to its fixed HTTPS endpoint.
export const openAIKey = process.env.OPENAI_API_KEY?.trim() || ''
export const openAIModel = process.env.OPENAI_MODEL?.trim() || 'gpt-5.4-mini'
const customURL = process.env.UNIPULSE_AI_URL?.trim()
export const chatEnabled = Boolean(openAIKey || (customURL && process.env.UNIPULSE_AI_MODEL))

export class ModelError extends Error {
  status = 502
}

export async function modelJSON(name: string, schema: object, instruction: string, input: unknown, limit: number, timeoutMs = 90000) {
  const url = openAIKey ? 'https://api.openai.com/v1' : customURL?.replace(/\/$/, '')
  if (!url) throw new ModelError('Модель не настроена.')
  const key = openAIKey || process.env.UNIPULSE_AI_KEY
  const headers: Record<string, string> = {'Content-Type': 'application/json'}
  if (key) headers.Authorization = 'Bearer ' + key
  const messages = [
    {role: 'system', content: instruction},
    {role: 'user', content: JSON.stringify(input, (_, value) => typeof value === 'string' ? redact(value) : value)}
  ]
  try {
    const response = await fetch(url + '/chat/completions', {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(openAIKey ? {
        model: openAIModel, messages, store: false, max_completion_tokens: limit,
        response_format: {type: 'json_schema', json_schema: {name, strict: true, schema}}
      } : {model: process.env.UNIPULSE_AI_MODEL, messages, temperature: 0.15})
    })
    if (!response.ok) {
      if (response.status === 401) throw new ModelError('OpenAI не принял API-ключ. Проверьте OPENAI_API_KEY в настройках сервера.')
      if (response.status === 403 || response.status === 404) throw new ModelError('Модель недоступна для проекта. Проверьте доступ и название модели.')
      if (response.status === 429) throw new ModelError('Достигнут лимит API. Проверьте баланс проекта и повторите позже.')
      throw new ModelError('Сервис модели временно недоступен. Повторите запрос.')
    }
    const body = await response.json()
    const choice = body.choices?.[0]
    if (!choice?.message?.content || choice.message.refusal || (choice.finish_reason && choice.finish_reason !== 'stop'))
      throw new ModelError('Модель не смогла завершить ответ. Повторите запрос.')
    return JSON.parse(choice.message.content.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''))
  } catch (error) {
    if (error instanceof ModelError) throw error
    throw new ModelError('Не удалось получить ответ модели. Проверьте подключение и повторите запрос.')
  }
}
