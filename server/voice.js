(() => {
  const icons = {
    mic: '<rect x="8" y="2" width="8" height="13" rx="4"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4"/>',
    cancel: '<path d="m6 6 12 12M6 18 18 6"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
    send: '<path d="M12 20V4m-7 7 7-7 7 7"/>'
  }
  function button(name, label) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'voice-button voice-' + name
    b.title = label
    b.setAttribute('aria-label', label)
    b.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>'
    return b
  }

  // The recorder works independently of the optional sound level display.
  function meter(stream, canvas) {
    const Audio = window.AudioContext || window.webkitAudioContext
    if (!Audio || matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {}
    let audio, frame
    const release = () => {
      cancelAnimationFrame(frame)
      audio?.close().catch(() => {})
    }
    try {
      audio = new Audio()
      const analyser = audio.createAnalyser()
      analyser.fftSize = 1024
      audio.createMediaStreamSource(stream).connect(analyser)
      audio.resume().catch(() => {})
      const samples = new Uint8Array(analyser.fftSize)
      const levels = []
      const ctx = canvas.getContext('2d')
      let previous = 0
      function draw(now) {
        frame = requestAnimationFrame(draw)
        if (now - previous < 50) return
        previous = now
        analyser.getByteTimeDomainData(samples)
        let energy = 0
        for (const n of samples) energy += ((n - 128) / 128) ** 2
        levels.push(Math.min(1, Math.sqrt(energy / samples.length) * 7))
        const width = canvas.clientWidth, count = Math.floor(width / 5)
        if (levels.length > count) levels.splice(0, levels.length - count)
        const scale = window.devicePixelRatio || 1
        if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(32 * scale)) {
          canvas.width = Math.round(width * scale)
          canvas.height = Math.round(32 * scale)
          ctx.setTransform(scale, 0, 0, scale, 0, 0)
        }
        ctx.clearRect(0, 0, width, 32)
        ctx.lineWidth = 2
        ctx.lineCap = 'round'
        ctx.strokeStyle = '#74767d'
        ctx.beginPath()
        // Keep the latest sample at the right edge, even before the row fills.
        for (let i = 0; i < count; i++) {
          const x = width - 3 - i * 5
          const y = Math.max(.1, (levels.at(-1 - i) || 0) * 14)
          ctx.moveTo(x, 16 - y)
          ctx.lineTo(x, 16 + y)
        }
        ctx.stroke()
      }
      frame = requestAnimationFrame(draw)
      return release
    } catch { release(); return () => {} }
  }

  let active
  function mount(field, enabled, pending = false) {
    if (!enabled) return
    const form = field.form, dialog = field.closest('dialog')
    const send = form.querySelector('.square')
    const host = send ? form : field.parentElement
    const actions = document.createElement('div')
    actions.className = 'voice-actions'
    const mic = button('mic', 'Голосовой ввод')
    mic.disabled = pending
    actions.append(mic)
    if (send) actions.append(send)
    const row = document.createElement('div')
    row.hidden = true
    row.className = 'voice-row'
    const cancel = button('cancel', 'Отменить диктовку')
    const stop = button('stop', 'Остановить и вставить текст')
    const submit = button('send', 'Остановить и отправить вопрос')
    const wave = document.createElement('canvas')
    wave.setAttribute('aria-hidden', 'true')
    const status = document.createElement('span')
    status.setAttribute('role','status')
    const counter = document.createElement('span')
    counter.className = 'voice-time'
    row.append(cancel, status, wave, counter, stop)
    if (send) row.append(submit)
    const error = document.createElement('div')
    error.className = 'voice-error'
    error.setAttribute('role','alert')
    host.append(actions, row, error)

    function validate() {
      const extra = field.value.length - field.maxLength
      error.textContent = extra > 0 ? 'Сократите текст до ' + field.maxLength + ' знаков. Сейчас ' + field.value.length + '.' : ''
      field.setCustomValidity(error.textContent)
      return extra <= 0
    }
    field.addEventListener('input', validate)
    validate()
    form.addEventListener('submit', event => {
      if (active?.form === form) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }, true)
    mic.onclick = async () => {
      if (active || !validate()) return
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        error.textContent = isSecureContext ? 'Браузер не поддерживает запись. Введите текст с клавиатуры.' : 'Для записи откройте сайт по HTTPS.'
        return
      }
      const locks = [...form.querySelectorAll('[type=submit]:enabled, #similar button:enabled')]
      const controller = new AbortController()
      const {signal} = controller
      const session = active = {form, close}
      let recorder, stream, timer, uploadTimeout, releaseMeter, sending = false
      const chunks = []
      const current = () => active === session && form.isConnected && (!dialog || dialog.open)
      const observer = new MutationObserver(() => { if (!current()) close() })
      observer.observe(document.body, {subtree:true, childList:true})
      dialog?.addEventListener('close', () => { if (!dialog.open) close() }, {signal})
      window.addEventListener('pagehide', () => close(), {signal})
      document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopImmediatePropagation()
        close('', true)
      }, {capture:true, signal})

      function release() {
        clearInterval(timer)
        releaseMeter?.()
        releaseMeter = null
        if (recorder?.state === 'recording') recorder.stop()
        stream?.getTracks().forEach(track => track.stop())
      }
      function close(message = '', focus = false) {
        if (active !== session) return
        active = null
        controller.abort()
        observer.disconnect()
        clearTimeout(uploadTimeout)
        release()
        chunks.length = 0
        wave.width = 0
        locks.forEach(b => b.disabled = false)
        field.readOnly = false
        row.hidden = true
        actions.hidden = false
        error.textContent = message
        if (focus && form.isConnected) mic.focus({preventScroll:true})
      }
      function waiting(text) {
        status.textContent = text
        status.className = ''
        stop.hidden = submit.hidden = wave.hidden = counter.hidden = true
      }
      function finish(sendNow) {
        if (!current() || recorder?.state !== 'recording') return
        sending = sendNow
        waiting('Распознаём речь…')
        cancel.focus({preventScroll:true})
        release()
      }
      async function recognize() {
        if (!current()) return
        const type = (recorder.mimeType || chunks[0]?.type || '').split(';')[0]
        const blob = new Blob(chunks, {type})
        if (!blob.size) return close('Запись пустая. Попробуйте ещё раз.', true)
        if (blob.size > 8 * 1024 * 1024) return close('Запись слишком большая. Запишите более короткий фрагмент.', true)
        try {
          uploadTimeout = setTimeout(() => close('Распознавание заняло слишком много времени. Попробуйте ещё раз.', true), 90000)
          const response = await fetch('/api/transcribe', {method:'POST', body:blob, signal})
          const result = await response.json()
          if (!current()) return
          if (!response.ok || !result.text?.trim()) return close(result.error || 'Не удалось расслышать речь. Повторите запись.', true)
          close()
          const prefix = field.value
          field.value = prefix + (prefix && !/\s$/.test(prefix) ? ' ' : '') + result.text.trim()
          field.dispatchEvent(new Event('input', {bubbles:true}))
          field.focus()
          field.setSelectionRange(field.value.length, field.value.length)
          field.scrollTop = field.scrollHeight
          if (sending && send && field.validity.valid) form.requestSubmit()
        } catch {
          close('Не удалось получить текст. Проверьте соединение и повторите запись.', true)
        }
      }
      locks.forEach(b => b.disabled = true)
      field.readOnly = true
      actions.hidden = true
      row.hidden = false
      waiting('Доступ к микрофону…')
      cancel.addEventListener('click', () => close('', true), {signal})
      cancel.focus({preventScroll:true})
      stop.addEventListener('click', () => finish(false), {signal})
      submit.addEventListener('click', () => finish(true), {signal})
      try {
        stream = await navigator.mediaDevices.getUserMedia({audio:true})
        if (!current()) return release()
        const mimeType = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t))
        recorder = new MediaRecorder(stream, mimeType ? {mimeType,audioBitsPerSecond:64000} : {})
        recorder.ondataavailable = e => { if (current() && e.data.size) chunks.push(e.data) }
        recorder.onstop = recognize
        recorder.onerror = () => close('Запись прервалась. Проверьте микрофон и повторите.', true)
        stream.getAudioTracks()[0].addEventListener('ended', () => close('Микрофон отключён. Повторите запись.', true), {signal})
        recorder.start()
        status.textContent = 'Идёт запись'
        status.className = 'voice-recording'
        stop.hidden = submit.hidden = wave.hidden = counter.hidden = false
        releaseMeter = meter(stream, wave)
        const start = performance.now()
        counter.textContent = '0:00'
        timer = setInterval(() => {
          const seconds = Math.floor((performance.now() - start) / 1000)
          counter.textContent = Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0')
          if (seconds >= 180) finish(false)
        }, 250)
      } catch (e) {
        close(e.name === 'NotAllowedError' ? 'Разрешите доступ к микрофону в настройках сайта и попробуйте снова.' :
          e.name === 'NotFoundError' ? 'Подключите микрофон и попробуйте снова.' :
          'Не удалось начать запись. Проверьте, доступен ли микрофон.', true)
      }
    }
  }
  window.UniVoice = {
    mount, busy: () => Boolean(active),
    cancel: container => { if (active && container.contains(active.form)) active.close() }
  }
})()
