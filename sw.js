// Работа без сети. Страница и список голоса — сначала из сети (чтобы приходили обновления), остальное — сначала из кэша.
// Каркас (страница, скрипты, стили, значки) кэшируется при установке; голос и музыка — по мере загрузки, лениво.
const CACHE = 'sistema-v2'

/** Каркас из index.html: файлы сборки с хешем в имени, манифест и значки. */
async function precache() {
  const cache = await caches.open(CACHE)
  const res = await fetch('./', { cache: 'no-cache' })
  if (!res.ok) return
  const html = await res.clone().text()
  await cache.put('./', res)
  const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?:|data:|#)/.test(u))
  await Promise.all(urls.map((u) => cache.add(new URL(u, self.registration.scope).href).catch(() => undefined)))
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().catch(() => undefined).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

// Страница сообщает, что она уже загрузила до появления воркера (шрифты, арт): положить это в кэш.
self.addEventListener('message', (event) => {
  const urls = event.data && event.data.type === 'cache' && Array.isArray(event.data.urls) ? event.data.urls : []
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(urls.map(async (u) => {
    if (new URL(u).origin !== self.location.origin || await cache.match(u)) return
    await cache.add(u).catch(() => undefined)
  }))))
})

/** Видео и звук элементы просят кусками (Range): из кэша отдаём нужный кусок с кодом 206, иначе Safari их не играет. */
async function ranged(request, res) {
  const m = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '')
  if (!m) return res
  const buf = await res.arrayBuffer()
  const start = m[1] ? Number(m[1]) : Math.max(0, buf.byteLength - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), buf.byteLength - 1) : buf.byteLength - 1
  if (start >= buf.byteLength) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${buf.byteLength}` } })
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      'content-type': res.headers.get('content-type') || 'application/octet-stream',
      'content-range': `bytes ${start}-${end}/${buf.byteLength}`,
      'content-length': String(end - start + 1),
      'accept-ranges': 'bytes',
    },
  })
}

const fresh = (url) => url.pathname.endsWith('/_index.json')

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (request.mode === 'navigate' || fresh(url)) {
    const key = request.mode === 'navigate' ? './' : request
    event.respondWith(
      fetch(request)
        .then((res) => { if (res.ok) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(key, copy)) } return res })
        .catch(() => caches.match(key).then((r) => r || Response.error())),
    )
    return
  }

  // Кусок файла: целый файл берётся из кэша (или из сети и кладётся в кэш), отдаётся нужный кусок.
  const range = request.headers.has('range')
  const plain = range ? new Request(request.url) : request
  event.respondWith(
    caches.match(plain).then((hit) => hit || fetch(plain).then((res) => {
      if (res.ok && res.status === 200) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(plain, copy)) }
      return res
    })).then((res) => (range && res.status === 200 ? ranged(request, res) : res)),
  )
})
