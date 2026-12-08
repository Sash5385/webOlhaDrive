// Аудит продової БД (ЛИШЕ ЧИТАННЯ): чи лишились записи застарілих типів block / vip-slot,
// для яких прибрано вікна в адмінці. Виводить тільки кількості й дати — без імен і телефонів.
// Запуск: Actions → «Audit legacy bookings» (сервісний ключ з секретів).
const admin = require('../functions/node_modules/firebase-admin')
admin.initializeApp({ databaseURL: 'https://olhadrive-booking-default-rtdb.europe-west1.firebasedatabase.app' })
;(async () => {
  const snap = await admin.database().ref('bookings').get()
  const counts = {}; const dates = {}
  let total = 0
  snap.forEach(user => {
    user.forEach(b => {
      const v = b.val() || {}; total++
      const t = v.type || '(звичайний)'
      counts[t] = (counts[t] || 0) + 1
      if (t === 'block' || t === 'vip-slot') (dates[t] = dates[t] || []).push(v.date || '?')
    })
  })
  console.log('Записів усього:', total)
  console.log('За типом:', counts)
  for (const [t, ds] of Object.entries(dates)) console.log(`${t}: ${ds.length}, дати: ${[...new Set(ds)].sort().join(', ')}`)
  if (!dates.block && !dates['vip-slot']) console.log('✓ Записів block / vip-slot немає — видалені вікна справді недосяжні')
  process.exit(0)
})().catch(e => { console.error(e.message); process.exit(1) })
