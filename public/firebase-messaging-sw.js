importScripts('https://www.gstatic.com/firebasejs/12.13.0/firebase-app-compat.js')
importScripts('https://www.gstatic.com/firebasejs/12.13.0/firebase-messaging-compat.js')

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', () => self.clients.claim())

firebase.initializeApp({
  apiKey: "AIzaSyCkkR95_vT4sYJBxwPeDT4bfkO-E7PVXe0",
  authDomain: "olhadrive-booking.firebaseapp.com",
  databaseURL: "https://olhadrive-booking-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "olhadrive-booking",
  storageBucket: "olhadrive-booking.firebasestorage.app",
  messagingSenderId: "956727837484",
  appId: "1:956727837484:web:3ca5f08dbeaa6368b02289"
})

const messaging = firebase.messaging()

messaging.onBackgroundMessage((payload) => {
  // Data-only push (без top-level/webpush "notification") — інакше браузер
  // додатково показав би те саме сповіщення сам, і виходив дубль.
  const title = payload.data?.title || 'OlhaDrive'
  const isAlarm = payload.data?.alarm === '1'
  const options = {
    body: payload.data?.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    // Унікальний tag: зі сталим 'admin' друге сповіщення тихо заміняло перше
    tag: payload.data?.tag || ('admin-' + Date.now()),
    data: payload.data || {},
    requireInteraction: isAlarm,
    vibrate: isAlarm ? [400, 200, 400, 200, 400, 200, 400] : undefined,
  }
  // return: SDK чекає на проміс; Safari (iOS) вимагає показати сповіщення до кінця події push.
  return self.registration.showNotification(title, options)
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const data = e.notification.data || {}
  const target = data.url || 'https://admin.olhadrive.kiev.ua'
  const fullUrl = target.startsWith('http') ? target : ('https://admin.olhadrive.kiev.ua' + target)
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith('https://admin.olhadrive.kiev.ua') && 'focus' in c) {
          // navigate() тут не працює: сторінкою керує інший воркер (sw.js). Перехід робить сам застосунок (App.jsx)
          c.postMessage({ type: 'push-nav', url: fullUrl })
          return c.focus()
        }
      }
      if (clients.openWindow) return clients.openWindow(fullUrl)
    })
  )
})
