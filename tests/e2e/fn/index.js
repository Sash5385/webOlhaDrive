// Лише для e2e: обгортка над functions/index.js для емулятора Cloud Functions (firebase.e2e.json →
// functions.source). node_modules тут — симлінк на functions/node_modules (створює tests/e2e/run.cjs),
// тож модулі ті самі, що й у справжніх функцій. Перед завантаженням функцій підміняємо:
// 1) FCM: замість реальної відправки пуш записується в БД (_e2e/push) — тест перевіряє заголовок/текст;
// 2) регіон тригерів RTDB → us-central1: емулятор не запускає тригери БД з іншим регіоном (europe-west1);
// 3) databaseURL → той самий namespace, що й у застосунку/тестів (емулятор за замовчуванням дає ns=<projectId>);
// 4) e2eRunSchedule?name=<функція> — ручний запуск функцій за розкладом (емулятор без Pub/Sub їх не запускає).
{
  const cfg = JSON.parse(process.env.FIREBASE_CONFIG || '{}')
  if (cfg.databaseURL) process.env.FIREBASE_CONFIG = JSON.stringify({ ...cfg, databaseURL: cfg.databaseURL.replace(/\?ns=.*$/, '?ns=demo-e2e-default-rtdb') })
  const req = require
  const { Messaging } = req('firebase-admin/messaging')
  const admin = req('firebase-admin')
  const dbTriggers = req('firebase-functions/v2/database')
  for (const k of ['onValueWritten', 'onValueCreated', 'onValueUpdated', 'onValueDeleted']) {
    const orig = dbTriggers[k]
    dbTriggers[k] = (opts, handler) => orig(typeof opts === 'string' ? opts : { ...opts, region: 'us-central1' }, handler)
  }
  const rec = (kind, msg) => admin.database().ref('_e2e/push').push({
    kind, to: msg?.token || (msg?.tokens || []).join(','),
    title: msg?.data?.title || msg?.notification?.title || '', body: msg?.data?.body || msg?.notification?.body || '', at: Date.now(),
  })
  Messaging.prototype.send = async function (msg) { await rec('send', msg); return 'e2e-msg' }
  Messaging.prototype.sendEachForMulticast = async function (msg) {
    await rec('multicast', msg)
    return { successCount: msg.tokens.length, failureCount: 0, responses: msg.tokens.map(() => ({ success: true, messageId: 'e2e-msg' })) }
  }
  Messaging.prototype.sendEach = async function (msgs) {
    for (const m of msgs) await rec('each', m)
    return { successCount: msgs.length, failureCount: 0, responses: msgs.map(() => ({ success: true, messageId: 'e2e-msg' })) }
  }
}
const fns = require('../../../functions/index.js')
const { onRequest } = require('firebase-functions/v2/https')
module.exports = {
  ...fns,
  e2eRunSchedule: onRequest({ region: 'us-central1' }, async (req, res) => {
    const f = fns[req.query.name]
    if (typeof f?.run !== 'function') { res.status(404).send('немає функції за розкладом: ' + req.query.name); return }
    try { await f.run({ scheduleTime: new Date().toISOString() }); res.send('ok') } catch (e) { res.status(500).send(String(e?.stack || e)) }
  }),
}
