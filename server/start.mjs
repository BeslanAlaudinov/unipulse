import { spawn } from 'node:child_process'
import { watchFile, unwatchFile } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Each child loads its own environment, so saving .env picks up a rotated key as well.
const entry = fileURLToPath(new URL('./main.ts', import.meta.url))
let child
let restart = false
let closing = false
function launch() {
  restart = false
  child = spawn(process.execPath, ['--env-file-if-exists=.env', entry], {stdio: 'inherit'})
  child.once('exit', code => {
    if (restart && !closing) launch()
    else {
      unwatchFile('.env')
      process.exitCode = closing ? 0 : (code ?? 1)
    }
  })
}
watchFile('.env', {interval: 750}, (current, previous) => {
  if (closing || current.mtimeMs === previous.mtimeMs) return
  restart = true
  child.kill()
})
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
  closing = true
  unwatchFile('.env')
  child?.kill()
})
launch()
