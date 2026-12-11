(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
  const INK = '#161A1A'

  // Fit a canvas to its CSS box at device pixel ratio. Returns the 2D context and CSS size.
  function fit(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const r = canvas.getBoundingClientRect()
    const w = Math.max(1, Math.round(r.width))
    const h = Math.max(1, Math.round(r.height))
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr
      canvas.height = h * dpr
    }
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    return { ctx, w, h }
  }

  // Run a frame loop only while the element is on screen.
  function whileVisible(el, start, stop) {
    new IntersectionObserver(([e]) => (e.isIntersecting ? start() : stop()), { rootMargin: '100px' }).observe(el)
  }

  /* ---------- hero entrance and nav ---------- */
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add('is-ready')))
  const nav = document.querySelector('[data-nav]')
  const onNav = () => nav.toggleAttribute('data-scrolled', window.scrollY > 24)
  addEventListener('scroll', onNav, { passive: true })
  onNav()

  /* ---------- bedside sweep trace ---------- */
  // One heartbeat as a sum of gaussians: P wave, QRS complex, T wave.
  const g = (x, m, s) => Math.exp(-((x - m) ** 2) / (2 * s * s))
  const beat = (ph) =>
    0.1 * g(ph, 0.16, 0.03) - 0.12 * g(ph, 0.36, 0.012) + 1 * g(ph, 0.4, 0.013) - 0.28 * g(ph, 0.44, 0.012) + 0.22 * g(ph, 0.66, 0.05)

  function sweep(canvas, { color, width = 2.6, speed = 210, period = 1.05, amp = 0.36, base = 0.56, gap = 46, glow = null }) {
    let ys = []
    let head = 0
    let phase = 0
    let raf = 0
    let last = 0
    let size = fit(canvas)

    const reset = () => {
      size = fit(canvas)
      ys = new Array(size.w).fill(null)
      head = 0
      if (reduce) {
        // A still strip: the whole trace drawn once, nothing moving.
        for (let x = 0; x < size.w; x++) ys[x] = beat(((x / (speed * period)) % 1))
        draw(-1)
      }
    }
    const yOf = (v) => size.h * base - v * size.h * amp
    function draw(headX) {
      const { ctx, w, h } = size
      ctx.clearRect(0, 0, w, h)
      ctx.lineWidth = width
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.strokeStyle = color
      if (glow) { ctx.shadowColor = glow; ctx.shadowBlur = 8 }
      ctx.beginPath()
      let pen = false
      for (let x = 0; x < w; x++) {
        const inGap = headX >= 0 && ((x - headX + w) % w) > 0 && ((x - headX + w) % w) < gap
        if (ys[x] == null || inGap) { pen = false; continue }
        const y = yOf(ys[x])
        if (pen) ctx.lineTo(x, y)
        else { ctx.moveTo(x, y); pen = true }
      }
      ctx.stroke()
      ctx.shadowBlur = 0
      if (headX >= 0 && ys[headX] != null) {
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(headX, yOf(ys[headX]), width * 1.7, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    function frame(now) {
      const dt = Math.min(0.05, (now - (last || now)) / 1000)
      last = now
      const steps = Math.max(1, Math.round(speed * dt))
      for (let i = 0; i < steps; i++) {
        phase = (phase + 1 / (speed * period)) % 1
        ys[head] = beat(phase)
        head = (head + 1) % size.w
      }
      draw(head)
      raf = requestAnimationFrame(frame)
    }
    reset()
    addEventListener('resize', reset)
    if (!reduce) whileVisible(canvas, () => { if (!raf) { last = 0; raf = requestAnimationFrame(frame) } }, () => { cancelAnimationFrame(raf); raf = 0 })
  }

  const heroTrace = document.querySelector('[data-hero-trace]')
  if (heroTrace) sweep(heroTrace, { color: INK, width: 2.8, speed: 230, amp: 0.4, base: 0.6 })
  const seekerTrace = document.querySelector('[data-seeker-trace]')
  if (seekerTrace) sweep(seekerTrace, { color: 'rgba(255,255,255,0.75)', width: 2, speed: 150, period: 1.3, amp: 0.45, base: 0.7 })
  const closeTrace = document.querySelector('[data-close-trace]')
  if (closeTrace) sweep(closeTrace, { color: 'rgba(53,196,230,0.55)', width: 2, speed: 120, period: 1.6, amp: 0.16, base: 0.78, gap: 70 })

  /* ---------- the MAXING replay, scrubbed by scroll ---------- */
  const story = document.querySelector('[data-story]')
  if (story && window.MAXING) {
    const { t, p, r } = window.MAXING
    const stick = story.querySelector('[data-story-stick]')
    const clock = story.querySelector('[data-clock]')
    const priceEl = story.querySelector('[data-price]')
    const liqEl = story.querySelector('[data-liq]')
    const events = [...story.querySelectorAll('[data-event]')]
    const canvases = { p: story.querySelector('[data-chart="p"]'), r: story.querySelector('[data-chart="r"]') }
    const T0 = t[0]
    const T1 = t[t.length - 1]
    const HIGH_AT = 266
    const MED_AT = 62
    const pMax = Math.max(...p) * 1.15
    const rMax = Math.max(...r) * 1.15
    // The replay started at 17:52:14 UTC on 10 December 2026.
    const START = 17 * 3600 + 52 * 60 + 14

    const fmtClock = (sec) => {
      const s = Math.floor(START + sec)
      const hh = String(Math.floor(s / 3600)).padStart(2, '0')
      const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
      const ss = String(s % 60).padStart(2, '0')
      return `${hh}:${mm}:${ss} UTC`
    }
    const fmtPrice = (v) => '$' + v.toFixed(6)
    const fmtLiq = (v) => '$' + (v / 1000).toFixed(1) + 'K'
    const at = (arr, T) => {
      const i = clamp(Math.floor(T - T0), 0, arr.length - 2)
      const f = clamp(T - t[i], 0, 1)
      return arr[i] + (arr[i + 1] - arr[i]) * f
    }

    function drawChart(canvas, arr, max, T) {
      const { ctx, w, h } = fit(canvas)
      ctx.clearRect(0, 0, w, h)
      const padT = 52
      const padB = 14
      const x = (tt) => ((tt - T0) / (T1 - T0)) * w
      const y = (v) => padT + (1 - v / max) * (h - padT - padB)
      // Markers where the alarms fired.
      for (const [when, col] of [[MED_AT, '#D9A400'], [HIGH_AT, '#C8102E']]) {
        if (T >= when) {
          ctx.strokeStyle = col
          ctx.lineWidth = 2
          ctx.setLineDash([5, 5])
          ctx.beginPath()
          ctx.moveTo(x(when), 6)
          ctx.lineTo(x(when), h)
          ctx.stroke()
          ctx.setLineDash([])
        }
      }
      ctx.strokeStyle = INK
      ctx.lineWidth = 2.6
      ctx.lineJoin = 'round'
      ctx.beginPath()
      const end = clamp(T, T0, T1)
      for (let i = 0; i < t.length && t[i] <= end; i++) {
        const X = x(t[i])
        const Y = y(arr[i])
        i === 0 ? ctx.moveTo(X, Y) : ctx.lineTo(X, Y)
      }
      const hx = x(end)
      const hy = y(at(arr, end))
      ctx.lineTo(hx, hy)
      ctx.stroke()
      ctx.fillStyle = T >= HIGH_AT ? '#C8102E' : INK
      ctx.beginPath()
      ctx.arc(hx, hy, 5, 0, Math.PI * 2)
      ctx.fill()
    }

    let lastT = null
    function render() {
      const rect = story.getBoundingClientRect()
      const run = story.offsetHeight - innerHeight
      const prog = clamp(-rect.top / run)
      const T = reduce ? T1 : T0 + clamp((prog - 0.04) / 0.78) * (T1 - T0)
      const high = reduce ? prog > 0.7 : T >= HIGH_AT
      stick.classList.toggle('is-high', high)
      if (T === lastT) return
      lastT = T
      drawChart(canvases.p, p, pMax, T)
      drawChart(canvases.r, r, rMax, T)
      clock.textContent = fmtClock(T)
      priceEl.textContent = fmtPrice(at(p, T))
      liqEl.textContent = fmtLiq(at(r, T))
      for (const e of events) e.classList.toggle('is-on', T >= Number(e.dataset.event))
    }
    let queued = false
    const onScroll = () => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => { queued = false; render() })
    }
    addEventListener('scroll', onScroll, { passive: true })
    addEventListener('resize', () => { lastT = null; onScroll() })
    render()
  }

  /* ---------- hold-before-fire diagram ---------- */
  const holdCanvas = document.querySelector('[data-hold]')
  const holdState = document.querySelector('[data-hold-state]')
  if (holdCanvas) {
    // One loop is 15 real seconds. The limit is 50% of the pool; the delay is 15 s,
    // drawn here at three times speed, so it fills in 5 real seconds.
    const LOOP = 15
    const SIM = 3
    const LIMIT = 0.5
    const noise = (u) => 0.018 * Math.sin(u * 7.1) + 0.012 * Math.sin(u * 13.3 + 1)
    const ease = (a, b, k) => a + (b - a) * (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)
    const value = (u) => {
      if (u < 2.2) return 0.92 + noise(u)
      if (u < 2.6) return ease(0.92, 0.43, (u - 2.2) / 0.4) + noise(u)
      if (u < 3.8) return 0.43 + noise(u)
      if (u < 4.4) return ease(0.43, 0.9, (u - 3.8) / 0.6) + noise(u)
      if (u < 6.4) return 0.9 + noise(u)
      if (u < 7) return ease(0.9, 0.36, (u - 6.4) / 0.6) + noise(u)
      return 0.36 + noise(u) * 0.6
    }
    const BLIP = [2.45, 3.95]
    const HOLD_FROM = 6.85
    const FIRE_AT = HOLD_FROM + 15 / SIM

    let raf = 0
    let t0 = 0
    function paint(u) {
      const { ctx, w, h } = fit(holdCanvas)
      ctx.clearRect(0, 0, w, h)
      const padL = 18
      const padR = 18
      const top = 38
      const bot = h - 64
      const X = (uu) => padL + (uu / LOOP) * (w - padL - padR)
      const Y = (v) => top + (1 - v) * (bot - top)
      // Grid.
      ctx.strokeStyle = 'rgba(219,96,82,0.16)'
      ctx.lineWidth = 1
      for (let gx = padL; gx < w; gx += 24) { ctx.beginPath(); ctx.moveTo(gx, top - 10); ctx.lineTo(gx, bot); ctx.stroke() }
      for (let gy = top; gy <= bot; gy += 24) { ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(w - padR, gy); ctx.stroke() }
      // Limit.
      ctx.strokeStyle = '#C8102E'
      ctx.lineWidth = 2
      ctx.setLineDash([7, 6])
      ctx.beginPath(); ctx.moveTo(padL, Y(LIMIT)); ctx.lineTo(w - padR, Y(LIMIT)); ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = '#ff8a9a'
      ctx.font = '600 15px Barlow, sans-serif'
      ctx.textAlign = 'right'
      ctx.fillText('Limit: 50% of the pool gone', w - padR - 6, Y(LIMIT) - 10)
      ctx.textAlign = 'left'
      // Trace.
      const fired = u >= FIRE_AT
      ctx.strokeStyle = fired ? '#ff5a6e' : '#FFFCF8'
      ctx.lineWidth = 2.6
      ctx.lineJoin = 'round'
      ctx.beginPath()
      for (let uu = 0; uu <= u; uu += 0.02) {
        const xx = X(uu)
        const yy = Y(value(uu))
        uu === 0 ? ctx.moveTo(xx, yy) : ctx.lineTo(xx, yy)
      }
      ctx.stroke()
      ctx.fillStyle = ctx.strokeStyle
      ctx.beginPath(); ctx.arc(X(u), Y(value(u)), 5, 0, Math.PI * 2); ctx.fill()
      // Hold bars under the axis.
      const bar = (from, to, full, col, label) => {
        const x0 = X(from)
        const x1 = X(Math.min(u, to))
        if (u < from) return
        ctx.fillStyle = 'rgba(255,252,248,0.12)'
        ctx.fillRect(x0, bot + 18, X(from + full) - x0, 10)
        ctx.fillStyle = col
        ctx.fillRect(x0, bot + 18, Math.max(0, x1 - x0), 10)
        ctx.fillStyle = 'rgba(255,252,248,0.8)'
        ctx.font = '500 14px Barlow, sans-serif'
        ctx.fillText(label, x0, bot + 48)
      }
      const blipHeld = clamp(u - BLIP[0], 0, BLIP[1] - BLIP[0]) * SIM
      bar(BLIP[0], BLIP[1], 15 / SIM, '#FFC629', `Below for ${Math.round(blipHeld)} s of 15. No alarm.`)
      const held = clamp(u - HOLD_FROM, 0, 15 / SIM) * SIM
      bar(HOLD_FROM, FIRE_AT, 15 / SIM, fired ? '#C8102E' : '#F2E2B0', fired ? 'Held 15 s. HIGH alarm.' : `Holding: ${Math.round(held)} s of 15`)
      // State chip.
      let s = 'watch'
      if (fired) s = 'fire'
      else if (u >= HOLD_FROM) s = 'hold'
      else if (u >= BLIP[0] && u < BLIP[1] + 0.8) s = 'blip'
      if (holdState.dataset.s !== s) {
        holdState.dataset.s = s
        holdState.textContent = { watch: 'Watching', blip: 'Blip', hold: 'Holding', fire: '!!! Fired' }[s]
      }
    }
    function loop(now) {
      if (!t0) t0 = now
      paint(((now - t0) / 1000) % LOOP)
      raf = requestAnimationFrame(loop)
    }
    if (reduce) {
      paint(LOOP - 0.01)
      addEventListener('resize', () => paint(LOOP - 0.01))
    } else {
      whileVisible(holdCanvas, () => { if (!raf) { t0 = 0; raf = requestAnimationFrame(loop) } }, () => { cancelAnimationFrame(raf); raf = 0 })
    }
  }

  /* ---------- screens: vertical scroll pans the row sideways ---------- */
  const screens = document.querySelector('[data-screens]')
  const track = document.querySelector('[data-screens-track]')
  if (screens && track) {
    const wide = matchMedia('(min-width: 761px)')
    let queued = false
    const pan = () => {
      queued = false
      if (!wide.matches) { track.style.transform = ''; return }
      const run = screens.offsetHeight - innerHeight
      const prog = clamp(-screens.getBoundingClientRect().top / run)
      const travel = Math.max(0, track.scrollWidth - innerWidth)
      track.style.transform = `translate3d(${-prog * travel}px,0,0)`
    }
    addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(pan) } }, { passive: true })
    addEventListener('resize', pan)
    pan()
  }

  /* ---------- alarm tones (only ever on a click) ---------- */
  let playing = null
  const stopAll = () => {
    if (!playing) return
    playing.audio.pause()
    playing.btns.forEach((b) => b.removeAttribute('data-playing'))
    playing = null
  }
  document.querySelectorAll('[data-sound]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.sound
      const was = playing && playing.name === name
      stopAll()
      if (was) return
      const audio = new Audio(`/assets/sound/${name}.mp3`)
      const btns = [...document.querySelectorAll(`[data-sound="${name}"]`)]
      btns.forEach((b) => b.setAttribute('data-playing', ''))
      playing = { name, audio, btns }
      audio.addEventListener('ended', () => { if (playing && playing.audio === audio) stopAll() })
      audio.play().catch(stopAll)
    })
  })

  /* ---------- pause the flashing marks when the section is off screen ---------- */
  const alarms = document.querySelector('.alarms')
  if (alarms) new IntersectionObserver(([e]) => alarms.classList.toggle('is-offscreen', !e.isIntersecting)).observe(alarms)

  /* ---------- film: load YouTube only when asked ---------- */
  document.querySelectorAll('[data-video]').forEach((box) => {
    const btn = box.querySelector('button')
    const img = btn.querySelector('img')
    img.addEventListener('error', () => { img.src = `https://i.ytimg.com/vi/${box.dataset.video}/hqdefault.jpg` }, { once: true })
    btn.addEventListener('click', () => {
      stopAll()
      const f = document.createElement('iframe')
      f.src = `https://www.youtube-nocookie.com/embed/${box.dataset.video}?autoplay=1&rel=0`
      f.title = 'Telemetry demo film'
      f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'
      f.allowFullscreen = true
      box.replaceChildren(f)
    })
  })
})()
