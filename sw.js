const CACHE_NAME = 'staydesk-inspection-v38'
/** 누른 알림이 열 곳을 앱에 넘기는 자리 — src/push/push-open.ts와 이름이 같아야 한다 */
const OPEN_CACHE = 'staydesk-push-open'
/** 받은 글꼴 조각을 두는 자리 — 앱이 새로 나와도 지우지 않는다(다시 받지 않게) */
const FONT_CACHE = 'staydesk-font-1'
const APP_ROOT = self.registration.scope
const OPEN_KEY = new URL('__push-open', APP_ROOT).href
const APP_SHELL = ['', 'index.html', 'manifest.webmanifest', 'inspection-icon.svg', 'inspection-icon-180.png', 'inspection-icon-192.png', 'inspection-badge-96.png', 'inspection-icon-512.png', 'inspection-icon-maskable-512.png'].map((path) => new URL(path, APP_ROOT).href)

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)))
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
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        // 정상 응답만 담아 둔다 — 오류 응답(404·500)을 담으면 연결이 없을 때 그것이 앱 대신 열린다
        // 알림에서 연 주소(?open=)는 알림마다 달라 담지 않는다
        if (response.ok && response.type === 'basic' && !url.searchParams.has('open')) {
          const copy = response.clone()
          caches.open(CACHE_NAME)
            .then((cache) => cache.put(event.request, copy))
            .catch((error) => console.warn('[inspection-sw] 받은 파일을 담아 두지 못했습니다:', error && error.name))
        }
        return response
      })
      .catch(() =>
        caches.match(event.request).then((response) => response || caches.match(new URL('index.html', APP_ROOT).href))
      )
  )
})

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

const warn = (what, error) => console.warn(`[inspection-sw] ${what}:`, error && error.name)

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
  event.waitUntil(self.registration.showNotification(title, { body, ...(tag ? { tag } : {}), icon, badge, data: { open } }))
})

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
