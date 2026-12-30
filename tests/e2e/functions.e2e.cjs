// E2E Cloud Functions: емулятор RTDB + Functions (справжні functions/index.js через обгортку tests/e2e/fn).
// Пуші не відправляються — обгортка пише їх у _e2e/push. Учень пише в БД із ?auth= (правила діють).
// Запуск: npm run test:e2e (після сценаріїв адмінки). Один сценарій: E2E_ONLY="<частина назви>".
const L = require('./lib.cjs')
const { restoreRangeUpdates } = require('../../functions/slotRules') // ті самі правила, що й у клієнта (utils/slotRules.js)

const fail = []
const check = (ok, msg) => { console.log((ok ? '  ✓ ' : '  ✗ ') + msg); if (!ok) fail.push(msg) }
const STU2 = 'stu-2'
const pushes = async () => Object.values((await L.read('_e2e/push')) || {})
const waitPush = re => L.waitDb('_e2e/push', v => Object.values(v || {}).some(x => re.test(x.title)), { timeout: 15000 })
  .then(v => Object.values(v || {}).find(x => re.test(x.title)) || null)
// Сід: базові дані + токени пристроїв (інакше pushAdmin/pushStudent нічого не відправляють)
async function seedFn() {
  await L.seed()
  await L.put('admin/fcmTokens', { dev1: 'tok-admin' })
  await L.put(`users/${L.STUDENT}/fcmTokens`, { d1: 'tok-stu1' })
  await L.put(`users/${STU2}`, { profile: { name: 'Ганна Друга', phone: '+380509998877', studentType: 'private', createdAt: Date.now() }, fcmTokens: { d1: 'tok-stu2' } })
}
// Підтверджений урок, який функція вже обробила (слот заблоковано за учнем); пуші сіду прибираємо
async function seedConfirmed(date, time, id = 'bk-1') {
  await L.put(`timeslots/${date}/slot${time.replace(':', '')}`, { time, available: true })
  await L.put(`bookings/${L.STUDENT}/${id}`, { id, date, time, durationHours: 1, price: 600, serviceId: 'svc1', serviceName: 'Урок водіння', serviceType: 'private', status: 'confirmed', studentName: 'Петро Учень', phone: '+380671112233', createdAt: Date.now() })
  await L.waitDb(`timeslots/${date}/slot${time.replace(':', '')}`, v => v?.bookedBy === L.STUDENT, { timeout: 15000 })
  await waitPush(/Новий запис/)
  await L.put('_e2e/push', null)
}
// Скасування учнем — як cancelBooking у клієнті: атомарно запис + слот; якщо правила відхилили — лише запис
async function studentCancel(date, time, id = 'bk-1') {
  const bp = `bookings/${L.STUDENT}/${id}`, base = { [`${bp}/status`]: 'cancelled', [`${bp}/cancelledAt`]: Date.now(), [`${bp}/cancelledBy`]: 'student' }
  const [h, m] = time.split(':').map(Number)
  const full = await L.patchAs(L.STUDENT, { ...base, ...restoreRangeUpdates((await L.read(`timeslots/${date}`)) || {}, `timeslots/${date}/`, h * 60 + m, 60) })
  if (full === 200) return 'full'
  const only = await L.patchAs(L.STUDENT, base)
  return only === 200 ? 'fallback' : `error ${only}`
}
// Ручний запуск функції за розкладом (через тестову обгортку tests/e2e/fn)
async function runSchedule(name) {
  const r = await fetch(`http://127.0.0.1:5001/demo-e2e/us-central1/e2eRunSchedule?name=${name}`)
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)
}
// Дата/час за Києвом через min хвилин (точно до хвилини)
function kyivInMin(min) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(Date.now() + min * 60e3).map(x => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` }
}
const kyivHourNow = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hour12: false }).format(new Date())) % 24
// Дата/година за Києвом через h годин (повна година, як слоти)
function kyivIn(h) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false })
    .formatToParts(Date.now() + h * 3600e3).map(x => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:00` }
}

const scenarios = {
  async 'новий запис учня: слот за учнем, пуш адміну, ціна з сервера'() {
    await seedFn(); const d = L.dayPlus(3)
    await L.put(`timeslots/${d}/slot1000`, { time: '10:00', available: true })
    const st = await L.patchAs(L.STUDENT, { [`bookings/${L.STUDENT}/bkN`]: { id: 'bkN', date: d, time: '10:00', durationHours: 1, price: 1, serviceId: 'svc1', serviceName: 'Урок водіння', serviceType: 'private', status: 'pending', studentName: 'Петро Учень', phone: '+380671112233', createdAt: Date.now() } })
    check(st === 200, `учень створив запис (HTTP ${st})`)
    const slot = await L.waitDb(`timeslots/${d}/slot1000`, v => v?.bookedBy === L.STUDENT, { timeout: 15000 })
    check(slot?.available === false && slot?.bookedBy === L.STUDENT, 'слот 10:00 зайнято за учнем (bookedBy)')
    const push = await waitPush(/Новий запис/)
    check(push?.to === 'tok-admin' && /Петро Учень/.test(push?.body) && push?.body.includes(`${d} о 10:00`), 'пуш адміну «📋 Новий запис» з іменем і часом')
    const b = await L.waitDb(`bookings/${L.STUDENT}/bkN`, v => v?.price !== 1, { timeout: 15000 })
    check(b?.price === 600 && b?.priceClientSent === 1, `ціну виправлено на сервері (1 → ${b?.price})`)
  },

  async 'учень скасовує урок, перенесений адміном: слот звільняє функція'() {
    await seedFn(); const d = L.dayPlus(3)
    await seedConfirmed(d, '14:00')
    // адмін переніс урок старим шляхом — слот зайнятий, але без власника (bookedBy)
    await L.put(`timeslots/${d}/slot1400`, { time: '14:00', available: false, bookingStart: true })
    const how = await studentCancel(d, '14:00')
    check(how === 'fallback', `атомарне скасування відхилено правилами → лише запис (${how})`)
    const slot = await L.waitDb(`timeslots/${d}/slot1400`, v => v && v.available !== false, { timeout: 15000 })
    check(slot?.available === true, 'слот 14:00 звільнено функцією')
    const push = await waitPush(/скасовано|скасування/i)
    check(push?.title === '❌ Урок скасовано' && /Петро Учень/.test(push?.body), `пуш адміну «❌ Урок скасовано» (${push?.title})`)
  },

  async 'пізнє скасування (менше 24 год): окремий заголовок'() {
    await seedFn(); const { date, time } = kyivIn(3)
    await seedConfirmed(date, time)
    const how = await studentCancel(date, time)
    check(how === 'full', `учень скасував (${how})`)
    const push = await waitPush(/скасовано|скасування/i)
    check(push?.title === '⚠️ Пізнє скасування', `заголовок «⚠️ Пізнє скасування» (${push?.title})`)
    check(/· за [23] год(\n|$)/.test(push?.body || ''), `у тексті «за N год» (${push?.body})`)
    // сайт так пізно скасувати не дає (межа 24 год за замовчуванням) — сервер позначає обхід правил
    check(/В обхід правил/.test(push?.body || ''), `рядок «в обхід правил» (${push?.body})`)
  },

  async 'черга, ручний режим: після скасування — запрошення наступному'() {
    await seedFn(); const d = L.dayPlus(4), key = `${d}_11:00`
    await L.put('admin_settings/queueAutoFifo', false)
    await seedConfirmed(d, '11:00')
    await L.put(`queue/${key}/entries/${STU2}`, { status: 'waiting', addedAt: Date.now(), name: 'Ганна Друга' })
    await studentCancel(d, '11:00')
    const e = await L.waitDb(`queue/${key}/entries/${STU2}`, v => v?.status === 'offered', { timeout: 15000 })
    check(e?.status === 'offered', 'наступному в черзі — статус offered')
    const slot = await L.waitDb(`timeslots/${d}/slot1100`, v => !!v?.offeredTo?.[STU2], { timeout: 15000 })
    check(slot?.offeredTo?.[STU2]?.until > Date.now(), 'слот зарезервовано за ним (offeredTo, до 30 хв)')
    const offer = await L.waitDb(`users/${STU2}/queueOffers/${key}`, v => !!v, { timeout: 15000 })
    check(offer?.date === d && offer?.time === '11:00', 'учневі записано queueOffers (in-app запрошення)')
    const toStu = await waitPush(/зарезервовано для вас/)
    check(toStu?.to === 'tok-stu2', 'пуш учню «🎉 Слот зарезервовано для вас!»')
    const toAdm = await waitPush(/запропоновано з черги/)
    check(toAdm?.to === 'tok-admin', 'пуш адміну «⏳ Слот запропоновано з черги»')
  },

  async 'черга, автозапис (FIFO): після скасування — запис наступного'() {
    await seedFn(); const d = L.dayPlus(4), key = `${d}_15:00`
    await seedConfirmed(d, '15:00')
    await L.put(`queue/${key}/entries/${STU2}`, { status: 'waiting', addedAt: Date.now(), name: 'Ганна Друга', studentType: 'private' })
    await studentCancel(d, '15:00')
    const e = await L.waitDb(`queue/${key}/entries/${STU2}`, v => v?.status === 'booked', { timeout: 15000 })
    check(e?.status === 'booked', 'запис у черзі — booked')
    const list = Object.values((await L.read(`bookings/${STU2}`)) || {})
    const b = list.find(x => x.date === d && x.time === '15:00')
    check(list.length === 1 && b?.createdBy === 'queue_auto' && b?.status === 'pending', 'створено 1 запис учню з черги (queue_auto, pending)')
    check(b?.price === 600, `ціна за послугою (${b?.price})`)
    const slot = await L.read(`timeslots/${d}/slot1500`)
    check(slot?.available === false && slot?.bookedBy === STU2, 'слот 15:00 тепер за новим учнем')
    check(!!(await waitPush(/Вас записано з черги/)), 'пуш учню «🎉 Вас записано з черги!»')
    check(!!(await waitPush(/Автозапис з черги/)), 'пуш адміну «📋 Автозапис з черги»')
  },

  async 'нагадування за 2 год: один пуш, повторний запуск не дублює'() {
    await seedFn(); const { date, time } = kyivInMin(110) // вікно функції — 1 год 45 хв…2 год до уроку
    await seedConfirmed(date, time, 'bk-r2')
    const c = kyivInMin(115); await seedConfirmed(c.date, c.time, 'bk-r2c')
    await L.put(`bookings/${L.STUDENT}/bk-r2c/status`, 'cancelled') // скасований — без нагадування
    await L.put('_e2e/push', null)
    await runSchedule('sendLessonReminders')
    const all = (await pushes()).filter(x => /Урок через 2 години/.test(x.title))
    check(all.length === 1 && all[0].to === 'tok-stu1' && all[0].body.startsWith(`о ${time}`), `рівно 1 пуш «⏰ Урок через 2 години» (є ${all.length}), скасований урок пропущено`)
    check((await L.read(`sentReminders/${L.STUDENT}/bk-r2/r2`)) === true, 'позначено sentReminders…/r2')
    await runSchedule('sendLessonReminders')
    check((await pushes()).filter(x => /Урок через 2 години/.test(x.title)).length === 1, 'повторний запуск не дублює нагадування')
  },

  async 'нагадування за 24 год: з урахуванням тихих годин'() {
    await seedFn(); const { date, time } = kyivInMin(23 * 60 + 30)
    await seedConfirmed(date, time, 'bk-r24')
    await runSchedule('sendLessonReminders')
    const quiet = kyivHourNow() >= 23 || kyivHourNow() < 6
    const sent = (await pushes()).filter(x => /Нагадування про урок/.test(x.title))
    if (quiet) check(sent.length === 0, 'тихі години (23:00–06:00 за Києвом) — нагадування за добу не надіслано')
    else check(sent.length === 1 && sent[0].body.startsWith(`Завтра о ${time}`), `пуш «🚗 Нагадування про урок» (є ${sent.length})`)
  },

  async 'черга: запрошення прострочено → наступному (каскад)'() {
    await seedFn(); const d = L.dayPlus(5), key = `${d}_12:00`
    await L.put('admin_settings/queueAutoFifo', false)
    await L.put('users/stu-3', { profile: { name: 'Олег Третій', phone: '+380631112233', studentType: 'private', createdAt: Date.now() }, fcmTokens: { d1: 'tok-stu3' } })
    // слот вільний, запрошення stu-2 сплило 1 хв тому; stu-3 чекає наступним
    await L.put(`timeslots/${d}/slot1200`, { time: '12:00', available: true, offeredTo: { [STU2]: { until: Date.now() - 60e3 } } })
    await L.put(`queue/${key}/entries`, { [STU2]: { status: 'offered', addedAt: 1, name: 'Ганна Друга' }, 'stu-3': { status: 'waiting', addedAt: 2, name: 'Олег Третій' } })
    await L.put('_e2e/push', null)
    await runSchedule('cascadeQueueInvites')
    const e = await L.waitDb(`queue/${key}/entries/stu-3`, v => v?.status === 'offered', { timeout: 15000 })
    check(e?.status === 'offered', 'наступний у черзі (stu-3) отримав запрошення')
    const slot = await L.waitDb(`timeslots/${d}/slot1200`, v => !!v?.offeredTo?.['stu-3'], { timeout: 15000 })
    check(!!slot?.offeredTo?.[STU2] && slot?.offeredTo?.['stu-3']?.until > Date.now(), 'резерв першого лишився, другому — новий на 30 хв')
    const p = await waitPush(/зарезервовано для вас/)
    check(p?.to === 'tok-stu3', 'пуш «🎉 Слот зарезервовано для вас!» — саме stu-3')
  },

  async 'перенос адміном кілька разів поспіль: один пуш, «було» — початковий час'() {
    await seedFn(); const d = L.dayPlus(6), q = `rescheduleQueue/${L.STUDENT}/bk-1`
    await seedConfirmed(d, '10:00')
    await L.put(`bookings/${L.STUDENT}/bk-1/time`, '14:00') // «не дотягнув»
    await L.waitDb(q, v => /о 14:00/.test(v?.body || ''), { timeout: 15000 })
    await L.put(`bookings/${L.STUDENT}/bk-1/time`, '15:00') // поправив
    const e = await L.waitDb(q, v => /о 15:00/.test(v?.body || ''), { timeout: 15000 })
    const dUa = new Date(`${d}T12:00:00Z`).toLocaleDateString('uk', { day: 'numeric', month: 'long', weekday: 'short', timeZone: 'Europe/Kyiv' })
    check(e?.body === `Новий час: ${dUa} о 15:00 (було ${dUa} о 10:00)`, `у черзі один пуш з «було» = початковий час (${e?.body})`)
    await L.put(`${q}/sendAfter`, Date.now() - 1000) // не чекаємо хвилину
    await runSchedule('flushRescheduleQueue')
    const sent = (await pushes()).filter(x => /Урок перенесено/.test(x.title))
    check(sent.length === 1 && sent[0].to === 'tok-stu1' && sent[0].body === e?.body, `учню надіслано рівно 1 пуш (є ${sent.length})`)
    check(!(await L.read(q)), 'черга очищена після відправки')
  },

  async 'перенос адміном і повернення на початковий час: пуша немає'() {
    await seedFn(); const d = L.dayPlus(6), q = `rescheduleQueue/${L.STUDENT}/bk-1`
    await seedConfirmed(d, '10:00')
    await L.put(`bookings/${L.STUDENT}/bk-1/time`, '14:00')
    await L.waitDb(q, v => !!v?.body, { timeout: 15000 })
    await L.put(`bookings/${L.STUDENT}/bk-1/time`, '10:00') // передумав — повернув
    const e = await L.waitDb(q, v => !v, { timeout: 15000, stable: 1000 })
    check(!e, 'пуш про перенос прибрано з черги')
    if (await L.read(q)) await L.put(`${q}/sendAfter`, Date.now() - 1000) // якщо лишився — хай би пішов зараз
    await runSchedule('flushRescheduleQueue')
    check(!(await pushes()).some(x => /Урок перенесено/.test(x.title)), 'учню нічого не надіслано')
  },
}

;(async () => {
  const only = process.env.E2E_ONLY
  for (const [name, fn] of Object.entries(scenarios)) {
    if (only && !name.includes(only)) continue
    console.log('Функції: ' + name)
    try { await fn() } catch (e) { check(false, 'виняток: ' + String(e.message || e).split('\n').slice(0, 3).join(' | ')) }
  }
  console.log(fail.length ? `\nПровалено: ${fail.length}` : '\nУсі перевірки функцій пройдено')
  process.exit(fail.length ? 1 : 0)
})()
