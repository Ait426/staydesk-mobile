const CACHE_NAME = 'staydesk-inspection-v43'
/** 누른 알림이 열 곳을 앱에 넘기는 자리 — src/push/push-open.ts와 이름이 같아야 한다 */
const OPEN_CACHE = 'staydesk-push-open'
/** 받은 글꼴 조각을 두는 자리 — 앱이 새로 나와도 지우지 않는다(다시 받지 않게) */
const FONT_CACHE = 'staydesk-font-1'
const APP_ROOT = self.registration.scope
const OPEN_KEY = new URL('__push-open', APP_ROOT).href
const APP_INDEX = new URL('index.html', APP_ROOT).href
const APP_SHELL = ['manifest.webmanifest', 'inspection-icon.svg', 'inspection-icon-180.png', 'inspection-icon-192.png', 'inspection-badge-96.png', 'inspection-icon-512.png', 'inspection-icon-maskable-512.png'].map((path) => new URL(path, APP_ROOT).href)
/** 앱을 열 때 연결을 기다리는 시간 — 와이파이가 답하지 않으면 담아 둔 앱을 연다 */
const OPEN_WAIT_MS = 3000
/** 새 판을 받는 시간 — 답이 없는 설치가 남아 있으면 그 뒤의 새 버전 확인도 함께 멈춘다. 넘기면 이번 설치를 그만두고 다음에 다시 받는다 */
const INSTALL_WAIT_MS = 120_000
/** 휴대폰의 저장 자리를 기다리는 시간 — 답하지 않으면 담아 둔 것이 없는 것으로 보고 연결에서 받는다 */
const STORE_WAIT_MS = 3000

const warn = (what, error) => console.warn(`[inspection-sw] ${what}:`, error && error.name)
const inTime = (work) => Promise.race([work, new Promise((resolve) => setTimeout(resolve, STORE_WAIT_MS))])
/** 이 판이 담아 둔 것 / 담아 두기. 휴대폰의 저장 자리가 고장 나거나 답하지 않아도 연결에서 받은 것으로 열리게, 오류를 던지지 않고 오래 기다리지도 않는다 */
const readKept = (request) => caches.match(request, { cacheName: CACHE_NAME }).catch((error) => warn('담아 둔 파일을 읽지 못했습니다', error))
const findKept = (request) => inTime(readKept(request))
const keep = (request, response) => inTime(caches.open(CACHE_NAME).then((cache) => cache.put(request, response)).catch((error) => warn('받은 파일을 담아 두지 못했습니다', error)))

/** index.html이 부르는 화면 파일(JS·CSS). 이름이 내용마다 달라 index.html과 짝이 맞아야 앱이 열린다 */
function appFiles(html) {
  const paths = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((found) => new URL(found[1], APP_ROOT).href)
  return [...new Set(paths)]
}

/** 영수증 스캔 작업 파일. index.html에는 없고 화면 JS 안에 이름이 적혀 있다(배포 스크립트도 이것을 검사한다) */
async function scanFiles(cache, files) {
  const scripts = await Promise.all(files.filter((file) => file.endsWith('.js')).map(async (file) => (await cache.match(file)).text()))
  return scripts.flatMap((script) => (script.match(/[\w./-]*assets\/scan-worker-[\w-]+\.js/) || []).map((path) => new URL(path, APP_ROOT).href))
}

/**
 * 앱을 한 짝(index.html과 그것이 부르는 파일)으로 담는다.
 * ★하나라도 받지 못하면 설치가 실패하고 옛 판이 옛 짝과 함께 그대로 남는다. index.html은 맨 나중에 담는다.
 * ★index.html은 'reload'로 받는다 — 브라우저가 잠깐 갖고 있던 옛 것을 읽으면 이미 지워진 옛 JS를 찾는다.
 */
async function keepApp() {
  const index = await fetch(APP_INDEX, { cache: 'reload' })
  const files = index.ok ? appFiles(await index.clone().text()) : []
  if (!files.some((file) => file.endsWith('.js'))) throw new Error('index.html을 받지 못했습니다')
  const cache = await caches.open(CACHE_NAME)
  await cache.addAll([...APP_SHELL, ...files])
  await cache.addAll(await scanFiles(cache, files))
  await cache.put(APP_INDEX, index)
}

self.addEventListener('install', (event) => {
  event.waitUntil(new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error('새 판을 받는 데 너무 오래 걸립니다')), INSTALL_WAIT_MS)
    keepApp().then(resolve, reject)
  }))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => ![CACHE_NAME, OPEN_CACHE, FONT_CACHE].includes(key)).map((key) => caches.delete(key))))
  )
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/v1/')) return
  if (url.pathname.endsWith('.woff2')) {
    event.respondWith(serveFont(event.request))
    return
  }
  if (event.request.mode === 'navigate') event.respondWith(serveApp(event.request))
  else event.respondWith(serveFile(event.request, url))
})

/**
 * 앱 화면을 연다(알림에서 연 ?open= 주소도 같다). 연결을 3초만 기다리고, 안 되면 담아 둔 짝을 준다.
 *
 * ★담아 둔 것을 늘 먼저 주지 않는 까닭: 배포 직후 sw.js만 새것이고 index.html은 옛것을 받아 설치하는 일이 있는데,
 *   그러면 다음 배포까지 옛 앱에 머문다. 연결에서 받은 것을 먼저 보면 다음에 열 때 저절로 새 앱이 된다.
 * ★받은 index.html은 그것이 부르는 JS·CSS까지 손에 들어온 뒤에만 준다. 못 받으면 담아 둔 짝을 준다.
 *   index.html 자체는 담지 않는다 — 담아 둔 짝은 설치할 때만 바뀐다(새 판으로 바꾸는 일은 src/app-update.ts).
 */
async function serveApp(request) {
  const fresh = freshApp(request)
  let timer
  const late = new Promise((resolve) => { timer = setTimeout(resolve, OPEN_WAIT_MS) })
  const first = await Promise.race([fresh.catch((error) => warn('앱을 새로 받지 못했습니다', error)), late])
  clearTimeout(timer)
  if (first) return first
  // 담아 둔 것이 없으면(휴대폰이 비웠을 때) 끝까지 기다린다. 연결도 안 되면 저장 자리가 늦게라도 답하기를 기다린다
  return (await findKept(APP_INDEX)) || fresh.catch(() => readKept(APP_INDEX))
}

async function freshApp(request) {
  const response = await fetch(request)
  if (!response.ok) return response
  await Promise.all(appFiles(await response.clone().text()).map(async (file) => {
    if (await findKept(file)) return
    const got = await fetch(file)
    if (!got.ok) throw new Error('화면 파일이 없습니다')
    // 반쯤 오다 끊기면 여기서 오류가 난다 — keep은 오류를 던지지 않아, 보지 않으면 JS 없이 새 index.html만 나간다
    await got.clone().arrayBuffer()
    await keep(file, got)
  }))
  return response
}

/** 화면이 부르는 파일. assets/는 이름이 내용마다 달라 담아 둔 것이 있으면 그것을 준다 */
async function serveFile(request, url) {
  const old = await findKept(request)
  if (old && url.href.startsWith(new URL('assets/', APP_ROOT).href)) return old
  try {
    const response = await fetch(request)
    // 정상 응답만 담아 둔다 — 오류 응답(404·500)을 담으면 연결이 없을 때 그것이 나온다. 첫 화면은 설치할 때만 담는다
    if (response.ok && response.type === 'basic' && ![APP_ROOT, APP_INDEX].includes(url.origin + url.pathname)) void keep(request, response.clone())
    return response
  } catch (error) {
    warn('파일을 받지 못했습니다', error)
    // ★여기서 index.html을 주지 않는다 — JS 자리에 HTML이 가면 빈 화면이 된다
    return old || (await readKept(request)) || Response.error()
  }
}

/** 글꼴은 파일 이름이 내용마다 달라 바뀌지 않는다 — 받아 둔 것이 있으면 그것을, 없으면 받아서 담아 둔다 */
async function serveFont(request) {
  const kept = await caches.match(request)
  if (kept) return kept
  const response = await fetch(request)
  if (response.ok && response.type === 'basic') {
    const copy = response.clone()
    caches.open(FONT_CACHE)
      .then((cache) => cache.put(request, copy))
      .catch((error) => console.warn('[inspection-sw] 받은 글꼴을 담아 두지 못했습니다:', error && error.name))
  }
  return response
}

// ── 휴대폰 알림 ─────────────────────────────────────────────────

/** 받은 알림을 읽는다. ★읽지 못해도 반드시 한 장 띄운다 — 조용히 넘기면 휴대폰이 구독을 끊는다 */
function readPush(event) {
  let raw = null
  try {
    raw = event.data ? event.data.json() : null
  } catch (error) {
    warn('알림을 읽지 못해 짧은 글로 띄웁니다', error)
  }
  const message = raw && typeof raw === 'object' ? raw : {}
  const text = (value) => (typeof value === 'string' ? value : '')
  return {
    title: text(message.title) || '스테이데스크',
    body: message.title || message.body ? text(message.body) : '새 알림이 있어요',
    tag: text(message.tag),
    open: text(message.open) || 'home'
  }
}

self.addEventListener('push', (event) => {
  const { title, body, tag, open } = readPush(event)
  const icon = new URL('inspection-icon-192.png', APP_ROOT).href
  // 안드로이드 위쪽 줄의 작은 아이콘은 색을 버리고 모양만 쓴다 — 네모 바탕이 있는 앱 아이콘을 주면 흰 네모로 보인다
  const badge = new URL('inspection-badge-96.png', APP_ROOT).href
  // renotify — 같은 글에 또 온 알림도 소리를 낸다. 빼면 앞의 것이 소리 없이 바뀌기만 한다(이름표 없이 주면 오류)
  // silent — 앱 화면이 효과음을 냈으면 휴대폰 알림음은 내지 않는다(겹쳐 들리지 않게)
  event.waitUntil(ringShown().then((rang) => self.registration.showNotification(title, {
    body, ...(tag ? { tag, renotify: true } : {}), ...(rang ? { silent: true } : {}), icon, badge, data: { open }
  })))
})

/** 화면이 효과음을 시작할 때까지 주는 시간 / 그 답을 기다리는 시간. 답이 늦은 화면이 뒤늦게 울려 겹치지 않게 앞의 것이 더 짧다 */
const RING_START_MS = 600
const RING_WAIT_MS = 1000

/** 앱을 보고 있으면 그 화면에 효과음을 부탁한다(src/push/push-sound.ts). 정말 울렸을 때만 true — 아니면 휴대폰 알림음이 난다 */
async function ringShown() {
  try {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const shown = windows.find((client) => client.url.startsWith(APP_ROOT) && client.visibilityState === 'visible')
    if (!shown) return false
    const { port1, port2 } = new MessageChannel()
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), RING_WAIT_MS)
      port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data === true) }
      shown.postMessage({ type: 'staydesk-ring', by: Date.now() + RING_START_MS }, [port2])
    })
  } catch (error) {
    warn('보고 있는 화면에 효과음을 부탁하지 못했습니다', error)
    return false
  }
}

/** 열 곳을 잠깐 적어 둔다 — 아이폰은 꺼진 앱을 알림으로 열 때 주소를 주지 않고 첫 화면만 여는 일이 있다 */
async function leaveOpen(open, at) {
  try {
    await (await caches.open(OPEN_CACHE)).put(OPEN_KEY, new Response(JSON.stringify({ open, at }), { headers: { 'content-type': 'application/json' } }))
  } catch (error) {
    warn('열 곳을 적어 두지 못했습니다', error)
  }
}

async function openFromNotification(open) {
  const at = Date.now()
  await leaveOpen(open, at)
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const shown = windows.find((client) => client.url.startsWith(APP_ROOT))
  if (shown) {
    try {
      const focused = await shown.focus()
      ;(focused || shown).postMessage({ type: 'staydesk-open', open, at })
      return
    } catch (error) {
      warn('열린 창을 앞으로 가져오지 못해 새로 엽니다', error)
    }
  }
  await self.clients.openWindow(`${APP_ROOT}?open=${encodeURIComponent(open)}`)
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data
  event.waitUntil(openFromNotification(data && typeof data.open === 'string' ? data.open : 'home'))
})

// 휴대폰이 구독을 바꿨다 — 다시 구독만 해 둔다. 로그인 토큰이 없어 서버에는 앱이 다음에 열릴 때 알린다(push-client의 sync)
self.addEventListener('pushsubscriptionchange', (event) => {
  const options = event.oldSubscription && event.oldSubscription.options
  if (event.newSubscription || !options || !options.applicationServerKey) return
  event.waitUntil(
    self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey })
      .catch((error) => warn('다시 구독하지 못했습니다', error))
  )
})
