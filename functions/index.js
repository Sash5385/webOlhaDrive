const { onRequest } = require("firebase-functions/v2/https");
const crypto = require("crypto");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onValueCreated, onValueUpdated, onValueWritten } = require("firebase-functions/v2/database");
const admin = require("firebase-admin");
const { blockRangeUpdates, restoreRangeUpdates } = require("./slotRules");
const { computeExpectedBookingPrice, buildPricePatch, findBaseService } = require("./pricing");
const { logBookingEdit } = require("./bookingLog");
const { buildIcs, newCalToken, tokenFromPath, TOKEN_RE } = require("./calendarFeed");

admin.initializeApp();
const db = admin.database();

// Web Push: високий пріоритет + 24 год життя. Без Urgency телефон у сні відкладає сповіщення.
const WEBPUSH_HEADERS = { Urgency: "high", TTL: "86400" };

const OFFER_WINDOW_MS = 30 * 60 * 1000; // 30 хвилин

// Хелпер: перевести "YYYY-MM-DDTHH:MM" за київським часом у абсолютні мс.
// На відміну від фіксованого зсуву "+03:00", коректно враховує DST
// (Київ — UTC+2 взимку, UTC+3 влітку).
// Скасування учнем в обхід налаштувань («Заборона відміни/переносу», minChangeHours).
// Сайт таких не дозволяє — отже, писали в базу напряму або сторінка була давно відкрита.
// Повертає текст для push адміну або "" (порушення немає).
async function cancelBreachNote(date, time, cancelMs) {
  if (!date || !time || date === "—" || time === "—") return "";
  const [can, minH] = await Promise.all([
    db.ref("admin_settings/studentCanCancel").get().then((s) => s.val()).catch(() => null),
    db.ref("admin_settings/minChangeHours").get().then((s) => s.val()).catch(() => null),
  ]);
  const limit = Number.isFinite(Number(minH)) && minH !== null ? Number(minH) : 24;
  const hoursLeft = (kyivLocalToMs(date, time) - cancelMs) / 3600000;
  if (can === false) return "\n🚫 Скасування учнем вимкнено в налаштуваннях";
  if (hoursLeft < limit) return `\n🚫 Скасовано за ${hoursLeft < 1 ? "<1" : Math.round(hoursLeft)} год — дозволено не пізніше ніж за ${limit} год`;
  return "";
}
function kyivLocalToMs(dateStr, timeStr) {
  const guessMs = new Date(`${dateStr}T${timeStr}:00Z`).getTime();
  if (Number.isNaN(guessMs)) return NaN; // битий запис («99:99») не має зупиняти нагадування всім іншим
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Kiev", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  // Зсув Києва відносно UTC у момент ms (може бути різним до і після переходу DST)
  const offsetAt = (ms) => {
    const parts = fmt.formatToParts(ms).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour === "24" ? 0 : parts.hour, parts.minute, parts.second) - ms;
  };
  // Два проходи: зсув на «вгаданому» моменті міг бути з іншого боку переходу DST (у ніч переходу
  // уроки 01:00–04:00 лічились на годину зміщеними), тому уточнюємо зсув на вже скоригованому часі.
  const firstMs = guessMs - offsetAt(guessMs);
  return guessMs - offsetAt(firstMs);
}

// Хелпер: зберегти сповіщення в RTDB для студента
async function saveNotification(uid, title, body, type = "system") {
  const ts = Date.now();
  const time = new Date(ts).toLocaleTimeString("uk", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" });
  const date = new Date(ts).toLocaleDateString("uk", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", year: "numeric" });
  await db.ref(`notifications/${uid}`).push({ title, body, type, ts, time, date }).catch(() => {});
}

// Хелпер: зібрати токени всіх пристроїв з вузла { deviceId: token, ... }
function collectDeviceTokens(devicesVal) {
  if (!devicesVal || typeof devicesVal !== "object") return [];
  return Object.entries(devicesVal).filter(([, t]) => !!t);
}

// Хелпер: відправити push студенту (на всі зареєстровані пристрої —
// студент міг заходити і з ПК, і з телефону, кожен пристрій має свій токен)
async function pushStudent(uid, title, body, data = {}) {
  const snap = await db.ref(`users/${uid}/fcmTokens`).get();
  const devices = collectDeviceTokens(snap.val());
  if (!devices.length) return false;
  const link = data.url || "https://olhadrive.kiev.ua/cabinet";
  let sent = false;
  for (const [deviceId, token] of devices) {
    try {
      // Data-only push — title/body/url у data (клієнт читає payload.data),
      // без notification, щоб браузер не показав дубль поверх showNotification().
      await admin.messaging().send({
        token,
        data: Object.fromEntries(Object.entries({ title, body, url: link, ...data }).map(([k,v]) => [k, String(v)])),
        webpush: {
          headers: WEBPUSH_HEADERS,
          fcmOptions: { link },
        },
      });
      sent = true;
    } catch (e) {
      if (e.code === "messaging/registration-token-not-registered" ||
          e.code === "messaging/invalid-registration-token") {
        // Чистимо ОБИДВІ копії токена цього пристрою — studentTokens це окремий
        // індекс для broadcast-розсилок, і якщо його не чистити тут, студент
        // назавжди лишається у списку розсилки, хоча реальний токен вже видалено.
        await db.ref(`users/${uid}/fcmTokens/${deviceId}`).remove().catch(() => {});
        await db.ref(`studentTokens/${uid}/${deviceId}`).remove().catch(() => {});
      }
    }
  }
  return sent;
}

// ── Резерв місця на час запрошення з черги ──
// hold = { until, slot } ставиться на всі вільні слоти звільненого часу: поки він діє, записатись може лише
// той, у кого активне запрошення offeredTo на слот hold.slot (правила БД). Адміна це не обмежує.
const slotIdOf = (time) => `slot${String(time).replace(":", "")}`;
const activeUntil = (offeredTo, now = Date.now()) => Math.max(0, ...Object.values(offeredTo || {}).map((o) => Number(o?.until) || 0).filter((u) => u > now));
const orderOf = (e) => e.order ?? e.addedAt ?? 0; // той самий порядок, що й у списку черги в адмінці

async function refreshHold(date, slotId, durationHours = 0) {
  const day = await readSlotDay(date);
  const now = Date.now(), until = activeUntil(day[slotId]?.offeredTo, now);
  const minOf = (id) => { const m = /^slot(\d{2})(\d{2})$/.exec(id); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const start = minOf(slotId), end = start + Math.max(durationHours * 60, 1);
  const upd = {};
  for (const [id, s] of Object.entries(day)) {
    const at = minOf(id);
    if (at == null || !s) continue;
    const mine = s.hold?.slot === slotId;
    if (!until) { if (mine) upd[`timeslots/${date}/${id}/hold`] = null; continue; }
    if (s.available !== true || !(mine || (at >= start && at < end))) continue;
    if (!mine && Number(s.hold?.until) > now) continue; // тримається для запрошення на інший час
    upd[`timeslots/${date}/${id}/hold`] = { until, slot: slotId };
  }
  if (Object.keys(upd).length) await db.ref().update(upd);
}

// Місце звільнилось знову: хто пропустив минуле запрошення, повертається в чергу на своє місце
async function requeueExpiredOffers(slotKey, date, time, entries) {
  const slotId = slotIdOf(time), base = `timeslots/${date}/${slotId}/offeredTo`;
  const offers = (await db.ref(base).get()).val() || {};
  const now = Date.now(), upd = {};
  for (const [uid, o] of Object.entries(offers)) if (!(Number(o?.until) > now)) upd[`${base}/${uid}`] = null;
  for (const [uid, e] of Object.entries(entries)) {
    if (e?.status !== "offered" || Number(offers[uid]?.until) > now) continue;
    e.status = "waiting"; delete e.offerDurationHours;
    upd[`queue/${slotKey}/entries/${uid}/status`] = "waiting";
    upd[`queue/${slotKey}/entries/${uid}/offerDurationHours`] = null;
  }
  if (Object.keys(upd).length) await db.ref().update(upd);
  await refreshHold(date, slotId);
}

// Запрошений відмовився або вийшов з черги: знімаємо його резерв і одразу кличемо наступного
async function onOfferGone(slotKey, uid, entry) {
  const { date, time } = splitSlotKey(slotKey);
  const slotId = slotIdOf(time), ref = db.ref(`timeslots/${date}/${slotId}`);
  const slot = (await ref.get()).val();
  if (!slot) return;
  if (slot.offeredTo?.[uid]) await ref.child(`offeredTo/${uid}`).remove();
  await refreshHold(date, slotId);
  if (slot.available !== true || activeUntil({ ...slot.offeredTo, [uid]: null })) return;
  const rest = (await db.ref(`queue/${slotKey}/entries`).get()).val() || {};
  await inviteNextInQueue(slotKey, Object.keys(rest).filter((u) => rest[u].status !== "waiting"), entry.offerDurationHours || null, { sameRound: true });
}

// Хелпер: запросити наступного в черзі для слота.
// Якщо в налаштуваннях увімкнено FIFO (admin_settings/queueAutoFifo, за
// замовчуванням true) — записуємо студента одразу (крім останніх 3 год до уроку — тоді пропозиція), без очікування, що він
// сам підтвердить; інакше лишаємо стару поведінку "запропонувати" (onQueueInvite
// відправить push і зарезервує слот на 30 хв, студент бронює сам).
// freedDurationHours — тривалість щойно скасованого уроку: якщо відома, саме
// на неї треба записати учня з черги, а не на його власний вибір при вступі
// в чергу (інакше 2-годинний урок звільняється, а бронюється лише 1 год).
async function inviteNextInQueue(slotKey, excludeUids = [], freedDurationHours = null, { sameRound = false } = {}) {
  const entriesSnap = await db.ref(`queue/${slotKey}/entries`).get();
  if (!entriesSnap.exists()) return;
  const sep = slotKey.lastIndexOf("_");
  const date = slotKey.slice(0, sep);
  const time = slotKey.slice(sep + 1);
  // Час уже минув (урок скасували заднім числом) — пропонувати нічого
  if (!(kyivLocalToMs(date, time) > Date.now())) return;

  const all = entriesSnap.val();
  if (!sameRound) await requeueExpiredOffers(slotKey, date, time, all);
  const entries = Object.entries(all)
    .map(([uid, e]) => ({ uid, ...e }))
    .filter(e => e.status === "waiting" && !excludeUids.includes(e.uid))
    .sort((a, b) => orderOf(a) - orderOf(b));
  if (!entries.length) return;

  // Скільки часу від початку справді вільно (місце могли вже зайняти, далі може стояти чужий урок)
  const [sh, sm] = time.split(":").map(Number);
  let room = Infinity;
  const day = await readSlotDay(date);
  for (const [id, s] of Object.entries(day)) {
    const m = /^slot(\d{2})(\d{2})$/.exec(id);
    if (!m || !s || (s.available !== false && s.adminBlocked !== true)) continue;
    const at = Number(m[1]) * 60 + Number(m[2]) - (sh * 60 + sm);
    if (at >= 0 && at < room) room = at;
  }
  if (room < 30) return;
  const hoursFor = (e) => Math.min(freedDurationHours || e.durationHours || 1, room / 60);

  // Кого справді можна записати: не заблокований і не зайнятий іншим своїм уроком у цей час
  const eligible = [];
  const slot = day[slotIdOf(time)] || {};
  const minDays = Number((await db.ref("admin_settings/minBookingIntervalDays").get()).val()) || 0;
  for (const e of entries) {
    const u = (await db.ref(`users/${e.uid}`).get()).val();
    if (!u || u.blocked === true) continue; // учня видалено або заблоковано
    if (slot.vipOnly === true && u.isVip !== true) continue;
    if (slot.privateOnly === true && (u.profile?.studentType || e.studentType) !== "private") continue;
    const want = bookingRange({ date, time, durationHours: hoursFor(e) });
    const own = (await db.ref(`bookings/${e.uid}`).get()).val() || {};
    const busy = Object.values(own).some((b) => {
      if (!b || b.status === "cancelled" || b.date !== date) return false;
      const r = bookingRange(b);
      return r && r.start < want.start + want.dur && want.start < r.start + r.dur;
    });
    // «Мінімальний інтервал між записами» — як у звичайному записі (клієнт: utils/bookingInterval.js)
    const tooClose = minDays > 0 && u.noIntervalLimit !== true && Object.values(own).some((b) => b?.date && b.status !== "cancelled"
      && Math.abs(Date.parse(b.date) - Date.parse(date)) / 864e5 < minDays);
    if (!busy && !tooClose) eligible.push(e);
  }
  if (!eligible.length) return;
  const next = eligible[0];

  const fifoSnap = await db.ref("admin_settings/queueAutoFifo").get();
  const autoFifo = fifoSnap.exists() ? fifoSnap.val() !== false : true;
  // За 3 год і менше до уроку не записуємо мовчки — учень може не побачити й не прийти.
  // Лише пропозиція наступному: підтвердить сам.
  // Так само, коли звільнилось не стільки, скільки просив учень: ціна інша — вирішує він сам
  if (autoFifo && (hoursFor(next) !== (next.durationHours || 1) || kyivLocalToMs(date, time) - Date.now() < 3 * 3600e3)) {
    if ((await db.ref("admin_settings/autoQueueOffer/enabled").get()).val() === false) return; // «Пропозиція з черги» вимкнена
    const upd = { status: "offered" };
    if (freedDurationHours || hoursFor(next) !== (next.durationHours || 1)) upd.offerDurationHours = hoursFor(next);
    await db.ref(`queue/${slotKey}/entries/${next.uid}`).update(upd);
    return;
  }

  if (!autoFifo) {
    // «Пропозиція з черги» вимкнена в Налаштуваннях — автоматично нікого не запрошуємо
    if ((await db.ref("admin_settings/autoQueueOffer/enabled").get()).val() === false) return;
    // «Розсилка» — пропонуємо всім одразу, місце отримує перший; інакше — лише наступному
    const broadcast = (await db.ref("admin_settings/queueBroadcast").get()).val() === true;
    for (const e of broadcast ? eligible : [next]) {
      const upd = { status: "offered" };
      if (freedDurationHours || hoursFor(e) !== (e.durationHours || 1)) upd.offerDurationHours = hoursFor(e);
      await db.ref(`queue/${slotKey}/entries/${e.uid}`).update(upd);
    }
    // onQueueInvite спрацює автоматично
    return;
  }

  try {
    await autoBookFromQueue(next, date, time, slotKey, hoursFor(next));
  } catch (e) {
    console.error(`inviteNextInQueue: auto-book failed for uid=${next.uid} slotKey=${slotKey}`, e);
    // Фолбек — принаймні запропонувати слот звичайним способом.
    await db.ref(`queue/${slotKey}/entries/${next.uid}`).update({ status: "offered" }).catch(() => {});
  }
}

// Хелпер: створити бронювання напряму з запису черги (режим FIFO) і
// сповістити і учня, і адміна. Логіка ціни/тривалості повторює клієнтський
// handleBook у BookTab.jsx; ціну рахує спільна функція pricing.js.
async function autoBookFromQueue(next, date, time, slotKey, freedDurationHours = null) {
  const [userSnap, servicesSnap, daySnap] = await Promise.all([
    db.ref(`users/${next.uid}`).get(),
    db.ref("admin_data/services").get(),
    db.ref(`timeslots/${date}`).get(),
  ]);
  const user = userSnap.val() || {};
  const profile = user.profile || {};
  const servicesVal = servicesSnap.val();
  const services = Array.isArray(servicesVal) ? servicesVal : Object.values(servicesVal || {});
  const durationHours = freedDurationHours || next.durationHours || 1;
  const svcType = next.studentType || "school";
  const baseService = findBaseService(services.filter(Boolean), svcType);
  // Послугу вимкнено — запис цього типу закрито: нікого не записуємо й не запрошуємо
  if (!baseService) { console.log(`autoBookFromQueue: немає діючої послуги ${svcType}`); return; }

  const day = daySnap.val() || {};
  const [bh, bm] = time.split(":").map(Number);
  const bookStartMin = bh * 60 + bm;
  // Ціна — за тією ж формулою, що й звичайний запис (pricing.js): фікс. ціна слота, індивідуальна ціна, знижка
  const priced = computeExpectedBookingPrice({
    booking: { date, time, durationHours, serviceType: baseService.type, serviceId: baseService.id }, user, services: servicesVal, day,
  });
  if (!priced.ok) throw new Error(`price: ${priced.reason}`); // фолбек в inviteNextInQueue — звичайне запрошення
  const { price, manualPrice, surcharge, discountAmt } = priced.expected;

  const svcName = (baseService.name || "").replace(/\s+\d+(?:[.,]\d+)?\s*год\S*\.?\s*$/iu, "").trim() || baseService.name;

  const bookingRef = db.ref(`bookings/${next.uid}`).push();
  const bookingData = {
    id: bookingRef.key,
    date, time,
    serviceType: baseService.type,
    serviceId: baseService.id,
    serviceName: `${svcName} ${durationHours * 60} хвилин`.trim(),
    price: price ?? undefined,
    manualPrice: manualPrice ?? undefined,
    surcharge: surcharge || undefined,
    discountAmt: discountAmt || undefined,
    durationHours,
    studentName: next.name || profile.name || "Учень",
    phone: next.phone || profile.phone || "",
    status: "pending",
    createdAt: Date.now(),
    createdBy: "queue_auto",
  };
  const clean = Object.fromEntries(Object.entries(bookingData).filter(([, v]) => v !== undefined));
  // Займаємо час атомарно: якщо його щойно забрали (або подію доставлено вдруге) — нікого не записуємо
  let claimed = false;
  await db.ref(`timeslots/${date}`).transaction((cur) => {
    claimed = false;
    if (!cur) return cur;
    for (let min = bookStartMin; min < bookStartMin + durationHours * 60; min += 30) {
      const sid = slotIdOf(`${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`);
      if (cur[sid]?.available === false) return undefined;
    }
    const next_ = { ...cur };
    for (const [p, v] of Object.entries(blockRangeUpdates(cur, "", bookStartMin, durationHours * 60, { bookingStart: true, extra: { bookedBy: next.uid } }))) {
      const [sid, field] = p.split("/");
      next_[sid] = { ...next_[sid], [field]: v };
    }
    claimed = true;
    return next_;
  });
  if (!claimed && Object.keys(day).length) { console.log(`autoBookFromQueue: ${slotKey} already taken`); return; }
  try {
    await bookingRef.set(clean);
  } catch (e) {
    await db.ref().update(restoreRangeUpdates((await readSlotDay(date)), `timeslots/${date}/`, bookStartMin, durationHours * 60)).catch(() => {});
    throw e;
  }

  await db.ref(`queue/${slotKey}/entries/${next.uid}/status`).set("booked");

  const pushTitle = "🎉 Вас записано з черги!";
  const pushBody = `${fmtDay(date)} о ${time} · ${durationHours} год${price ? ` · ${price} ₴` : ""} — місце звільнилось, бронювання оформлено автоматично`;
  await pushStudent(next.uid, pushTitle, pushBody, { url: "https://olhadrive.kiev.ua/cabinet/bookings" });
  await saveNotification(next.uid, pushTitle, pushBody, "queue_auto_booked");

  await pushAdmin("📋 Автозапис з черги", `${bookingData.studentName} · ${date} о ${time}`, {
    url: buildAdminLink("https://admin.olhadrive.kiev.ua", { date, time, uid: next.uid, bookingId: bookingRef.key }),
  });
}

// Хелпер: побудувати deep-link на конкретний запис у розкладі адмінки
function buildAdminLink(base, { date, time, uid, bookingId } = {}) {
  const p = new URLSearchParams();
  if (date && date !== "—") p.set("date", date);
  if (time && time !== "—") p.set("time", time);
  if (uid) p.set("uid", uid);
  if (bookingId) p.set("bookingId", bookingId);
  const qs = p.toString();
  return qs ? `${base}/?${qs}` : `${base}/`;
}

// ─── Шаблони повідомлень (admin_data/templates) ───────────────────
// Хелпер: підставити {ім'я}/{дата}/{час}/... у текст шаблону
function renderTemplateBody(body, vars = {}) {
  return (body || "").replace(/\{[^}]+\}/g, (m) => {
    const key = m.slice(1, -1);
    return vars[key] != null && vars[key] !== "" ? String(vars[key]) : m;
  });
}

// Послуга й ціна уроку для шаблонів
const baseLessonVars = (b) => ({ "послуга": b.serviceName || b.service || "Урок водіння", "ціна": String(b.manualPrice ?? b.price ?? "") });

// Урок, створений інструктором давно, ціни не має — рахуємо за послугою, знижкою й надбавкою, щоб учень не бачив «{ціна}»
async function lessonVars(uid, b) {
  const v = baseLessonVars(b);
  if (v["ціна"] || !b.date || !b.time) return v;
  try {
    const [u, s, d] = await Promise.all([db.ref(`users/${uid}`).get(), db.ref("admin_data/services").get(), db.ref(`timeslots/${b.date}`).get()]);
    const booking = { date: b.date, time: b.time, durationHours: b.durationHours || (b.durMin ? b.durMin / 60 : 1), serviceId: b.serviceId, serviceType: b.serviceType };
    const r = computeExpectedBookingPrice({ booking, user: u.val() || {}, services: s.val(), day: d.val() || {} });
    if (r.ok && r.expected.price != null) v["ціна"] = String(r.expected.price);
  } catch { /* без ціни */ }
  return v;
}

// «Завтра» в шаблоні нагадування писали під 24 год; за 48 чи 12 год це інший день — підставляємо правильне слово
function fixDayWord(text, date) {
  if (!date) return text;
  const days = Math.round((Date.parse(date) - Date.parse(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" }))) / 864e5);
  if (days === 1) return text;
  const word = days === 0 ? "сьогодні" : days === 2 ? "післязавтра" : "";
  return text.replace(/(^|[^\p{L}])(завтра)(?!\p{L}) ?/giu, (m, pre, w) => pre + (word ? (w[0] === "З" ? word[0].toUpperCase() + word.slice(1) : word) + (m.endsWith(" ") ? " " : "") : ""));
}

// Спільні змінні шаблонів: інструктор — з профілю в налаштуваннях
async function templateVars(vars = {}) {
  const name = (await db.ref("admin_settings/profile/name").get().catch(() => null))?.val();
  return { "інструктор": name || "інструктор", "ТСЦ": "ТСЦ", ...vars };
}

// Хелпер: для auto_reminder — 24г чи 2г "кошик" шаблону за полем reminderHours
// (без поля — типово вважаємо шаблон "за 24 год", як і було раніше)
function matchesReminderBucket(tpl, targetHours) {
  const h = Number(tpl.reminderHours);
  const hours = Number.isFinite(h) ? h : 24;
  return targetHours === 24 ? hours >= 12 : hours > 0 && hours < 12;
}

// Хелпер: надіслати учню ВСІ активні шаблони заданого тригера — чат-
// повідомлення (як ручна відправка з вкладки "Шаблони") + push. Повертає
// true лише якщо хоч одне повідомлення РЕАЛЬНО дійшло (чат-запис або push) —
// а не просто "знайдено активний шаблон". Виклик використовує це, щоб
// вирішити, чи ставити sentReminders / не слати хардкодний фолбек — якщо
// повернути true при провалі обох каналів, прапорець "відправлено"
// назавжди заблокував би повторні спроби (той самий клас багу, що вже
// фіксився для 24г/2г нагадувань).
async function sendActiveTemplates(uid, triggerId, vars = {}, filterFn = null, pushData = {}) {
  const snap = await db.ref("admin_data/templates").get();
  const list = snap.val();
  if (!Array.isArray(list)) return false;
  let matches = list.filter(t => t && t.trigger === triggerId && t.active && (t.body || "").trim());
  if (filterFn) matches = matches.filter(filterFn);
  // Шаблон події є, але вимкнений — інструктор не хоче цього повідомлення (стандартний текст теж не шлемо)
  if (!matches.length) return list.some((t) => t && t.trigger === triggerId && !t.active && (!filterFn || filterFn(t))) ? "off" : false;

  const all = await templateVars(vars);
  let delivered = false;
  for (const tpl of matches) {
    const text = fixDayWord(renderTemplateBody(tpl.body, all), vars.lessonDate);
    const time = new Date().toLocaleTimeString("uk", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" });
    const ts = Date.now();
    // channel:"push" — шаблон налаштований як лише сповіщення, без запису в чат.
    let chatSent = false;
    if (tpl.channel !== "push") {
      chatSent = await db.ref(`chats/${uid}`).push({ from: "admin", text, time, ts, auto: true })
        .then(() => true).catch(() => false);
      if (chatSent) {
        await db.ref(`chatMeta/${uid}`).update({
          unreadForStudent: admin.database.ServerValue.increment(1), lastMsg: text, lastTs: ts,
        }).catch(() => {});
      }
    }
    const pushed = await pushStudent(uid, tpl.title || "Повідомлення", text, pushData).catch(() => false);
    if (pushed) await saveNotification(uid, tpl.title || "Повідомлення", text, "template").catch(() => {});
    if (chatSent || pushed) delivered = true;
  }
  return delivered;
}

// Хелпер: для масових розсилок (auto_queue) — тільки текст першого активного
// шаблону, БЕЗ запису в чат (уникаємо спаму чату при broadcast на всіх учнів)
async function getActiveTemplateText(triggerId, vars = {}) {
  const snap = await db.ref("admin_data/templates").get();
  const list = snap.val();
  if (!Array.isArray(list)) return null;
  const own = list.filter(t => t && t.trigger === triggerId);
  const tpl = own.find(t => t.active && (t.body || "").trim());
  // Шаблон є, але вимкнений — інструктор не хоче цього повідомлення (як у sendActiveTemplates)
  if (!tpl) return own.some(t => !t.active) ? "off" : null;
  const all = await templateVars(vars);
  return { title: tpl.title || "Повідомлення", bodyFor: (name) => renderTemplateBody(tpl.body, { ...all, "ім'я": name }) };
}

// Формат тексту пуша "Урок перенесено": ім'я · послуга тривалість / з дати на дату
function buildRescheduleBody(after, name, date, time) {
  const svc = after.serviceName || after.service || "";
  const durH = after.durationHours || (after.durMin ? after.durMin / 60 : 1);
  const [od, ot] = String(after.rescheduledFrom || "").split(" ");
  const fmtD = (d) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(d || ""); return m ? `${m[2]}.${m[1]}` : (d || "—"); };
  const line1 = svc ? `${name} · ${svc} ${durH} год` : `${name} · ${durH} год`;
  return `${line1}\nз ${fmtD(od)} о ${ot || "—"} на ${fmtD(date)} о ${time}`;
}

// Формат тексту пуша "Новий запис": ім'я · послуга тривалість / дата о час · телефон
function buildNewBookingBody(after, name, date, time) {
  const svc = after.serviceName || after.service || "";
  const durH = after.durationHours || (after.durMin ? after.durMin / 60 : 1);
  const phone = after.phone || after.studentPhone || "";
  const line1 = svc ? `${name} · ${svc} ${durH} год` : `${name} · ${durH} год`;
  const line2 = phone ? `${date} о ${time} · ${phone}` : `${date} о ${time}`;
  const note = String(after.studentNote || "").trim();
  return note ? `${line1}\n${line2}\n💬 ${note}` : `${line1}\n${line2}`;
}

// Хелпер: відправити push адміну (на всі зареєстровані пристрої)
async function pushAdmin(title, body, data = {}) {
  const snap = await db.ref("admin/fcmTokens").get();
  const devices = collectDeviceTokens(snap.val());
  console.log(`pushAdmin: devices=${devices.length}, title="${title}"`);
  if (!devices.length) { console.warn("pushAdmin: no tokens at admin/fcmTokens"); return false; }
  const link = data.url || "https://admin.olhadrive.kiev.ua";
  let sent = false;
  for (const [deviceId, token] of devices) {
    try {
      // Data-only push — адмінка читає payload.data (App.jsx + SW), без
      // notification, щоб не було дубля поверх showNotification().
      const result = await admin.messaging().send({
        token,
        data: Object.fromEntries(Object.entries({ title, body, url: link, ...data }).map(([k, v]) => [k, String(v)])),
        webpush: {
          headers: WEBPUSH_HEADERS,
          fcmOptions: { link },
        },
      });
      console.log(`pushAdmin OK: ${title} messageId=${result}`);
      sent = true;
    } catch (e) {
      console.error(`pushAdmin error: code=${e.code} msg=${e.message}`);
      // Якщо токен протухнув — очищаємо щоб не повторювати помилку
      if (e.code === "messaging/registration-token-not-registered" ||
          e.code === "messaging/invalid-registration-token") {
        await db.ref(`admin/fcmTokens/${deviceId}`).remove().catch(() => {});
        console.warn(`pushAdmin: stale token removed for device=${deviceId}`);
      }
    }
  }
  return sent;
}

// «5 січня, пн» — дата в повідомленнях учню
const fmtDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "") ? new Date(`${d}T12:00:00Z`).toLocaleDateString("uk", { day: "numeric", month: "long", weekday: "short", timeZone: "Europe/Kyiv" }) : (d || "—");

// Діапазон запису в хвилинах від півночі (або null, якщо даних замало)
function bookingRange(bookingData) {
  const { date, time, durationHours, durMin, startMin } = bookingData || {};
  if (!date || (!time && startMin == null)) return null;
  let start;
  if (startMin != null) {
    start = startMin;
  } else {
    const [h, m] = (time || "0:0").split(":").map(Number);
    start = h * 60 + m;
  }
  return { date, start, dur: durMin ?? ((durationHours || 1) * 60) };
}

async function readSlotDay(date) {
  const snap = await db.ref(`timeslots/${date}`).get().catch(() => null);
  return snap?.val() || {};
}

// Хелпер: заблокувати / звільнити timeslots для запису за єдиними правилами
// (див. slotRules.js): блокування ставить phantom на позиції без власного
// документа; звільнення видаляє phantom, справжні повертає вільними, а
// відсутні НЕ створює — тому повторне/паралельне звільнення безпечне і день
// повертається рівно до стану ДО запису.
// bookedBy — uid учня-власника (правила БД: звільняти/змінювати зайнятий слот може лише він)
async function buildSlotUpdates(bookingData, available, bookedBy = null) {
  const r = bookingRange(bookingData);
  if (!r) return {};
  const day = await readSlotDay(r.date);
  const prefix = `timeslots/${r.date}/`;
  return available
    ? restoreRangeUpdates(day, prefix, r.start, r.dur)
    : blockRangeUpdates(day, prefix, r.start, r.dur, bookedBy ? { extra: { bookedBy } } : {});
}

// Перенесення запису: заблокувати нове місце і звільнити старе (крім позицій,
// що одразу знову блокуються новим місцем).
async function buildRescheduleSlotUpdates(before, after, bookedBy = null) {
  const oldR = bookingRange(before);
  const newR = bookingRange(after);
  const updates = {};
  let newDay = null;
  if (newR) {
    newDay = await readSlotDay(newR.date);
    Object.assign(updates, blockRangeUpdates(newDay, `timeslots/${newR.date}/`, newR.start, newR.dur, bookedBy ? { extra: { bookedBy } } : {}));
  }
  if (oldR) {
    const sameDay = newR && newR.date === oldR.date;
    const oldDay = sameDay ? newDay : await readSlotDay(oldR.date);
    Object.assign(updates, restoreRangeUpdates(oldDay, `timeslots/${oldR.date}/`, oldR.start, oldR.dur, {
      skipRange: sameDay ? { start: newR.start, end: newR.start + newR.dur } : null,
    }));
  }
  return updates;
}

// Урок перенесено — старий час пропонуємо черзі. Скільки часу справді вільно, рахуємо за поточним станом
// дня: новий час міг частково накрити старий, або урок уже повернули назад. Менше години — не пропонуємо.
async function offerFreedTimeToQueue({ date, time, dur, uid }) {
  const r = bookingRange({ date, time, durMin: dur });
  if (!r) return;
  const day = await readSlotDay(date);
  let free = r.dur;
  for (const [id, s] of Object.entries(day)) {
    const m = /^slot(\d{2})(\d{2})$/.exec(id);
    if (!m || !s || (s.available !== false && s.adminBlocked !== true)) continue;
    const at = Number(m[1]) * 60 + Number(m[2]) - r.start;
    if (at >= 0 && at < free) free = at;
  }
  if (free < Math.min(60, r.dur)) return;
  await inviteNextInQueue(`${date}_${time}`, [uid], free / 60);
}

// Прибирає з updates позиції, які тримає активний урок ІНШОГО учня: поки спрацював тригер, місце вже могли
// зайняти — звільнити чи переписати на себе чужий слот не можна.
async function dropForeignSlots(updates, uid) {
  const days = {}, owners = {};
  for (const path of Object.keys(updates)) {
    const m = /^timeslots\/([^/]+)\/(slot(\d{2})(\d{2}))(?:\/|$)/.exec(path);
    if (!m) continue;
    const [, date, id, h, mm] = m, min = Number(h) * 60 + Number(mm);
    days[date] ||= await readSlotDay(date);
    const owner = days[date][id]?.available === false ? days[date][id].bookedBy : null;
    if (!owner || owner === uid) continue;
    owners[owner] ||= Object.values((await db.ref(`bookings/${owner}`).get()).val() || {});
    const busy = owners[owner].some((b) => {
      if (!b || b.status === "cancelled" || b.date !== date) return false;
      const r = bookingRange(b);
      return r && min >= r.start && min < r.start + r.dur;
    });
    if (busy) delete updates[path];
  }
  return updates;
}

// Прибирає позиції, які тримає інший активний урок ЦЬОГО учня (скасував і одразу записався знову на той самий час)
async function dropOwnBusy(updates, uid, bookingId, date) {
  if (!Object.keys(updates).length) return updates;
  const mine = (await db.ref(`bookings/${uid}`).get().catch(() => null))?.val() || {};
  const busy = Object.entries(mine)
    .filter(([id, x]) => id !== bookingId && x && x.status !== "cancelled" && x.date === date)
    .map(([, x]) => bookingRange(x)).filter(Boolean);
  for (const key of Object.keys(updates)) {
    const m = /\/slot(\d{2})(\d{2})(\/|$)/.exec(key);
    const min = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    if (busy.some((r) => min >= r.start && min < r.start + r.dur)) delete updates[key];
  }
  return updates;
}

// Урок скасовано: звільнити його час. false — запис уже знову активний («↩ Відмінити» встигло раніше за подію)
async function freeCancelledSlots(before, uid, bookingId) {
  const cur = (await db.ref(`bookings/${uid}/${bookingId}/status`).get()).val();
  if (cur && cur !== "cancelled") return false;
  const upd = await dropOwnBusy(await dropForeignSlots(await buildSlotUpdates(before, true), uid), uid, bookingId, before.date);
  if (Object.keys(upd).length) await db.ref("/").update(upd).catch(() => {});
  return true;
}

// Учень переніс урок: борг, мітка, нотатка інструктора й звільнення від оплати переходять на новий запис
// (сам учень ці поля писати не може).
async function carryOverFields(uid, bookingId, after) {
  const mine = (await db.ref(`bookings/${uid}`).get()).val() || {};
  const [id, old] = Object.entries(mine).filter(([k, x]) => k !== bookingId && x && [k, `${x.date} ${x.time}`].includes(after.rescheduledFrom)
    && (x.status !== "cancelled" || x.cancelledBy === "reschedule")).sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0))[0] || [];
  if (!old) return;
  const upd = {};
  for (const f of ["debtAmount", "tag", "tagManual", "note", "noPayment"]) {
    if (old[f] == null || after[f] != null) continue;
    upd[`${bookingId}/${f}`] = old[f];
    if (f === "debtAmount") upd[`${id}/${f}`] = null; // борг один — рахуємо його лише за новим записом
  }
  if (old.createdBy === "admin" || old.origCreatedBy === "admin") upd[`${bookingId}/origCreatedBy`] = "admin";
  if (Object.keys(upd).length) await db.ref(`bookings/${uid}`).update(upd);
}

// uid власника слота для bookedBy: лише реальні акаунти (не особисті події адміна)
const slotOwnerUid = (uid, b) => (uid && uid !== "personal" && uid !== "admin" && b?.status !== "personal") ? uid : null;

const DEAD_TOKEN_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

// Хелпер: розгорнути studentTokens у список { uid, deviceId, token }
function flattenStudentTokens(val) {
  return Object.entries(val || {}).flatMap(([uid, devices]) =>
    Object.entries(devices || {}).filter(([, t]) => !!t).map(([deviceId, token]) => ({ uid, deviceId, token }))
  );
}

// Хелпер: після sendEachForMulticast прибрати мертві токени (обидві копії)
// і залогувати інші помилки — раніше результат розсилки не перевірявся взагалі.
async function cleanupMulticast(res, batch, label) {
  if (!res || !Array.isArray(res.responses)) return;
  const other = {};
  await Promise.all(res.responses.map(async (r, i) => {
    if (r.success) return;
    const code = r.error?.code || "unknown";
    const t = batch[i];
    if (DEAD_TOKEN_CODES.has(code) && t?.uid && t?.deviceId) {
      await db.ref(`studentTokens/${t.uid}/${t.deviceId}`).remove().catch(() => {});
      await db.ref(`users/${t.uid}/fcmTokens/${t.deviceId}`).remove().catch(() => {});
    } else {
      other[code] = (other[code] || 0) + 1;
    }
  }));
  console.log(`${label}: ok=${res.successCount} fail=${res.failureCount}`, Object.keys(other).length ? other : "");
}

// Всі зміни букінгу → push адміну або клієнту + синхронізація timeslots
exports.onBookingChanged = onValueWritten(
  { ref: "bookings/{uid}/{bookingId}", region: "europe-west1" },
  async (event) => {
    const before     = event.data.before.val();
    const after      = event.data.after.val();
    const uid        = event.params.uid;
    const bookingId  = event.params.bookingId;
    const name       = (after || before)?.studentName || "Учень";
    const date       = (after || before)?.date || "—";
    const time       = (after || before)?.time || "—";
    const dateUa     = fmtDay(date); // так само, як у перегляді шаблонів і в нагадуваннях
    const adminLink  = () => buildAdminLink("https://admin.olhadrive.kiev.ua", { date, time, uid, bookingId });

    if (before && after && uid !== "personal" && uid !== "admin") {
      await logBookingEdit(db, bookingId, before, after, event).catch((e) => console.error("logBookingEdit:", e));
    }

    // Запис перенесено з картки-заглушки в акаунт учня (mergeStubInto) — він не новий: push не шлемо,
    // лише для активних майбутніх уроків робимо учня власником слотів.
    if (before === null && after && after.movedFrom) {
      await db.ref(`activeStudents/${uid}`).set(true).catch(() => {});
      if (after.status !== "cancelled" && date !== "—" && time !== "—" && kyivLocalToMs(date, time) > Date.now()) {
        const slotUpd = await buildSlotUpdates(after, false, slotOwnerUid(uid, after));
        if (Object.keys(slotUpd).length) await db.ref("/").update(slotUpd).catch(() => {});
      }
      return;
    }

    // Новий запис (before = null) — блокуємо слоти
    if (before === null && after) {
      const all = await buildSlotUpdates(after, false, slotOwnerUid(uid, after)), total = Object.keys(all).length;
        const slotUpd = await dropForeignSlots(all, uid);
        if (Object.keys(slotUpd).length < total && after.createdBy !== "admin" && after.status !== "personal") {
          await pushAdmin("⚠️ Накладка уроків", `${name} · ${date} о ${time} — цей час уже зайнятий іншим учнем`, { url: adminLink() }).catch(() => {});
        }
      if (Object.keys(slotUpd).length) await db.ref("/").update(slotUpd).catch(() => {});
      if (uid === "personal" || uid === "admin") return; // особиста подія — не учень
      await db.ref(`activeStudents/${uid}`).set(true).catch(() => {});
      await db.ref(`recentStudents/${uid}`).set(Date.now()).catch(() => {});
      if (after.rescheduledFrom) await carryOverFields(uid, bookingId, after).catch((e) => console.error("carryOverFields:", e));
      // Учень уже має урок на цей час — його запрошення й місце в черзі на той самий час більше не потрібні
      if (after.status !== "cancelled" && after.date && after.time) {
        const slotKey = `${after.date}_${after.time}`;
        await db.ref(`users/${uid}/queueOffers/${slotKey}`).remove().catch(() => {});
        await db.ref(`queue/${slotKey}/entries/${uid}`).transaction((e) => (e && e.status !== "booked" ? { ...e, status: "booked" } : e)).catch(() => {});
      }
      if (after.createdBy === "queue_auto") {
        // Пуш учню й адміну вже надіслано напряму з autoBookFromQueue — не дублюємо.
        return;
      }
      if (after.createdBy === "admin" && date !== "—" && time !== "—" && kyivLocalToMs(date, time) < Date.now()) return; // урок записано заднім числом
      if (after.createdBy === "admin" && uid !== "admin") {
        // Адмін вручну записав учня — сповіщаємо учня
        console.log(`onBookingChanged: admin manual booking uid=${uid}`);
        await pushStudent(uid, "📋 Урок заплановано", `${dateUa} о ${time}`, {
          url: "https://olhadrive.kiev.ua/cabinet/bookings",
        });
        await saveNotification(uid, "📋 Урок заплановано", `${dateUa} о ${time}`, "booking_confirmed");
      } else if (after.createdBy !== "admin" && after.status !== "personal") {
        // Учень записався сам — сповіщаємо адміна
        // (особисті події адміна не мають генерувати цей пуш — у них є власне
        // нагадування-будильник через sendPersonalEventReminders)
        console.log(`onBookingChanged: new booking uid=${uid}`);
        if (after.rescheduledFrom) {
          // Учень переніс урок (старий запис скасовано з cancelledBy="reschedule", новий створено
          // з rescheduledFrom) — це не новий запис, а перенесення: кажемо з якого дня на який.
          await pushAdmin("🔁 Урок перенесено", buildRescheduleBody(after, name, date, time), { url: adminLink() });
        } else {
          await pushAdmin("📋 Новий запис", buildNewBookingBody(after, name, date, time), { url: adminLink() });
        }
      }
      return;
    }

    if (!before || !after) return;

    // Адмін натиснув «Попросити відгук» — пуш учню з посиланням на форму відгуку саме цього уроку.
    // Без return: зміна reviewRequestedAt/lessonRating/lessonNote не зачіпає інші гілки нижче.
    if (after.reviewRequestedAt && before.reviewRequestedAt !== after.reviewRequestedAt && after.status !== "cancelled" && after.status !== "personal" && uid !== "admin" && uid !== "personal") {
      console.log(`onBookingChanged: review requested uid=${uid} bookingId=${bookingId}`);
      await pushStudent(uid, "⭐ Оцініть урок", `Як пройшов урок ${dateUa} о ${time}? Залиште відгук`, {
        url: `https://olhadrive.kiev.ua/cabinet/bookings?review=${encodeURIComponent(bookingId)}`, date, time,
      }).catch(() => {});
    }

    // Учень скасував — звільняємо слоти
    if (after.status === "cancelled" && after.cancelledBy === "student" && before.cancelledBy !== "student") {
      console.log(`onBookingChanged: student cancel uid=${uid}`);
      if (!(await freeCancelledSlots(before, uid, bookingId))) return;
      // Пізнє скасування (менше ніж за 24 год до уроку) — окремий заголовок, щоб адмін одразу бачив,
      // що вільне місце треба швидко комусь запропонувати
      const hoursLeft = (date !== "—" && time !== "—") ? (kyivLocalToMs(date, time) - Date.now()) / 3600000 : NaN;
      const late = hoursLeft >= 0 && hoursLeft < 24;
      const breach = await cancelBreachNote(date, time, Date.now());
      if (breach) await db.ref(`bookings/${uid}/${bookingId}/cancelBreach`).set(true).catch(() => {});
      await pushAdmin(
        breach ? "🚫 Скасовано в обхід правил" : late ? "⚠️ Пізнє скасування" : "❌ Урок скасовано",
        `${name} · ${date} о ${time}${late && !breach ? ` · за ${hoursLeft < 1 ? "<1" : Math.round(hoursLeft)} год` : ""}${breach}`,
        { url: adminLink() },
      );
      if (date !== "—" && time !== "—") {
        const freedDurationHours = before.durationHours || (before.durMin ? before.durMin / 60 : 1);
        await inviteNextInQueue(`${date}_${time}`, [uid], freedDurationHours).catch(() => {});
      }
      return;
    }

    // Перенесення учнем: клієнт сам звільняє старі слоти, але правила БД не дозволяють йому чіпати слоти без
    // bookedBy (записи до оновлення) — тоді весь його атомарний update відхилено і лишається лише скасований
    // запис. Звільняємо тут, пропускаючи позиції, зайняті іншими активними записами цього учня того ж дня
    // (нове місце перенесення). Ідемпотентно з клієнтським звільненням.
    if (after.status === "cancelled" && after.cancelledBy === "reschedule" && before.cancelledBy !== "reschedule") {
      const slotUpd = await dropOwnBusy(await dropForeignSlots(await buildSlotUpdates(before, true), uid), uid, bookingId, before.date);
      const mine = (await db.ref(`bookings/${uid}`).get().catch(() => null))?.val() || {};
      // «Перенесення» без нового запису — насправді скасування: адмін має про нього знати
      if (!Object.values(mine).some((x) => x && [bookingId, `${before.date} ${before.time}`].includes(x.rescheduledFrom))) {
        await pushAdmin("❌ Урок скасовано", `${name} · ${date} о ${time}`, { url: adminLink() }).catch(() => {});
      }
      if (Object.keys(slotUpd).length) await db.ref("/").update(slotUpd).catch(() => {});
      const freed = bookingRange(before);
      if (freed && before.time) await offerFreedTimeToQueue({ date: before.date, time: before.time, dur: freed.dur, uid }).catch((e) => console.error("offerFreedTimeToQueue:", e));
      return;
    }

    // Скасований урок повернули («↩ Відмінити»): займаємо час і кажемо учню — про скасування він уже знає
    if (before.status === "cancelled" && after.status !== "cancelled" && uid !== "personal" && uid !== "admin" && after.status !== "personal") {
      const back = await dropForeignSlots(await buildSlotUpdates(after, false, slotOwnerUid(uid, after)), uid);
      if (Object.keys(back).length) await db.ref("/").update(back).catch(() => {});
      await db.ref(`freedByMove/${date}_${time}`).remove().catch(() => {});
      if (after.source === "finddrive" || !(kyivLocalToMs(date, time) > Date.now())) return;
      await pushStudent(uid, "↩ Урок відновлено", `${dateUa} о ${time} — урок знову в силі`, { url: "https://olhadrive.kiev.ua/cabinet/bookings" });
      await saveNotification(uid, "↩ Урок відновлено", `${dateUa} о ${time} — урок знову в силі`, "booking_confirmed");
      return;
    }

    // Адмін підтвердив
    if (after.status === "confirmed" && before.status !== "confirmed") {
      console.log(`onBookingChanged: admin confirmed uid=${uid}`);
      const vars = { "ім'я": name, "дата": dateUa, "час": time, ...(await lessonVars(uid, after)) };
      const usedTpl = await sendActiveTemplates(uid, "auto_confirm", vars).catch(() => false);
      if (!usedTpl) {
        await pushStudent(uid, "✅ Урок підтверджено", `${dateUa} о ${time}`, {
          url: "https://olhadrive.kiev.ua/cabinet/bookings",
        });
        await saveNotification(uid, "✅ Урок підтверджено", `${dateUa} о ${time}`, "booking_confirmed");
      }
      return;
    }

    // Адмін скасував — звільняємо слоти. ЄДИНЕ місце, що це робить (адмінський
    // клієнт більше не дублює цю логіку самостійно — див. cancelOne в
    // olhadrive-admin-v5.jsx): раніше і клієнт, і ця функція незалежно читали
    // снепшот дня й відновлювали ті самі timeslots. Клієнтський запуск не
    // гарантовано встигав завершитись (адмін міг закрити застосунок одразу
    // після натискання "Скасувати"), а коли обидва все ж встигали
    // спрацювати — другий читав день уже ПІСЛЯ першого, бачив phantom-позиції
    // просто відсутніми (не phantom) і відновлював їх як "реальні" вільні
    // слоти — це й розбивало злитий годинний слот на 30-хв фрагменти.
    if (after.status === "cancelled" && before.status !== "cancelled" && after.cancelledBy === "admin") {
      console.log(`onBookingChanged: admin cancelled uid=${uid}`);
      if (!(await freeCancelledSlots(before, uid, bookingId))) return;
      const cancelVars = { "ім'я": name, "дата": dateUa, "час": time, ...(await lessonVars(uid, before)) };
      // «Повідомлення про скасування» вимкнено в Налаштуваннях — учню не пишемо
      const cancelNoticeOff = (await db.ref("admin_settings/autoCancel/enabled").get()).val() === false;
      const usedCancelTpl = cancelNoticeOff ? true : await sendActiveTemplates(uid, "auto_cancel", cancelVars).catch(() => false);
      if (!usedCancelTpl) {
        await pushStudent(uid, "❌ Урок скасовано", `${dateUa} о ${time}`, {
          url: "https://olhadrive.kiev.ua/cabinet/bookings",
        });
        await saveNotification(uid, "❌ Урок скасовано", `${dateUa} о ${time}`, "booking_cancelled");
      }
      if (date !== "—" && time !== "—") {
        const freedDurationHours = before.durationHours || (before.durMin ? before.durMin / 60 : 1);
        await inviteNextInQueue(`${date}_${time}`, [uid], freedDurationHours).catch(() => {});
      }
      return;
    }

    // Студент підтвердив присутність
    if (after.studentConfirmed && !before.studentConfirmed) {
      console.log(`onBookingChanged: student confirmed uid=${uid}`);
      await pushAdmin("✅ Підтвердив присутність", `${name} · ${date} о ${time}`, { url: adminLink() });
      return;
    }

    // Перенесено — блокуємо нове місце і звільняємо старе
    const rescheduled = after.status !== "cancelled" &&
      (after.date !== before.date || after.time !== before.time);
    if (rescheduled) {
      // Події двох швидких перенесень можуть прийти не по черзі — рахуємо від поточного стану запису
      const live = (await db.ref(`bookings/${uid}/${bookingId}`).get()).val();
      const cur = live?.date && live.time ? live : after;
      const late = cur.date !== after.date || cur.time !== after.time;
      if (cur.status === "cancelled") {
        await freeCancelledSlots(before, uid, bookingId);
        return;
      }
      const blockUpd = await dropForeignSlots(await buildRescheduleSlotUpdates(before, late ? cur : after, slotOwnerUid(uid, after)), uid);
      if (Object.keys(blockUpd).length) await db.ref("/").update(blockUpd).catch(() => {});
      if (uid === "personal" || uid === "admin" || before.status === "personal") return;
      // Старий час — черзі, але за хвилину (flushRescheduleQueue): адмін міг промахнутись і одразу повернути урок
      // Особисті події — ні: їхній старий час адмінка прибирає з розкладу зовсім.
      const freed = bookingRange(before);
      if (freed && before.time) {
        await db.ref(`freedByMove/${before.date}_${before.time}`).set({
          date: before.date, time: before.time, dur: freed.dur, uid, sendAfter: Date.now() + 60000,
        }).catch(() => {});
      }
      // Підтвердження присутності стосувалось старого часу — скидаємо (учень підтвердить новий)
      if (after.studentConfirmed) await db.ref(`bookings/${uid}/${bookingId}/studentConfirmed`).remove().catch(() => {});
      // Нагадування теж було про старий час — на новий мають прийти знову
      await db.ref(`sentReminders/${uid}/${bookingId}`).remove().catch(() => {});
      // Кілька переносів поспіль (адмін «не дотягнув» і поправив) до відправки пуша: «було» — з ПЕРШОГО
      // переносу (учень знає саме той час), а якщо урок повернули на початковий час — пуш скасовуємо.
      // Якщо попередній пуш уже пішов (запису в черзі нема) — «було» = before, як і раніше.
      const qRef = db.ref(`rescheduleQueue/${uid}/${bookingId}`);
      const queued = (await qRef.get().catch(() => null))?.val() || null;
      const oldDate = (!late && queued?.fromDate) || before.date || "—";
      const oldTime = (!late && queued?.fromTime) || before.time || "—";
      if (oldDate === cur.date && oldTime === cur.time) {
        console.log(`onBookingChanged: reschedule reverted uid=${uid} bookingId=${bookingId} — notif dropped`);
        await qRef.remove().catch(() => {});
        return;
      }
      const body = `Новий час: ${fmtDay(cur.date)} о ${cur.time} (було ${fmtDay(oldDate)} о ${oldTime})`;
      console.log(`onBookingChanged: rescheduled uid=${uid} bookingId=${bookingId} — queuing notif`);
      await qRef.set({
        uid, body, fromDate: oldDate, fromTime: oldTime, sendAfter: Date.now() + 60000,
      }).catch(() => {});
      return;
    }

    // Учень додав/змінив нотатку до уроку (вкладка "Записи") — сповіщаємо адміна.
    // Очищення нотатки пуш не шле; перенесення вже оброблено вище.
    const noteBefore = String(before.studentNote || "").trim();
    const noteAfter = String(after.studentNote || "").trim();
    if (noteAfter && noteAfter !== noteBefore && after.status !== "cancelled") {
      console.log(`onBookingChanged: student note changed uid=${uid}`);
      await pushAdmin("💬 Коментар до уроку", `${name} · ${date} о ${time}\n${noteAfter}`, { url: adminLink() });
    }
  }
);


// ─── Ціна запису учня: сервер перераховує за формулою клієнта (див. pricing.js) ───
// Правила БД не вміють перевіряти ціну, тому підроблену (price/manualPrice/surcharge/discountAmt)
// перезаписуємо правильною і лишаємо слід: priceClientSent + priceCorrectedAt. Якщо надійно
// перевірити не можна (невідома послуга тощо) — не чіпаємо ціну, але ставимо priceCheck:"mismatch".
exports.enforceBookingPrice = onValueCreated(
  { ref: "bookings/{uid}/{bookingId}", region: "europe-west1" },
  async (event) => {
    const b = event.data.val();
    const { uid, bookingId } = event.params;
    // Лише записи, створені самим учнем (правила забороняють йому createdBy; статус — pending)
    // movedFrom — запис перенесено з картки-заглушки: ціну вже погоджено, не перераховуємо
    if (!b || b.createdBy || b.movedFrom || b.status !== "pending") return;
    if (uid === "personal" || uid === "admin" || uid.startsWith("guest_")) return;
    const ref = db.ref(`bookings/${uid}/${bookingId}`);
    // Час створення пише телефон учня — неправдоподібний замінюємо часом сервера (на ньому тримається строк оплати)
    const createdMs = Date.parse(event.time) || Date.now();
    if (!(Math.abs(Number(b.createdAt) - createdMs) < 10 * 60000)) await ref.update({ createdAt: createdMs }).catch(() => {});
    try {
      const [userSnap, svcSnap, daySnap, ubSnap] = await Promise.all([
        db.ref(`users/${uid}`).get(),
        db.ref("admin_data/services").get(),
        db.ref(`timeslots/${b.date}`).get(),
        b.rescheduledFrom ? db.ref(`bookings/${uid}`).get() : Promise.resolve(null),
      ]);
      const user = userSnap.val() || {};
      // Переносити можна лише майбутній урок: ціна давно проведеного для нового запису не діє
      const mine = Object.fromEntries(Object.entries(ubSnap?.val() || {}).filter(([, x]) => x?.date && x.time && kyivLocalToMs(x.date, x.time) > createdMs - 10 * 60000));
      const res = computeExpectedBookingPrice({
        booking: { ...b, id: bookingId }, user, services: svcSnap.val(), day: daySnap.val() || {}, userBookings: b.rescheduledFrom ? mine : null,
      });
      if (!res.ok) {
        console.warn(`enforceBookingPrice: unverifiable uid=${uid} booking=${bookingId} reason=${res.reason}`);
        await ref.update({ priceCheck: "mismatch", priceCheckReason: res.reason });
        return;
      }
      const patch = buildPricePatch(b, res);
      if (Object.keys(patch).length) {
        console.warn(`enforceBookingPrice: corrected uid=${uid} booking=${bookingId} client=${b.price} patch=${JSON.stringify(patch)}`);
        // Безкоштовний урок застосунок учня надсилає без ціни — це не підміна, попередження не потрібне
        await ref.update({ ...patch, ...(b.price == null && patch.price === 0 ? {} : { priceClientSent: b.price != null ? b.price : "none", priceCorrectedAt: Date.now() }) });
      }
      // Тривалість із запрошення черги (звільнився довший урок) — законна
      if (res.flags.includes("duration-mismatch")) {
        const offer = (await db.ref(`queue/${b.date}_${b.time}/entries/${uid}/offerDurationHours`).get()).val();
        if (Number(offer) === Number(b.durationHours)) res.flags.splice(res.flags.indexOf("duration-mismatch"), 1);
      }
      if (res.flags.length) await ref.update({ priceCheck: "mismatch", priceCheckReason: res.flags.join(",") });
    } catch (e) {
      console.error(`enforceBookingPrice failed uid=${uid} booking=${bookingId}`, e);
      await ref.update({ priceCheck: "mismatch", priceCheckReason: "error" }).catch(() => {});
    }
  }
);

// ─── Публічний агрегат черги (без ПІБ/телефонів) ───
// queue/*/entries учням недоступні (правила БД), а BookTab потребує лише кількість очікуючих
// і позицію → queue_counts/{date}/{time} = { n, at:[addedAt очікуючих, за зростанням] }.
async function buildQueueCountsFor(slotKey) {
  const snap = await db.ref(`queue/${slotKey}/entries`).get();
  const at = Object.values(snap.val() || {}).filter((e) => e && e.status === "waiting").map(orderOf).sort((a, c) => a - c);
  return at;
}
function splitSlotKey(slotKey) {
  const sep = slotKey.lastIndexOf("_");
  return { date: slotKey.slice(0, sep), time: slotKey.slice(sep + 1) };
}
exports.syncQueueCount = onValueWritten(
  { ref: "queue/{slotKey}/entries/{uid}", region: "europe-west1" },
  async (event) => {
    const { slotKey } = event.params;
    const { date, time } = splitSlotKey(slotKey);
    if (!date || !time) return;
    const at = await buildQueueCountsFor(slotKey);
    const target = db.ref(`queue_counts/${date}/${time}`);
    if (at.length) await target.set({ n: at.length, at });
    else await target.remove();
    const before = event.data?.before?.val();
    if (before?.status === "offered" && !event.data.after.val()) {
      await onOfferGone(slotKey, event.params.uid, before).catch((e) => console.error("onOfferGone:", e));
    }
  }
);

// Раз на 10 хв повністю перебудовує queue_counts з queue (самовідновлення після гонок тригерів
// і початкове заповнення для черг, що існували до впровадження).
exports.reconcileQueueCounts = onSchedule({ schedule: "every 10 minutes", region: "europe-west1" }, async () => {
  const snap = await db.ref("queue").get();
  const out = {};
  for (const [slotKey, node] of Object.entries(snap.val() || {})) {
    const { date, time } = splitSlotKey(slotKey);
    if (!date || !time) continue;
    const at = Object.values(node?.entries || {}).filter((e) => e && e.status === "waiting").map(orderOf).sort((a, c) => a - c);
    if (!at.length) continue;
    (out[date] = out[date] || {})[time] = { n: at.length, at };
  }
  await db.ref("queue_counts").set(Object.keys(out).length ? out : null);
});

// Нормалізує телефон до того ж канонічного формату, що пише клієнт при
// реєстрації (webOlhaDriveClient/src/utils/format.js normalizePhone) —
// порівняння просто цифрами ("0671234567" vs "380671234567") false-negative
// ловило, бо адмін типово вводить номер у локальному форматі з 0, а не +380.
function normPhone(p) {
  const digits = (p || "").replace(/\D/g, "");
  if (digits.length === 9) return `380${digits}`;
  if (digits.length === 10 && digits.startsWith("0")) return `380${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith("380")) return digits;
  return digits;
}

function normName(n) {
  return (n || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function normEmail(e) {
  return (e || "").trim().toLowerCase();
}

// Учень, доданий вручну адміном (картка учня без .profile), запросив
// себе через посилання ("🔗 Запросити" в картці учня) або просто
// самостійно зареєструвався — зіставляємо з такою заглушкою по черзі:
// invite-токен → телефон → email → ПІБ (лише коли збіг однозначний,
// за телефоном і поштою карток може бути кілька, за ПІБ — рівно 1 кандидат). Далі зливаємо операційні поля (знижку/фікс.ціну/
// нотатки/години/VIP/медалі) в щойно зареєстрований акаунт і переносимо
// bookings/{oldKey}/* -> bookings/{uid}/* — інакше урок, записаний
// адміном ДО реєстрації учня, лишався б невидимим у кабінеті клієнта.
// Телефон і пошта, які учень справді підтвердив (вхід через SMS / Google), — з Firebase Auth.
// Телефон з анкети (profile.phone) учень вписує сам, тож він НЕ доказ, що номер його.
async function verifiedIdentity(uid) {
  try {
    const u = await admin.auth().getUser(uid);
    return { phone: normPhone(u.phoneNumber), email: u.emailVerified ? normEmail(u.email) : "" };
  } catch {
    return { phone: "", email: "" };
  }
}

async function mergeInvitedStudentRecord(uid, profile) {
  try {
    let oldKey = null;
    const token = profile?.inviteToken;
    if (token) {
      const invite = (await db.ref(`invites/${token}`).get()).val();
      // Картку могли вже видалити чи приєднати — тоді шукаємо як без запрошення
      const card = invite?.studentKey ? (await db.ref(`users/${invite.studentKey}`).get()).val() : null;
      if (card && !card.profile) oldKey = invite.studentKey;
    }

    if (!oldKey) {
      const usersVal = (await db.ref("users").get()).val() || {};
      const placeholders = Object.entries(usersVal).filter(([key, u]) => key !== uid && !u.profile);

      const find = (predicate) => placeholders.filter(([, u]) => u && predicate(u)).map(([key]) => key);
      const phone = normPhone(profile?.phone), email = normEmail(profile?.email), name = normName(profile?.name);

      // Кандидати за анкетою (телефон → пошта → ім'я). Карток з одним номером чи поштою може бути кілька — це та сама людина.
      // За ім'ям — лише однозначний збіг
      let keys = [], by = null;
      if (phone) { keys = find((u) => normPhone(u.phone) === phone); by = "phone"; }
      if (!keys.length && email) { keys = find((u) => normEmail(u.email) === email); by = "email"; }
      if (!keys.length && name) { keys = find((u) => normName(u.name) === name); by = "name"; if (keys.length > 1) keys = []; }

      if (keys.length) {
        // Зливаємо автоматично лише за підтвердженим номером/поштою. Інакше хто завгодно, вписавши
        // чужий телефон чи ім'я, забрав би чужі записи, знижку й нотатки інструктора.
        const v = await verifiedIdentity(uid);
        const trusted = (by === "phone" && v.phone === phone) || (by === "email" && v.email === email);
        if (trusted) {
          for (const key of keys.slice(1)) await mergeStubInto(uid, key);
          oldKey = keys[0];
        } else {
          await db.ref(`users/${uid}/mergeCandidate`).set({ key: keys[0], by, at: Date.now() }).catch(() => {});
          console.log(`mergeInvitedStudentRecord: ${uid} схожий на ${keys[0]} (${by}, не підтверджено) — чекає на адміна`);
          return { candidate: keys[0], by };
        }
      }
    }

    if (token) await db.ref(`invites/${token}`).remove().catch(() => {});
    if (!oldKey || oldKey === uid) return;
    await mergeStubInto(uid, oldKey);
  } catch (e) {
    console.error("mergeInvitedStudentRecord failed:", e);
  }
}

const joinNotes = (...list) => [...new Set(list.map((x) => String(x || "").trim()).filter(Boolean))].join("\n");

// Нотатки інструктора зі старого місця (users/{uid}/notes, його бачить сам учень) — у закриту частину бази.
// Лише після вдалого бекапу. Повторюється щодня: стара відкрита вкладка адмінки ще може писати по-старому.
async function moveStudentNotes() {
  const [users, priv] = await Promise.all(["users", "admin_data/studentNotes"].map(async (p) => (await db.ref(p).get()).val() || {}));
  const upd = {};
  let moved = 0;
  for (const [uid, u] of Object.entries(users)) {
    if (u?.notes === undefined) continue;
    upd[`users/${uid}/notes`] = null;
    const all = joinNotes(priv[uid], u.notes);
    if (all && all !== priv[uid]) { upd[`admin_data/studentNotes/${uid}`] = all; moved++; }
  }
  if (Object.keys(upd).length) await db.ref().update(upd);
  if (moved) await pushAdmin("🔒 Нотатки про учнів перенесено", `У закриту частину бази: ${moved}. Учні їх більше не бачать.`).catch(() => {});
  return moved;
}

// Відвідування застосунку (visits, пише клієнт) старші за 90 днів — прибираємо
async function pruneVisits(now = Date.now()) {
  const all = (await db.ref("visits").get()).val() || {};
  const upd = Object.fromEntries(Object.entries(all).filter(([, v]) => !(Number(v?.last) > now - 90 * 864e5)).map(([k]) => [`visits/${k}`, null]));
  if (Object.keys(upd).length) await db.ref().update(upd);
  return Object.keys(upd).length;
}

// Переносить «заглушку» адміна (users/{oldKey} без profile) у зареєстрований акаунт uid
async function mergeStubInto(uid, oldKey) {
  const old = (await db.ref(`users/${oldKey}`).get()).val();
  // Захист: зливаємо тільки із "заглушки" адміна (без .profile) —
  // ніколи не чіпаємо чужий реальний зареєстрований акаунт.
  if (!old || old.profile) return false;

  const cur = (await db.ref(`users/${uid}`).get()).val() || {};
  const patch = {};
  const put = (f, v) => { if (v !== undefined && v !== null) patch[`users/${uid}/${f}`] = v; };
  // Те, що інструктор уже заповнив у картці учня, порожнім чи іншим значенням із заглушки не затираємо
  ["discount", "customPrice", "hours", "hoursOffset", "slotColor"].forEach((f) => { if (!cur[f]) put(f, old[f]); });
  ["isVip", "noIntervalLimit", "blocked"].forEach((f) => { if (cur[f] !== undefined || old[f] !== undefined) put(f, !!(cur[f] || old[f])); });
  if (!cur.payRequired) { put("payRequired", old.payRequired); put("payRequiredAt", old.payRequiredAt); }
  // Нотатки інструктора — у закритій частині бази (users/{uid} учень може прочитати)
  const priv = (await db.ref("admin_data/studentNotes").get()).val() || {};
  const notes = joinNotes(priv[uid], cur.notes, priv[oldKey], old.notes);
  if (notes) patch[`admin_data/studentNotes/${uid}`] = notes;
  patch[`admin_data/studentNotes/${oldKey}`] = null;
  patch[`users/${uid}/notes`] = null;
  put("createdAt", Math.min(...[cur.createdAt, old.createdAt].map(Number).filter((x) => x > 0)) || undefined);
  if (patch[`users/${uid}/createdAt`] === Infinity) delete patch[`users/${uid}/createdAt`];
  if (old.badges) put("badges", { ...old.badges, ...(cur.badges || {}) });
  ["maneuverCounts", "maneuverSuccessCounts"].forEach((f) => {
    if (!old[f]) return;
    const sum = { ...(cur[f] || {}) };
    Object.entries(old[f]).forEach(([k, v]) => { sum[k] = (Number(sum[k]) || 0) + (Number(v) || 0); });
    put(f, sum);
  });
  patch[`users/${oldKey}`] = null;
  patch[`users/${uid}/profile/inviteToken`] = null;
  patch[`users/${uid}/mergeCandidate`] = null;

  // Переносимо (не копіюємо) усі бронювання заглушки на реальний акаунт.
  const oldBookings = (await db.ref(`bookings/${oldKey}`).get()).val() || {};
  Object.entries(oldBookings).forEach(([bookingId, booking]) => {
    // movedFrom — onBookingChanged не вважає перенесений запис новим (без push і без блокування скасованих)
    patch[`bookings/${uid}/${bookingId}`] = { ...booking, movedFrom: oldKey };
    patch[`bookings/${oldKey}/${bookingId}`] = null;
  });

  await db.ref().update(patch);
  console.log(`mergeStubInto: merged ${oldKey} -> ${uid}, ${Object.keys(oldBookings).length} booking(s) moved`);
  return true;
}

// Новий учень зареєструвався (заповнив анкету) — сповіщаємо адміна
exports.onNewStudentRegistered = onValueCreated(
  { ref: "users/{uid}/profile", region: "europe-west1" },
  async (event) => {
    const profile = event.data.val();
    const { uid } = event.params;
    const m = await mergeInvitedStudentRecord(uid, profile);
    const name  = profile?.name  || "Новий учень";
    const phone = profile?.phone || "";
    console.log(`onNewStudentRegistered: uid=${uid} name="${name}"`);
    const hint = m?.candidate ? " · схожий на існуючого учня — перевірте картку" : "";
    await pushAdmin("🎉 Новий учень", (phone ? `${name} · ${phone}` : name) + hint, {
      url: buildAdminLink("https://admin.olhadrive.kiev.ua", { uid }),
    });
    await sendActiveTemplates(uid, "auto_welcome", { "ім'я": name }).catch(() => {});
  }
);

// Кнопка "Запросити": записує offeredTo/{uid} і пушить студента
exports.onQueueInvite = onValueUpdated(
  { ref: "queue/{slotKey}/entries/{uid}", region: "europe-west1" },
  async (event) => {
    const before = event.data.before.val();
    const after  = event.data.after.val();
    // Повторне запрошення адміном того, хто вже був запрошений, — це нове offeredAt
    if (!after || after.status !== "offered" || (before?.status === "offered" && before.offeredAt === after.offeredAt)) return;

    const uid     = event.params.uid;
    const slotKey = event.params.slotKey; // "2026-06-10_09:00"
    const sep = slotKey.lastIndexOf("_");
    const date = slotKey.slice(0, sep);
    const time = slotKey.slice(sep + 1);
    if (!date || !time) return;
    const slotId = `slot${time.replace(":", "")}`;

    // Час зайнятий або вже минув — «слот зарезервовано» було б неправдою: повертаємо в чергу без push
    const slotNow = (await db.ref(`timeslots/${date}/${slotId}`).get()).val();
    if (slotNow?.available === false || slotNow?.adminBlocked === true || !(kyivLocalToMs(date, time) > Date.now())) {
      await db.ref(`queue/${slotKey}/entries/${uid}`).update({ status: "waiting", offeredAt: null, offerDurationHours: null }).catch(() => {});
      return;
    }

    // Додаємо uid до offeredTo зі строком дії (перший → теж залишається)
    const until = Date.now() + OFFER_WINDOW_MS;
    // «Розсилка»: запрошення отримали всі в черзі одразу — «зарезервовано для вас» було б неправдою
    const others = Object.entries(slotNow?.offeredTo || {}).some(([u, o]) => u !== uid && Number(o?.until) > Date.now());
    const shared = others || (await db.ref("admin_settings/queueBroadcast").get()).val() === true;
    await db.ref(`timeslots/${date}/${slotId}/offeredTo/${uid}`).set({ until }).catch(() => {});
    await refreshHold(date, slotId, after.offerDurationHours || after.durationHours || 1).catch((e) => console.error("refreshHold:", e));

    // In-app сповіщення: клієнт підписаний на цей шлях. Якщо запрошення
    // прийшло від скасування конкретного уроку — offerDurationHours несе
    // його тривалість, щоб бронювання з черги зайняло стільки ж часу.
    await db.ref(`users/${uid}/queueOffers/${slotKey}`).set({
      date, time, until, slotKey,
      ...(after.offerDurationHours ? { durationHours: after.offerDurationHours } : {}),
      ...(shared ? { shared: true } : {}),
    }).catch(() => {});

    const url = `https://olhadrive.kiev.ua/cabinet?date=${date}&time=${encodeURIComponent(time)}`;
    const pushTitle = shared ? "🎉 Звільнилось місце!" : "🎉 Слот зарезервовано для вас!";
    const pushBody = `${new Date(date + "T12:00:00Z").toLocaleDateString("uk", { day: "numeric", month: "long", timeZone: "Europe/Kyiv" })} о ${time} — ${shared ? "дістанеться тому, хто підтвердить першим" : "у вас 30 хвилин, щоб записатись"}`;
    await pushStudent(uid, pushTitle, pushBody, { url, date, time, slotKey });
    await saveNotification(uid, pushTitle, pushBody, "queue_offer");

    await pushAdmin("⏳ Слот запропоновано з черги", `${after.name || "Учень"} · ${date} о ${time}`, {
      url: buildAdminLink("https://admin.olhadrive.kiev.ua", { date, time, uid }),
    });
  }
);


// Кожні 10 хв: для кожного спроченого offeredTo → запрошує наступного
// (першому резерв залишається — він може й надалі записатися)
exports.cascadeQueueInvites = onSchedule({ schedule: "every 10 minutes", region: "europe-west1" }, async () => {
  const now = Date.now();
  const slotsSnap = await db.ref("timeslots").get();
  const data = slotsSnap.val() || {};

  for (const [date, dateSlots] of Object.entries(data)) {
    if (!dateSlots || typeof dateSlots !== "object") continue;
    for (const [slotId, slot] of Object.entries(dateSlots)) {
      // Резерв скінчився — прибираємо, щоб відкриті сторінки учнів одразу показали місце вільним
      if (slot.hold && !(Number(slot.hold.until) > now)) {
        await db.ref(`timeslots/${date}/${slotId}/hold`).transaction((h) => (h && Number(h.until) > Date.now() ? undefined : null)).catch(() => {});
      }
      if (!slot.offeredTo) continue;
      if (slot.available === false) continue; // слот вже зайнятий

      const time = slot.time;
      if (!time) continue;
      const slotKey = `${date}_${time}`;

      const expiredUids = [];
      for (const [uid, offer] of Object.entries(slot.offeredTo)) {
        if (offer.until < now) expiredUids.push(uid);
      }

      // Поки чиєсь запрошення ще діє — чекаємо, наступного не кличемо
      if (!expiredUids.length || expiredUids.length < Object.keys(slot.offeredTo).length) continue;

      // Всі хто вже отримав запрошення (offered/expired) — щоб не повторювати
      const alreadyOfferedSnap = await db.ref(`queue/${slotKey}/entries`).get();
      const alreadyOffered = alreadyOfferedSnap.exists()
        ? Object.entries(alreadyOfferedSnap.val())
            .filter(([, e]) => e.status === "offered" || e.status === "booked")
            .map(([uid]) => uid)
        : [];

      // Запрошуємо наступного (першому резерв НЕ видаляємо)
      // Тривалість звільненого уроку — та сама, що пропонували попередньому
      const last = Object.values(alreadyOfferedSnap.val() || {}).filter((e) => e?.status === "offered").sort((a, b) => (b.offeredAt || 0) - (a.offeredAt || 0))[0];
      await inviteNextInQueue(slotKey, alreadyOffered, last?.offerDurationHours || null, { sameRound: true });
    }
  }
});

// Адмін відкрив заблокований слот → запрошуємо першого в черзі
exports.onAdminSlotOpened = onValueWritten(
  { ref: "timeslots/{date}/{slotId}", region: "europe-west1" },
  async (event) => {
    const before = event.data.before?.val();
    const after  = event.data.after?.val();
    if (!before || !after) return;
    // Тригер тільки: adminBlocked true → false, available → true
    if (before.adminBlocked !== true) return;
    if (after.adminBlocked !== false || after.available !== true) return;

    const { date, slotId } = event.params;
    let time = after.time;
    if (!time) {
      const m = slotId.match(/^slot(\d{2})(\d{2})$/);
      if (!m) return;
      time = `${m[1]}:${m[2]}`;
    }

    const slotKey = `${date}_${time}`;
    await inviteNextInQueue(slotKey);
  }
);

// Runs every hour — unlocks VIP slots within 48h and sends push to all non-VIP students
exports.unlockVipSlots = onSchedule({ schedule: "every 1 hours", region: "europe-west1" }, async () => {
  const now = Date.now();
  const threshold = now + 48 * 60 * 60 * 1000;

  const slotsSnap = await db.ref("timeslots").get();
  const slotsData = slotsSnap.val() || {};
  const updates = {};
  let unlocked = false;

  for (const [date, dateSlots] of Object.entries(slotsData)) {
    if (!dateSlots || typeof dateSlots !== "object") continue;
    for (const [slotId, slot] of Object.entries(dateSlots)) {
      if (!slot.vipOnly || slot.available === false) continue;
      const time = slot.time;
      if (!time) continue;
      const slotMs = kyivLocalToMs(date, time);
      if (slotMs > now && slotMs <= threshold) {
        updates[`timeslots/${date}/${slotId}/vipOnly`] = false;
        unlocked = true;
      }
    }
  }

  if (!unlocked) return;
  // Сповіщення — через ту саму чергу, що й «Звільнився слот»: діє перемикач у Налаштуваннях,
  // тиша 23:00–6:00, не частіше разу на 30 хв для учня і конкретні дата й час у тексті.
  // Раніше кожне щогодинне розблокування окремо слало «З'явились нові слоти!» усім, включно із заблокованими.
  const pushOff = (await db.ref("admin_settings/slotFreedPushEnabled").get()).val() === false;
  for (const k of Object.keys(updates)) {
    const [, date, slotId] = k.split("/");
    const s = { ...slotsData[date][slotId], vipOnly: false };
    if (!pushOff && openToAll(date, s)) updates[`slotFreedQueue/${date}_${s.time}`] = { date, time: s.time, sendAfter: now };
  }
  await db.ref().update(updates);
});

// Чи варто кликати на слот усіх: не минулий, не VIP, не «лише приватні», не закритий
const openToAll = (date, s) => !!s.time && !s.vipOnly && !s.privateOnly && !s.adminBlocked && !s.personal && kyivLocalToMs(date, s.time) > Date.now();

// Слот у найближчі 10 днів звільнився → ставимо в чергу, пуш через 5 хв
exports.onSlotFreed = onValueWritten(
  { ref: "timeslots/{date}/{slotId}", region: "europe-west1" },
  async (event) => {
    const before = event.data.before?.val();
    const after  = event.data.after?.val();

    // Перехід до available: true (звільнився або з'явився новий слот)
    if (before?.available === true) return; // вже був вільний — не дублюємо
    if (!after || after.available !== true) return;

    const enabledSnap = await db.ref("admin_settings/slotFreedPushEnabled").get();
    if (enabledSnap.exists() && enabledSnap.val() === false) return;

    const { date, slotId } = event.params;
    if (!openToAll(date, after)) return;

    // Тільки найближчі 10 днів (рахуємо від київської дати: сервер живе в UTC, уночі це ще «вчора»)
    const todayKyiv = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kiev" }).format(new Date());
    const diffDays = Math.round((Date.parse(date + "T00:00:00Z") - Date.parse(todayKyiv + "T00:00:00Z")) / 86400000);
    if (diffDays < 0 || diffDays > 10) return;

    const time = after.time;
    if (!time) return;

    const slotKey = `${date}_${time}`;
    // Записуємо в чергу — пуш відправиться через 5 хв якщо слот ще вільний
    await db.ref(`slotFreedQueue/${slotKey}`).set({
      date, time, sendAfter: Date.now() + 5 * 60 * 1000,
    }).catch(() => {});

    // Скасувати phone-only бронювання якщо слот звільнився адміном
    const slotBookingSnap = await db.ref(`slotBookings/${date}/${slotId}`).get();
    if (slotBookingSnap.exists()) {
      const { phone, bookingId } = slotBookingSnap.val();
      if (phone && bookingId) {
        await db.ref(`bookings_by_phone/${phone}/${bookingId}`).update({
          status: "cancelled", cancelledAt: Date.now(), cancelledBy: "admin"
        }).catch(() => {});
        await db.ref(`slotBookings/${date}/${slotId}`).remove().catch(() => {});
      }
    }
  }
);

// Кожну хвилину: відправляємо відкладені пуші про звільнені слоти
exports.flushSlotFreedQueue = onSchedule(
  { schedule: "every 1 minutes", region: "europe-west1" },
  async () => {
    // Тихі години 23:00–6:00 за Києвом
    const kyivHour = parseInt(new Date().toLocaleString("uk", { timeZone: "Europe/Kiev", hour: "2-digit", hour12: false }), 10);
    if (kyivHour >= 23 || kyivHour < 6) return;

    const snap = await db.ref("slotFreedQueue").get();
    if (!snap.exists()) return;
    const now = Date.now();

    const tasks = [];
    snap.forEach(entry => {
      const val = entry.val();
      if (val && val.sendAfter <= now) tasks.push({ key: entry.key, ...val });
    });
    if (!tasks.length) return;

    // Всі студенти з увімкненими push-сповіщеннями
    const tokenSnap = await db.ref("studentTokens").get();
    const users = (await db.ref("users").get()).val() || {};
    const notifyUids = (tokenSnap.exists() ? Object.keys(tokenSnap.val()) : []).filter((uid) => users[uid]?.blocked !== true); // заблокованим — не шлемо
    if (!notifyUids.length) return;

    // Rate-limit: не слати одному студенту частіше ніж раз на 30 хвилин
    const lastNotifSnap = await db.ref("lastSlotNotif").get();
    const lastNotifData = lastNotifSnap.val() || {};
    const RATE_LIMIT_MS = 30 * 60 * 1000;

    for (const { key, date, time } of tasks) {
      const slot = (await db.ref(`timeslots/${date}/${slotIdOf(time)}`).get()).val();
      // Місце тримається для запрошеного з черги — загальну розсилку відкладаємо. Запас 11 хв: за цей час
      // cascadeQueueInvites (кожні 10 хв) встигає покликати наступного, і тоді розсилка чекає ще.
      const held = Math.max(activeUntil(slot?.offeredTo, now), Number(slot?.hold?.until) || 0);
      if (slot?.available === true && held > now) {
        await db.ref(`slotFreedQueue/${key}/sendAfter`).set(held + 11 * 60 * 1000).catch(() => {});
        continue;
      }
      await db.ref(`slotFreedQueue/${key}`).remove().catch(() => {});

      // Перевіряємо що слот ще вільний
      if (!slot || slot.available !== true || !openToAll(date, slot)) continue;

      const slotDate = new Date(date + "T00:00:00");
      const dateFormatted = slotDate.toLocaleDateString("uk", { day: "numeric", month: "long", weekday: "short" });
      // Broadcast на всіх учнів — беремо текст першого активного шаблону
      // auto_queue (без запису в чат, щоб не заспамити чат усіх учнів)
      const tpl = await getActiveTemplateText("auto_queue", { "дата": dateFormatted, "час": time }).catch(() => null);
      if (tpl === "off") continue;
      const title = tpl?.title || "🚗 Звільнився слот!";
      const url   = `https://olhadrive.kiev.ua/cabinet?date=${date}`;

      for (const uid of notifyUids) {
        if (lastNotifData[uid] && now - lastNotifData[uid] < RATE_LIMIT_MS) continue;
        const body = tpl ? tpl.bodyFor(users[uid]?.profile?.name || users[uid]?.name || "Учень") : `${dateFormatted} о ${time} — є вільне місце`;
        const sent = await pushStudent(uid, title, body, { url, date, time }).catch(() => false);
        if (!sent) continue; // токен мертвий/не знайдено — не займаємо rate-limit слот даремно
        await saveNotification(uid, title, body, "slot_freed").catch(() => {});
        lastNotifData[uid] = now;
        await db.ref(`lastSlotNotif/${uid}`).set(now).catch(() => {});
      }
    }
  }
);

// Відправляє відкладені повідомлення про перенос уроку (дебаунс 1 хвилина)
exports.flushRescheduleQueue = onSchedule(
  { schedule: "every 1 minutes", region: "europe-west1" },
  async () => {
    const now = Date.now();
    // Час, звільнений перенесенням адміном, — пропонуємо черзі
    for (const [key, f] of Object.entries((await db.ref("freedByMove").get()).val() || {})) {
      if (f && f.sendAfter > now) continue;
      await db.ref(`freedByMove/${key}`).remove();
      if (f) await offerFreedTimeToQueue(f).catch((e) => console.error("offerFreedTimeToQueue:", e));
    }
    const snap = await db.ref("rescheduleQueue").get();
    if (!snap.exists()) return;
    const tasks = [];
    snap.forEach(userSnap => {
      const uid = userSnap.key;
      userSnap.forEach(bookingSnap => {
        const entry = bookingSnap.val();
        if (entry && entry.sendAfter <= now) {
          tasks.push({ uid, bookingId: bookingSnap.key, body: entry.body });
        }
      });
    });
    await Promise.all(tasks.map(async ({ uid, bookingId, body }) => {
      // Перенесли й одразу скасували — учень уже отримав «скасовано», «перенесено» лише заплутає
      const st = (await db.ref(`bookings/${uid}/${bookingId}/status`).get()).val();
      if (!st || st === "cancelled") { await db.ref(`rescheduleQueue/${uid}/${bookingId}`).remove(); return; }
      await pushStudent(uid, "🔄 Урок перенесено", body, { url: "https://olhadrive.kiev.ua/cabinet/bookings" });
      await saveNotification(uid, "🔄 Урок перенесено", body, "booking_rescheduled");
      await db.ref(`rescheduleQueue/${uid}/${bookingId}`).remove();
      console.log(`flushRescheduleQueue: sent to uid=${uid} bookingId=${bookingId}`);
    }));
  }
);

// Студент надіслав повідомлення → пуш адміну
exports.onStudentMessage = onValueCreated(
  { ref: "chats/{uid}/{msgId}", region: "europe-west1" },
  async (event) => {
    const msg = event.data.val();
    if (!msg || msg.from !== "student") return;

    const { uid } = event.params;
    // Загальний чат (uid="general") кладе ім'я прямо в повідомлення —
    // users/general/profile не існує, тож інакше завжди був би "Студент".
    let name = msg.name;
    if (!name) {
      const profileSnap = await db.ref(`users/${uid}/profile`).get();
      name = profileSnap.val()?.name || "Студент";
    }

    const text = msg.text || "";
    await pushAdmin(`💬 ${name}`, text.length > 100 ? text.slice(0, 100) + "…" : text, { url: `https://admin.olhadrive.kiev.ua/?chat=${encodeURIComponent(uid)}` });
  }
);

// Адмін надіслав повідомлення (ручний чат, розсилка, ручна відправка
// шаблону з вкладки "Шаблони") → пуш учню. Раніше такого тригера не було
// взагалі — ці повідомлення лише записувались у chats/{uid}, а push
// студенту ніколи не йшов. auto:true пропускаємо — ті повідомлення вже
// отримали власний push з sendActiveTemplates (auto_confirm/auto_cancel),
// інакше учень отримав би два пуші на одне й те саме повідомлення.
exports.onInstructorMessage = onValueCreated(
  { ref: "chats/{uid}/{msgId}", region: "europe-west1" },
  async (event) => {
    const msg = event.data.val();
    if (!msg || msg.from !== "admin" || msg.auto) return;

    const { uid } = event.params;
    if (uid === "general") return;

    const text = msg.text || "";
    if (!text) return;
    await pushStudent(uid, "💬 Інструктор", text.length > 100 ? text.slice(0, 100) + "…" : text, {
      url: "https://olhadrive.kiev.ua/cabinet/chat",
    });
  }
);

// Повідомлення учню з його картки в адмінці (кнопка 📢): push + запис у «Сповіщеннях» учня
exports.onAdminPush = onValueCreated(
  { ref: "adminPush/{pushId}", region: "europe-west1" },
  async (event) => {
    const req = event.data.val() || {};
    if (req.uid && req.body) {
      await pushStudent(req.uid, req.title || "Повідомлення", req.body, {}).catch(() => false);
      await saveNotification(req.uid, req.title || "Повідомлення", req.body, "template").catch(() => {});
    }
    await db.ref(`adminPush/${event.params.pushId}`).remove().catch(() => {});
  }
);

// Ручна відправка шаблону з каналом "push" (вкладка "Шаблони") — учень
// отримує лише push-сповіщення, без запису повідомлення в чат. Клієнт
// пише в цей тимчасовий вузол, функція шле push і одразу прибирає запис.
exports.onTemplatePush = onValueCreated(
  { ref: "templatePush/{uid}/{pushId}", region: "europe-west1" },
  async (event) => {
    const req = event.data.val();
    const { uid, pushId } = event.params;
    if (req && req.title) {
      await pushStudent(uid, req.title, req.body || "", {});
      await saveNotification(uid, req.title, req.body || "", "template").catch(() => {});
    }
    await db.ref(`templatePush/${uid}/${pushId}`).remove().catch(() => {});
  }
);

// За скільки годин нагадувати: Налаштування → Авто-повідомлення (admin_settings/autoReminders).
// Нічого не збережено — 24 і 2 год, як було завжди. Усі вимкнені — нагадувань немає.
function reminderHoursList(raw) {
  const list = Array.isArray(raw) ? raw : Object.values(raw || {});
  if (!list.length) return [24, 2];
  return [...new Set(list.filter((r) => r && r.enabled === true).map((r) => Math.round(Number(r.hoursBefore))).filter((h) => h >= 1 && h <= 168))];
}

// Поріг нагадування потрапив у тихі години (23:00–6:00) — переносимо на 22:00 перед ними
function eveningIfNight(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kiev", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms + 15 * 60000)).map((x) => [x.type, x.value]));
  const hour = Number(p.hour);
  if (hour >= 6 && hour < 23) return ms;
  const d = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`);
  if (hour < 6) d.setUTCDate(d.getUTCDate() - 1);
  return kyivLocalToMs(d.toISOString().slice(0, 10), "22:00");
}

// Кожні 5 хв: нагадування перед уроком (за скільки годин — reminderHoursList). Раніше запуск був раз на годину з
// вікном ±30 хв — тому "за 2 год" могло прийти за 2г25хв до уроку. Тепер вікна вузькі:
// надсилаємо, щойно до уроку лишилось ≤24г / ≤2г (і не раніше ніж 23г / 1г45хв).
exports.sendLessonReminders = onSchedule(
  { schedule: "every 5 minutes", region: "europe-west1" },
  async () => {
    const now = Date.now();
    const kyivHour = parseInt(
      new Date().toLocaleString("uk", { timeZone: "Europe/Kiev", hour: "2-digit", hour12: false }), 10
    );

    const [activeSnap, tokenSnap] = await Promise.all([
      db.ref("activeStudents").get(),
      db.ref("studentTokens").get(),
    ]);
    const allUids = new Set([
      ...(activeSnap.exists() ? Object.keys(activeSnap.val()) : []),
      ...(tokenSnap.exists() ? Object.keys(tokenSnap.val()) : []),
    ]);
    if (!allUids.size) return;

    const sentSnap = await db.ref("sentReminders").get();
    const sentData = sentSnap.val() || {};
    const updates = {};
    const reminderHours = reminderHoursList((await db.ref("admin_settings/autoReminders").get()).val());
    if (!reminderHours.length) return;

    for (const uid of allUids) {
      const [bSnap, profilePhoneSnap] = await Promise.all([
        db.ref(`bookings/${uid}`).get(),
        db.ref(`users/${uid}/profile/phone`).get(),
      ]);

      const bookingsObj = bSnap.exists() ? { ...bSnap.val() } : {};

      const rawPhone = (profilePhoneSnap.val() || "").replace(/\D/g, "");
      if (rawPhone) {
        const phoneBookingsSnap = await db.ref(`bookings_by_phone/${rawPhone}`).get();
        // Номер з анкети учень вписує сам — чужі записи за номером лише після підтвердження SMS
        if (phoneBookingsSnap.exists() && (await verifiedIdentity(uid)).phone === normPhone(rawPhone)) {
          Object.entries(phoneBookingsSnap.val()).forEach(([id, b]) => {
            if (!bookingsObj[id]) bookingsObj[id] = b;
          });
        }
      }

      if (!Object.keys(bookingsObj).length) continue;

      for (const [bookingId, b] of Object.entries(bookingsObj)) {
        if (!b || b.status === "cancelled" || b.cancelledBy) continue;
        if (!b.date || !b.time) continue;

        const lessonMs = kyivLocalToMs(b.date, b.time);
        const diffMs = lessonMs - now;
        if (!(diffMs > 0)) continue;

        const sent = sentData[uid]?.[bookingId] || {};
        const dateFmt = new Date(b.date + "T00:00:00").toLocaleDateString("uk", {
          day: "numeric", month: "long", weekday: "short",
        });

        // Тап по нагадуванню відкриває запис із кнопкою «Підтверджую» (клієнт: BookingsTab, ?confirm=)
        const confirmUrl = `https://olhadrive.kiev.ua/cabinet/bookings?confirm=${encodeURIComponent(bookingId)}`;

        for (const h of reminderHours) {
          const key = `r${h}`;
          if (sent[key]) continue;
          const long = h >= 12;
          // Вікно: за 12+ год — година від порога (якщо поріг уночі — надсилаємо ввечері, о 22:00), ближчі — 15 хв
          // Нічна тиша (23:00–6:00) — для всіх нагадувань за 3+ год: «за 6 год» до ранкового уроку не будить о 2-й ночі
          const plain = lessonMs - h * 3600000, due = h >= 3 ? eveningIfNight(plain) : plain;
          if (now < due || now > due + (long || due !== plain ? 60 : 15) * 60000) continue;
          if (h >= 3 && (kyivHour >= 23 || kyivHour < 6)) continue;
          const left = due === plain ? h : Math.max(1, Math.round(diffMs / 3600000)); // перенесли на вечір — до уроку більше, ніж h
          // Позначаємо "відправлено" лише якщо повідомлення реально дійшло — інакше
          // (немає токена/помилка) прапорець блокував би повторні спроби.
          const reminderVars = { "ім'я": b.studentName || "Учень", "дата": dateFmt, "час": b.time, ...(await lessonVars(uid, b)), lessonDate: b.date };
          let delivered = await sendActiveTemplates(uid, "auto_reminder", reminderVars, t => matchesReminderBucket(t, long ? 24 : 2), { url: confirmUrl }).catch(() => false);
          if (!delivered) {
            const title = long ? "🚗 Нагадування про урок" : `⏰ Урок через ${left} ${left % 10 === 1 && left !== 11 ? "годину" : left % 10 >= 2 && left % 10 <= 4 && (left < 10 || left > 20) ? "години" : "годин"}`;
            const body = `${h === 24 ? "Завтра " : ""}о ${b.time} — ${dateFmt}`;
            delivered = await pushStudent(uid, title, body, { url: confirmUrl }).catch(() => false);
            if (delivered) await saveNotification(uid, title, body, "reminder");
          }
          // Одразу, а не наприкінці: збій на іншому учневі не має повторювати вже надіслане
          if (delivered) await db.ref(`sentReminders/${uid}/${bookingId}/${key}`).set(true).catch(() => {});
        }
      }
    }

    if (Object.keys(updates).length) await db.ref("/").update(updates).catch(() => {});
  }
);

// Нагадування "з будильником" для особистих подій адміна (bookings/personal/*)
// з полем reminderHours. Раз на хвилину — при "За 15 хв"/"За 30 хв" вікно
// [0, reminderHours] само по собі не ширше за 15/30 хв, і перевірка раз на
// 15 хв (як було раніше) регулярно повністю проскакувала його між двома
// тіками, залежно від фази — нагадування мовчки не приходило.
exports.sendPersonalEventReminders = onSchedule(
  { schedule: "every 1 minutes", region: "europe-west1" },
  async () => {
    const now = Date.now();
    const snap = await db.ref("bookings/personal").get();
    if (!snap.exists()) return;

    const updates = {};
    for (const [id, ev] of Object.entries(snap.val())) {
      if (!ev || ev.status !== "personal" || ev.reminderSent || !ev.reminderHours) continue;
      if (!ev.date || !ev.time) continue;

      const startMs = kyivLocalToMs(ev.date, ev.time);
      const diffMs = startMs - now;
      if (!(diffMs > 0)) continue; // подія вже почалась або час битий

      const thresholdMs = ev.reminderHours * 3600000;
      if (diffMs <= thresholdMs) {
        const dateFmt = new Date(ev.date + "T00:00:00").toLocaleDateString("uk", {
          day: "numeric", month: "long", weekday: "short",
        });
        const ok = await pushAdmin(
          `⏰ ${ev.name || "Нагадування"}`,
          `${dateFmt} о ${ev.time}${ev.note ? " · " + ev.note : ""}`,
          { url: `https://admin.olhadrive.kiev.ua/?date=${ev.date}`, alarm: "1" }
        );
        if (ok) updates[`bookings/personal/${id}/reminderSent`] = true; // не дійшло — спробуємо ще раз за хвилину
      }
    }

    if (Object.keys(updates).length) await db.ref("/").update(updates).catch(() => {});
  }
);

// Ручна розсилка адміна → пуш УСІМ учням з увімкненими сповіщеннями
// (раніше — лише активним за останні 30 днів; обмеження прибрано за
// прямим запитом: розсилка про вільний слот має йти всім).
exports.onPushTask = onValueCreated(
  { ref: "push_tasks/{taskId}", region: "europe-west1" },
  async (event) => {
    const task = event.data.val();
    if (!task || task.status === "sent") return;
    const { date, slots, comment } = task;
    const taskId = event.params.taskId;

    // Адмін: «Нагадати ще раз» тим, хто не підтвердив присутність (targets: [{uid, bookingId}])
    if (task.kind === "confirmReminder") {
      const targets = Array.isArray(task.targets) ? task.targets : Object.values(task.targets || {});
      let sentCount = 0;
      for (const t of targets) {
        if (!t || !t.uid || !t.bookingId) continue;
        const b = (await db.ref(`bookings/${t.uid}/${t.bookingId}`).get()).val();
        // Уже підтвердив / скасовано — не турбуємо
        if (!b || b.status === "cancelled" || b.studentConfirmed) continue;
        const dateFmt = new Date(b.date + "T00:00:00").toLocaleDateString("uk", { day: "numeric", month: "long", weekday: "short" });
        const title = "🚗 Підтвердіть урок";
        const body = `${dateFmt} о ${b.time} — натисніть, щоб підтвердити`;
        const ok = await pushStudent(t.uid, title, body, {
          url: `https://olhadrive.kiev.ua/cabinet/bookings?confirm=${encodeURIComponent(t.bookingId)}`,
        }).catch(() => false);
        if (ok) { sentCount++; await saveNotification(t.uid, title, body, "reminder").catch(() => {}); }
      }
      await db.ref(`push_tasks/${taskId}`).update({ status: "sent", sentCount, sentAt: Date.now() });
      return;
    }

    const tokenSnap = await db.ref("studentTokens").get();
    const all = (await db.ref("users").get()).val() || {};
    const tokened = flattenStudentTokens(tokenSnap.val()).filter(({ uid }) => all[uid]?.blocked !== true); // заблокований однак не зможе записатись

    if (!tokened.length) {
      await db.ref(`push_tasks/${taskId}`).update({ status: "sent", sentCount: 0, sentAt: Date.now() });
      return;
    }

    const slotsArr = Array.isArray(slots) ? slots : Object.values(slots || {});
    const d = new Date(date + "T00:00:00");
    const dateFmt = d.toLocaleDateString("uk", { day: "numeric", month: "long", weekday: "short" });
    const slotsStr = slotsArr.filter(Boolean).join(" та ");
    const title = "🚗 Є вільний слот!";
    const body = `${dateFmt} о ${slotsStr}${comment ? " — " + comment : ""}`;
    const url = `https://olhadrive.kiev.ua/cabinet?date=${date}${slotsArr[0] ? `&time=${encodeURIComponent(slotsArr[0])}` : ""}`;

    let sentCount = 0;
    for (let i = 0; i < tokened.length; i += 500) {
      const batch = tokened.slice(i, i + 500);
      // Data-only push — title/body в data (клієнт читає payload.data),
      // без top-level/webpush "notification", інакше браузер показав би
      // сповіщення ще раз ДОДАТКОВО до showNotification() у SW (дубль).
      const res = await admin.messaging().sendEachForMulticast({
        tokens: batch.map(t => t.token),
        data: { title, body, url, date, time: slotsArr[0] || "" },
        webpush: { headers: WEBPUSH_HEADERS, fcmOptions: { link: url } },
      }).catch((e) => { console.error(`onPushTask send error: ${e.code} ${e.message}`); return { successCount: 0 }; });
      await cleanupMulticast(res, batch, "onPushTask"); // мертві токени (перевстановили застосунок) — прибрати
      sentCount += res?.successCount || 0;
    }

    const notifiedUids = [...new Set(tokened.map(({ uid }) => uid))];
    await Promise.all(notifiedUids.map(uid => saveNotification(uid, title, body, "slot_broadcast").catch(() => {})));
    await db.ref(`push_tasks/${taskId}`).update({ status: "sent", sentCount, sentAt: Date.now() });
  }
);

// Кожну хвилину: пуш-нагадування по нотатках дня з увімкненим дзвіночком (notify:true).
// Спрацьовує один раз, рівно в хвилину початку інтервалу (startMin), за київським часом.
exports.flushDayNoteReminders = onSchedule(
  { schedule: "every 1 minutes", region: "europe-west1" },
  async () => {
    const now = new Date();
    const kyivParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Kiev", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(now).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
    const dateStr = `${kyivParts.year}-${kyivParts.month}-${kyivParts.day}`;
    const nowMin = parseInt(kyivParts.hour, 10) * 60 + parseInt(kyivParts.minute, 10);

    const snap = await db.ref(`dayNotes/${dateStr}/notes`).get();
    console.log(`flushDayNoteReminders: dateStr=${dateStr} nowMin=${nowMin} notesExist=${snap.exists()}`);
    if (!snap.exists()) return;
    const notes = snap.val();

    for (const [key, note] of Object.entries(notes)) {
      console.log(`flushDayNoteReminders: note key=${key} startMin=${note.startMin} notify=${!!note.notify} notified=${!!note.notified}`);
      if (!note.notify || note.notified) continue;
      // Толерантне вікно замість точної рівності хвилини — "every 1 minutes"
      // у Cloud Scheduler іноді спрацьовує із затримкою (холодний старт,
      // джиттер), і точна рівність могла "проскочити" цільову хвилину,
      // назавжди залишаючи нагадування невідправленим.
      if (nowMin < note.startMin || nowMin > note.startMin + 5) continue;
      console.log(`flushDayNoteReminders: sending push for key=${key}`);
      const title = "🔔 Нагадування";
      const body = note.text || `Нотатка на ${dateStr}`;
      const ok = await pushAdmin(title, body, { url: `https://admin.olhadrive.kiev.ua/?date=${dateStr}`, alarm: "1" });
      if (ok) await db.ref(`dayNotes/${dateStr}/notes/${key}/notified`).set(true).catch(() => {});
    }
  }
);

// ─── Моніторинг помилок ──────────────────────────────────────────────
// POST /api/report-error (без авторизації — помилки можуть бути ще до входу). Захист: ліміт 20/хв
// за хешем IP, обрізання довжин, групування за відбитком (повтор лише збільшує лічильник).
// Дані — system/errorLog/{відбиток} (читає лише адмін, Налаштування → "Помилки").
exports.reportError = onRequest({ region: "europe-west1", cors: true }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ ok: false }); return; }
  try {
    let b = req.body || {};
    if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
    const message = String(b.message || "").trim().slice(0, 300);
    if (!message) { res.status(400).json({ ok: false }); return; }
    const app = b.app === "client" ? "client" : "admin";
    const stack = String(b.stack || "").slice(0, 1500);
    const url = String(b.url || "").replace(/[?#].*$/, "").slice(0, 160);
    const version = String(b.version || "").slice(0, 20);
    const ua = String(b.ua || req.get("user-agent") || "").slice(0, 160);
    const ip = String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
    const ipHash = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 16);
    const now = Date.now();
    // Адресу в X-Forwarded-For можна підробити — тому спершу загальна межа на всіх (відхилені запити не лишають у базі нічого)
    const total = await db.ref("system/errorRate/_all").transaction(cur => {
      const c = cur || { w: now, n: 0 };
      if (now - c.w > 60000) { c.w = now; c.n = 0; }
      if (c.n >= 100) return;
      c.n += 1;
      return c;
    });
    if (!total.committed) { res.status(429).json({ ok: false }); return; }
    const rate = await db.ref(`system/errorRate/${ipHash}`).transaction(cur => {
      const c = cur || { w: now, n: 0 };
      if (now - c.w > 60000) { c.w = now; c.n = 0; }
      if (c.n >= 20) return; // перевищено ліміт — скасовуємо транзакцію
      c.n += 1;
      return c;
    });
    if (!rate.committed) { res.status(429).json({ ok: false }); return; }
    const fp = crypto.createHash("sha1").update(`${app}|${message}|${stack.split("\n").slice(0, 2).join("|")}`).digest("hex").slice(0, 16);
    // Різних помилок зберігаємо до 500: далі лише лічильники вже відомих, щоб сторонній не роздув базу
    if (!(await db.ref(`system/errorLog/${fp}/last`).get()).exists()) {
      const n = Object.keys((await db.ref("system/errorLog").orderByKey().limitToFirst(500).get()).val() || {}).length;
      if (n >= 500) { res.status(200).json({ ok: true }); return; }
    }
    await db.ref(`system/errorLog/${fp}`).transaction(cur => (
      cur
        ? { ...cur, count: (cur.count || 1) + 1, last: now, version, url, ua }
        : { app, message, stack, url, version, ua, count: 1, first: now, last: now }
    ));
    res.status(200).json({ ok: true });
    console.error(`clientError [${app} ${version}] ${message}\n${stack}`);
  } catch (e) {
    console.error("reportError error:", e);
    if (!res.headersSent) res.status(500).json({ ok: false });
  }
});

// ─── Відвідування застосунку для «глазка» (visits) ───
// Клієнт шле сюди (через rewrite /api/visit), а не пише в базу сам: так сервер обмежує спам фейковими «гостями».
// Межі: нових пристроїв — до 50 на адресу і до 1000 на всіх за добу; один пристрій — не частіше разу на 20 с.
// uid учня — лише з перевіреного ID-токена; час — серверний.
const VISIT_ID = /^v[a-z0-9]{12,24}$/;
const VISIT_ROUTES = new Set([1, 3, 4, 5, 6, 7, 9, 10, 12, 13, 14, 15, 8041.1, 8041.2, 8041.3, 8041.4, 8041.5]);
async function visitBudget(key, max, day) {
  const r = await db.ref(`system/visitRate/${key}`).transaction((cur) => {
    const c = cur && cur.d === day ? cur : { d: day, n: 0 };
    if (c.n >= max) return;
    c.n += 1;
    return c;
  });
  return r.committed;
}
exports.recordVisit = onRequest({ region: "europe-west1", cors: true }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ ok: false }); return; }
  try {
    let b = req.body || {};
    if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
    const id = String(b.id || "");
    if (!VISIT_ID.test(id)) { res.status(400).json({ ok: false }); return; }
    const now = Date.now();
    const num = (v, lo, hi) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : lo; };
    let uid = null;
    const tok = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (tok) { try { uid = (await admin.auth().verifyIdToken(tok)).uid; } catch { uid = null; } }
    const ref = db.ref(`visits/${id}`);
    const old = (await ref.get()).val();
    if (old && now - (Number(old.last) || 0) < 20000 && !b.tr && (!uid || old.uid === uid)) { res.status(200).json({ ok: true }); return; }
    if (!old) {
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kiev" }).format(new Date(now));
      const ip = String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
      const ipHash = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 16);
      if (!(await visitBudget("_all", 1000, day)) || !(await visitBudget(ipHash, 50, day))) { res.status(429).json({ ok: false }); return; }
    }
    const prevN = Number(old?.n) || 0;
    const node = {
      first: Math.min(Number(old?.first) || now, num(b.first, 1700000000000, now)),
      last: now,
      n: Math.max(1, prevN, Math.min(num(b.n, 1, 1e6), prevN + 3)), // лічильник заходів не можна накрутити одним запитом
      dev: String(b.dev || "").slice(0, 40),
    };
    const u = uid || old?.uid; if (u) node.uid = u;
    const t = b.tr, ot = old?.tr;
    if (t && typeof t === "object" && VISIT_ROUTES.has(Number(t.r))) {
      const on = Number(ot?.n) || 0, ok0 = Number(ot?.ok) || 0;
      const n = Math.max(on, Math.min(num(t.n, 0, 1e6), on + 1));
      node.tr = { n, ok: Math.min(n, Math.max(ok0, Math.min(num(t.ok, 0, 1e6), ok0 + 1))), last: now, r: Number(t.r) };
    } else if (ot) node.tr = ot;
    await ref.set(node);
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error("recordVisit error:", e);
    if (!res.headersSent) res.status(500).json({ ok: false });
  }
});

// ─── Підписка учня на календар (.ics) ───
// calendarLink: учень (ID-токен Firebase) отримує своє секретне посилання; reset — відкликати старе й видати нове.
// calendarFeed: /cal/<токен>.ics — календар учня; викликається через rewrite хостингу клієнта.
// calFeeds/<токен> = uid — читає й пише лише функція (клієнтам закрито правилами за замовчуванням).
const CAL = { name: "OlhaDrive · уроки водіння", location: "Київ, вул. Верховинна, 44", domain: "olhadrive" };

exports.calendarLink = onRequest({ region: "europe-west1", cors: true }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ ok: false }); return; }
  try {
    const m = /^Bearer (.+)$/.exec(req.get("authorization") || "");
    if (!m) { res.status(401).json({ ok: false }); return; }
    const { uid } = await admin.auth().verifyIdToken(m[1]);
    let b = req.body || {};
    if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
    const tokRef = db.ref(`users/${uid}/calToken`);
    const old = (await tokRef.get()).val();
    if (old && TOKEN_RE.test(old) && b.reset !== true) { res.status(200).json({ ok: true, token: old }); return; }
    // Транзакція: два запити одночасно (запит наперед + натискання) отримують один і той самий токен
    const fresh = newCalToken();
    const tx = await tokRef.transaction((cur) => (cur && TOKEN_RE.test(cur) && (b.reset !== true || cur !== old) ? cur : fresh));
    const token = tx.snapshot.val();
    const upd = { [`calFeeds/${token}`]: uid };
    if (old && TOKEN_RE.test(old) && old !== token) upd[`calFeeds/${old}`] = null; // старе посилання перестає працювати
    await db.ref().update(upd);
    res.status(200).json({ ok: true, token });
  } catch (e) {
    const auth = String(e && e.code || "").startsWith("auth/");
    if (!auth) console.error("calendarLink error:", e);
    if (!res.headersSent) res.status(auth ? 401 : 500).json({ ok: false });
  }
});

exports.calendarFeed = onRequest({ region: "europe-west1" }, async (req, res) => {
  try {
    const token = tokenFromPath(req.path);
    const uid = token && (await db.ref(`calFeeds/${token}`).get()).val();
    if (!uid || typeof uid !== "string") { res.status(404).send("Not found"); return; }
    const [tokSnap, phoneSnap, fetchedSnap] = await Promise.all([
      db.ref(`users/${uid}/calToken`).get(), db.ref(`users/${uid}/profile/phone`).get(), db.ref(`users/${uid}/calFetchedAt`).get(),
    ]);
    // Учня видалено або посилання відкликано — старий токен більше не діє
    if (tokSnap.val() !== token) { res.status(404).send("Not found"); return; }
    const rawPhone = String(phoneSnap.val() || "").replace(/\D/g, "");
    // Записи за номером — лише якщо номер підтверджено через SMS (номер з анкети учень вписує сам)
    const phone = rawPhone && (await verifiedIdentity(uid)).phone === normPhone(rawPhone) ? rawPhone : "";
    const [own, byPhone] = await Promise.all([
      db.ref(`bookings/${uid}`).get(),
      phone ? db.ref(`bookings_by_phone/${phone}`).get() : Promise.resolve(null),
    ]);
    const list = [];
    for (const snap of [own, byPhone]) {
      const v = snap && snap.val();
      if (v && typeof v === "object") for (const [id, bk] of Object.entries(v)) if (bk && typeof bk === "object") list.push({ ...bk, id });
    }
    // Коли календар телефону востаннє забирав уроки — адмінка бачить, що підписка справді працює (не частіше раза на годину)
    const now = Date.now();
    if (!(Number(fetchedSnap.val()) > now - 3600e3)) db.ref(`users/${uid}/calFetchedAt`).set(now).catch(() => {});
    res.set("Content-Type", "text/calendar; charset=utf-8");
    res.set("Cache-Control", "private, max-age=300");
    res.status(200).send(buildIcs(list, { calName: CAL.name, location: CAL.location, domain: CAL.domain }));
  } catch (e) {
    console.error("calendarFeed error:", e);
    if (!res.headersSent) res.status(500).send("Error");
  }
});

// Кожні 3 години звіряє timeslots з активними записами (slotReconcile.js):
// видаляє «зайняті» слоти без запису і дописує зайнятість записам без неї.
// Діє лише на розбіжності, що трималися два прогони поспіль; кандидати й
// статус — в admin_data/slotReconcile (читає адмінка, Налаштування → Помилки).
exports.reconcileSlots = onSchedule({ schedule: "every 3 hours", region: "europe-west1", timeoutSeconds: 300 }, async () => {
  const { planSlotReconcile } = require("./slotReconcile");
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
  const [slotsSnap, bookingsSnap, prevSnap] = await Promise.all([
    db.ref("timeslots").orderByKey().startAt(today).get(),
    db.ref("bookings").get(),
    db.ref("admin_data/slotReconcile/candidates").get(),
  ]);
  // Ключі RTDB не можуть містити "/" — кандидати зберігаються як "date|slotId"
  const prev = {};
  for (const [k, v] of Object.entries(prevSnap.val() || {})) prev[k.replace("|", "/")] = v;
  const { updates, candidates, freed, blocked } = planSlotReconcile(slotsSnap.val() || {}, bookingsSnap.val() || {}, today, prev);
  if (Object.keys(updates).length) await db.ref("/").update(updates);
  const cand = {};
  for (const [k, v] of Object.entries(candidates)) cand[k.replace("/", "|")] = v;
  await db.ref("admin_data/slotReconcile").set({
    candidates: cand,
    status: { at: Date.now(), freed, blocked, pending: Object.keys(cand).length },
  });
  if (freed || blocked) {
    console.log(`reconcileSlots: freed=${freed} blocked=${blocked}`);
    // Розбіжність, що трималась два прогони, — ознака бага в логіці запису: повідомляємо адміна
    const dates = [...new Set(Object.keys(updates).map(k => k.split("/")[1]))].sort();
    const parts = [];
    if (freed) parts.push(`звільнено зайнятих без запису: ${freed}`);
    if (blocked) parts.push(`дописано зайнятість записам: ${blocked}`);
    await pushAdmin("🛠 Автозвірка слотів", `${parts.join(", ")}\nДати: ${dates.slice(0, 5).join(", ")}${dates.length > 5 ? "…" : ""}`).catch(() => {});
  }
});

// Щодня прибирає журнал помилок старше 14 діб і лічильники частоти
exports.cleanupErrorLog = onSchedule({ schedule: "every 24 hours", region: "europe-west1" }, async () => {
  const now = Date.now();
  const log = (await db.ref("system/errorLog").get()).val() || {};
  const upd = {};
  for (const [k, v] of Object.entries(log)) if (!v || (v.last || 0) < now - 14 * 86400000) upd[`system/errorLog/${k}`] = null;
  const rate = (await db.ref("system/errorRate").get()).val() || {};
  for (const [k, v] of Object.entries(rate)) if (!v || (v.w || 0) < now - 3600000) upd[`system/errorRate/${k}`] = null;
  // Службові позначки: виконані розсилки старші 30 діб і «нагадування надіслано» для давно минулих або видалених уроків
  const tasks = (await db.ref("push_tasks").get()).val() || {};
  for (const [k, v] of Object.entries(tasks)) if (!v || (v.createdAt || 0) < now - 30 * 86400000) upd[`push_tasks/${k}`] = null;
  const old = new Date(now - 30 * 86400000).toISOString().slice(0, 10);
  for (const [uid, list] of Object.entries((await db.ref("sentReminders").get()).val() || {})) {
    const bks = (await db.ref(`bookings/${uid}`).get()).val() || {};
    for (const id of Object.keys(list || {})) if (!bks[id] || (bks[id].date || "") < old) upd[`sentReminders/${uid}/${id}`] = null;
  }
  // Черги на дати, старші 30 діб: адмінка читає все дерево queue, тож воно не має рости вічно
  const qOld = (k) => k.slice(0, 10) < old;
  for (const k of Object.keys((await db.ref("queue").get()).val() || {})) if (qOld(k)) upd[`queue/${k}`] = null;
  for (const k of Object.keys((await db.ref("queue_counts").get()).val() || {})) if (k < old) upd[`queue_counts/${k}`] = null;
  for (const [uid, list] of Object.entries((await db.ref("userQueue").get()).val() || {}))
    for (const k of Object.keys(list || {})) if (qOld(k)) upd[`userQueue/${uid}/${k}`] = null;
  // Сповіщення учнів, старші 60 діб (кожна розсилка додає запис кожному учневі)
  for (const [uid, list] of Object.entries((await db.ref("notifications").get()).val() || {}))
    for (const [id, n] of Object.entries(list || {})) if (!n || (n.ts || 0) < now - 60 * 86400000) upd[`notifications/${uid}/${id}`] = null;
  if (Object.keys(upd).length) await db.ref().update(upd);
});

// ─── РЕЗЕРВНА КОПІЯ БАЗИ ─────────────────────────────────────────
// Щодня о 03:17 (Київ) — повний знімок RTDB у Cloud Storage: backups/rtdb/YYYY-MM-DD.json.gz.
// Зберігаються останні 30 копій. Відновлення: завантажити файл, розпакувати й імпортувати
// через консоль Firebase → Realtime Database → ⋮ → Import JSON (лише після підтвердження!).
// Окремий приватний бакет лише для бекапів (Firebase Storage у проєкті не ввімкнено).
// Створюється автоматично при першому бекапі: регіон ЄС, без публічного доступу.
const BACKUP_BUCKET = "olhadrive-booking-rtdb-backups";
async function getBackupBucket() {
  const bucket = admin.storage().bucket(BACKUP_BUCKET);
  const [exists] = await bucket.exists();
  if (!exists) {
    await bucket.create({
      location: "EUROPE-WEST1",
      storageClass: "STANDARD",
      iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "enforced" },
    });
  }
  return bucket;
}
const BACKUP_PREFIX = "backups/rtdb/";
const BACKUP_KEEP = 30;
const BACKUP_ADMIN_UID = "N02ZGsiO4TOLE5lPfHuLr5iYWi92";

// Знімок бази → Storage + статус і список версій у system/backup (видно в адмінці: Налаштування → Бекапи)
async function runBackup(trigger) {
  const t0 = Date.now();
  const zlib = require("zlib");
  const statusRef = db.ref("system/backup/status");
  try {
    const snap = await db.ref("/").get();
    const json = JSON.stringify(snap.val() || {});
    const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kiev" }).format(new Date());
    // Ручний бекап не перезаписує щоденний: окреме ім'я з часом
    const stamp = trigger === "manual"
      ? `${day}_${new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kiev", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date()).replace(":", "")}_manual`
      : day;
    const name = `${BACKUP_PREFIX}${stamp}.json.gz`;
    const gz = zlib.gzipSync(json);
    const bucket = await getBackupBucket();
    await bucket.file(name).save(gz, { contentType: "application/gzip", resumable: false });
    // Ротація: лишаємо BACKUP_KEEP найновіших (імена починаються з дати)
    const [files] = await bucket.getFiles({ prefix: BACKUP_PREFIX });
    const all = files.filter(f => f.name.endsWith(".json.gz")).sort((a, b) => a.name.localeCompare(b.name));
    const old = all.slice(0, Math.max(0, all.length - BACKUP_KEEP));
    await Promise.all(old.map(f => f.delete().catch(() => {})));
    const kept = all.slice(old.length);
    const list = {};
    for (const f of kept) {
      const id = f.name.slice(BACKUP_PREFIX.length).replace(/\.json\.gz$/, "").replace(/[.#$[\]/]/g, "_");
      list[id] = { file: f.name, size: Number(f.metadata?.size) || (f.name === name ? gz.length : 0), at: Date.parse(f.metadata?.timeCreated) || t0 };
    }
    await db.ref("system/backup").update({
      status: { ok: true, at: t0, file: name, sizeKB: Math.round(gz.length / 1024), rawKB: Math.round(json.length / 1024), ms: Date.now() - t0, trigger, error: null },
      files: list,
    });
    console.log(`backup ${name}: ${(gz.length / 1024).toFixed(0)} KB gz, removed ${old.length}`);
    return { ok: true, file: name };
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 300);
    await statusRef.update({ ok: false, at: t0, trigger, error: msg }).catch(() => {});
    // Збій бекапу — також у журнал помилок (Налаштування → Помилки)
    const fp = "backup_" + crypto.createHash("sha1").update(msg).digest("hex").slice(0, 10);
    await db.ref(`system/errorLog/${fp}`).transaction(cur => (
      cur ? { ...cur, count: (cur.count || 1) + 1, last: Date.now() }
          : { app: "server", message: `Бекап бази: ${msg}`, stack: String(e?.stack || "").slice(0, 1500), url: "backupDatabase", version: trigger, ua: "Cloud Functions", count: 1, first: Date.now(), last: Date.now() }
    )).catch(() => {});
    throw e;
  }
}

// Перевірка, що запит від адміна (Firebase ID token у заголовку Authorization: Bearer ...)
async function isAdminRequest(req) {
  const m = /^Bearer (.+)$/.exec(req.get("authorization") || "");
  if (!m) return false;
  try { return (await admin.auth().verifyIdToken(m[1])).uid === BACKUP_ADMIN_UID; } catch { return false; }
}

exports.backupNow = onRequest({ region: "europe-west1", cors: true, memory: "1GiB", timeoutSeconds: 300 }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ ok: false }); return; }
  if (!(await isAdminRequest(req))) { res.status(403).json({ ok: false }); return; }
  try { const done = await runBackup("manual"); await moveStudentNotes().catch((e) => console.error("moveStudentNotes:", e)); res.json(done); }
  catch (e) { res.status(500).json({ ok: false, error: String(e?.message || e).slice(0, 300) }); }
});

exports.backupDownload = onRequest({ region: "europe-west1", cors: true, memory: "512MiB" }, async (req, res) => {
  if (!(await isAdminRequest(req))) { res.status(403).send("forbidden"); return; }
  const file = String(req.query.file || "");
  if (!file.startsWith(BACKUP_PREFIX) || file.includes("..") || !file.endsWith(".json.gz")) { res.status(400).send("bad file"); return; }
  const f = admin.storage().bucket(BACKUP_BUCKET).file(file);
  const [exists] = await f.exists();
  if (!exists) { res.status(404).send("not found"); return; }
  res.set("Content-Type", "application/gzip");
  res.set("Content-Disposition", `attachment; filename="${file.slice(BACKUP_PREFIX.length)}"`);
  f.createReadStream().on("error", () => res.status(500).end()).pipe(res);
});

// Адмін підтверджує, що новий учень (uid) — це його «заглушка» (key): переносимо записи й поля.
// Кандидата пише onNewStudentRegistered у users/{uid}/mergeCandidate, коли збіг не підтверджено (SMS/Google).
exports.mergeStudent = onRequest({ region: "europe-west1", cors: true }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).json({ ok: false }); return; }
  if (!(await isAdminRequest(req))) { res.status(403).json({ ok: false }); return; }
  try {
    let b = req.body || {};
    if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
    const uid = String(b.uid || ""), key = String(b.key || "");
    if (!uid || !key || uid === key || /[.#$[\]/]/.test(uid + key)) { res.status(400).json({ ok: false, error: "bad args" }); return; }
    const user = (await db.ref(`users/${uid}/profile`).get()).val();
    if (!user) { res.status(400).json({ ok: false, error: "учень не зареєстрований" }); return; }
    const ok = await mergeStubInto(uid, key);
    if (!ok) { res.status(409).json({ ok: false, error: "картку вже обʼєднано або це не заглушка" }); return; }
    res.json({ ok: true });
  } catch (e) {
    console.error("mergeStudent error:", e);
    res.status(500).json({ ok: false, error: String(e?.message || e).slice(0, 200) });
  }
});

exports.backupDatabase = onSchedule(
  { schedule: "17 3 * * *", timeZone: "Europe/Kiev", region: "europe-west1", memory: "1GiB", timeoutSeconds: 540 },
  async () => { await runBackup("schedule"); await moveStudentNotes(); await pruneVisits().catch((e) => console.error("pruneVisits:", e)); }
);
