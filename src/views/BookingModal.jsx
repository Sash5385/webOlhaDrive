import { RAD } from "../radius.js";
import { plural } from "../lessonMerge.js";
import { PURPLE, ThemeContext } from "../theme.js";
import { BADGE_PRESETS, TAG_PRESETS, _DLABELS, _DLABELS_FULL, _MLABELS, colorOf, computeBookingPrice, fmtTime, getDayInfo } from "./admin-shared.js";
import DurPicker from "./DurPicker.jsx";
import { db } from "../firebase";
import { dbFail } from "../errorReporter.js";
import { increment, onValue, push as fbPush, ref, remove, update } from "firebase/database";
import { useBackClose, useFX } from "../ui.jsx";
import { useContext, useEffect, useState } from "react";

// ─── Підтвердження присутності учнем (bookings/…/studentConfirmed) ───
// Майбутній урок реального учня: «✅ підтвердив» або «⏳ ще ні» + повторне нагадування
// (push_tasks kind:"confirmReminder" → onPushTask шле push лише тим, хто досі не підтвердив).
const bookingDateStr = (b) => b.date || (() => {
  const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() + (b.day || 0));
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
})();
const isStudentLesson = (b) => !!b && !!b.userId && b.userId !== "personal" && b.userId !== "admin"
  && !String(b.userId).startsWith("guest_") && b.status !== "cancelled" && b.type !== "vip-slot" && b.status !== "personal";
function AttendanceRow({ booking, bookings = [] }) {
  const { TEXT, DIM, GREEN, GOLD } = useContext(ThemeContext);
  const [sent, setSent] = useState(""); // "one" | "all" — уже надіслано в цьому вікні
  const [now] = useState(() => Date.now());
  if (!isStudentLesson(booking)) return null;
  const ds = bookingDateStr(booking);
  const start = new Date(`${ds}T00:00:00`); start.setMinutes(booking.startMin || 0);
  if (start.getTime() < now) return null; // минулий урок — не актуально
  const sameDayUnconfirmed = bookings.filter(x => isStudentLesson(x) && !x.studentConfirmed && bookingDateStr(x) === ds);
  const remind = async (list, kind) => {
    if (!list.length || sent) return;
    try {
      await fbPush(ref(db, "push_tasks"), { kind: "confirmReminder", targets: list.map(x => ({ uid: x.userId, bookingId: x.id })), createdAt: Date.now(), status: "pending" });
      setSent(kind);
    } catch (e) { dbFail("modals:confirmReminder")(e); }
  };
  const pill = { padding:"6px 10px", borderRadius:RAD.sm, border:"none", cursor:"pointer", fontFamily:"inherit", fontSize:12, fontWeight:800 };
  if (booking.studentConfirmed) return (
    <div data-testid="attendance-ok" style={{ margin:"12px 14px 0", padding:"9px 14px", borderRadius:RAD.md, background:`${GREEN}14`, border:`1px solid ${GREEN}40`, fontSize:13, fontWeight:700, color:TEXT }}>
      ✅ Учень підтвердив присутність
    </div>
  );
  return (
    <div data-testid="attendance-wait" style={{ margin:"12px 14px 0", padding:"9px 12px 9px 14px", borderRadius:RAD.md, background:`${GOLD}12`, border:`1px solid ${GOLD}40`, display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
      <div style={{ flex:"1 1 140px", fontSize:13, fontWeight:700, color:TEXT }}>⏳ Ще не підтвердив</div>
      {sent ? <div style={{ fontSize:12, fontWeight:700, color:DIM }}>✓ Нагадування надіслано</div> : <>
        <button data-testid="attendance-remind" onClick={() => remind([booking], "one")} style={{ ...pill, background:`${GOLD}2a`, color:TEXT }}>🔔 Нагадати</button>
        {sameDayUnconfirmed.length > 1 && (
          <button data-testid="attendance-remind-all" onClick={() => remind(sameDayUnconfirmed, "all")} style={{ ...pill, background:"transparent", color:DIM, border:`1px solid ${GOLD}40` }}>Усім за день ({sameDayUnconfirmed.length})</button>
        )}
      </>}
    </div>
  );
}


// «Запізнююсь» — інструктор одним натиском пише учню в чат «Запізнююсь на N хв».
// Пуш учню шле наявна функція onInstructorMessage (chats/{uid}, from:"admin").
// Показується лише для учня з акаунтом і уроку сьогодні, що ще не закінчився.
const LATE_MINUTES = [5, 10, 15, 20];
// Запис повідомлення в чат учня (поза рендером — тут можна Date.now)
async function sendLateMessage(uid, min, hhmm) {
  const text = `⏱ Запізнююсь на ${min} хв на урок о ${hhmm}. Вибачте!`;
  const ts = Date.now();
  const time = new Date(ts).toLocaleTimeString("uk", { hour: "2-digit", minute: "2-digit" });
  await fbPush(ref(db, `chats/${uid}`), { from: "admin", text, time, ts, lateMin: min });
  await update(ref(db, `chatMeta/${uid}`), { unreadForStudent: increment(1), lastMsg: text, lastTs: ts });
}
// key={booking.id} у місці виклику — стан скидається при відкритті іншого запису
function LateNotifyRow({ booking }) {
  const { TEXT, DIM, GLOW, GREEN, GOLD } = useContext(ThemeContext);
  const [sentMin, setSentMin] = useState(null);
  const [sending, setSending] = useState(false);
  const [nowMs] = useState(() => Date.now());
  if (!booking?.userId || booking.userId.startsWith("guest_")) return null; // гість без акаунта повідомлення не побачить
  const today = new Date(); today.setHours(0,0,0,0);
  const todayStr = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
  const dateStr = booking.date || (typeof booking.day === "number" ? (() => {
    const d = new Date(today); d.setDate(d.getDate() + booking.day);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  })() : null);
  if (dateStr !== todayStr) return null;
  const startAt = new Date(today); startAt.setHours(0, booking.startMin || 0);
  const endMs = startAt.getTime() + (booking.durMin || 60) * 60000;
  if (endMs <= nowMs) return null;
  const hh = String(Math.floor((booking.startMin || 0) / 60)).padStart(2, "0");
  const mm = String((booking.startMin || 0) % 60).padStart(2, "0");
  const send = async (min) => {
    if (sending) return;
    setSending(true);
    try {
      await sendLateMessage(booking.userId, min, `${hh}:${mm}`);
      setSentMin(min);
    } catch (e) {
      dbFail("modals:late")(e);
    } finally {
      setSending(false);
    }
  };
  return (
    <div data-testid="late-row" style={{ padding: "8px 10px 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, fontWeight: 800, color: TEXT, marginRight: 2 }}>⏱ Запізнююсь</span>
        {LATE_MINUTES.map(min => (
          <button key={min} data-testid={`late-${min}`} disabled={sending} onClick={() => send(min)} style={{
            padding: "7px 11px", borderRadius: RAD.sm, border: "none", cursor: sending ? "default" : "pointer",
            fontFamily: "inherit", fontSize: 12, fontWeight: 800,
            background: sentMin === min ? `${GREEN}2e` : `rgba(${GLOW},0.1)`,
            color: sentMin === min ? GREEN : GOLD,
          }}>{min} хв</button>
        ))}
      </div>
      {sentMin != null && (
        <div style={{ fontSize: 11, color: DIM, marginTop: 5 }}>Учню надіслано: запізнююсь на {sentMin} хв</div>
      )}
    </div>
  );
}

export default function BookingModal({ booking, onClose, onAction, settings, bookings, onViewStudent, mergeInfo, autoTag, siblings, onPickSibling }) {
  useBackClose(!!booking, onClose); // «Назад» закриває вікно
  const { BG_DEEP, TEXT, DIM, FAINT, GREEN, BLUE, GOLD, RED } = useContext(ThemeContext);
  const TEXT_FAINT = FAINT;
  const { shade, ink } = useFX();
  const [queueEntries, setQueueEntries] = useState([]);
  const [closing, setClosing] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [draftPrice, setDraftPrice] = useState("");
  const [draftDur, setDraftDur] = useState("");
  const [editRate, setEditRate] = useState(0);
  const [maneuverState, setManeuverState] = useState({});
  const [maneuverCounts, setManeuverCounts] = useState({});
  const [maneuverResults, setManeuverResults] = useState({});
  const [allBadges, setAllBadges] = useState({});
  const [badgePickerOpen, setBadgePickerOpen] = useState(false);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [debtInput, setDebtInput] = useState("");
  useEffect(() => { setDebtInput(booking?.debtAmount ? String(booking.debtAmount) : ""); }, [booking?.id]);
  const [filmingConsent, setFilmingConsent] = useState(null);
  useEffect(() => {
    if (!booking || !booking.userId) { setFilmingConsent(null); return; }
    const r = ref(db, `users/${booking.userId}/profile/filmingConsent`);
    const unsub = onValue(r, snap => setFilmingConsent(snap.exists() ? snap.val() : null));
    return () => unsub();
  }, [booking?.id, booking?.userId]);
  // Стан вікна скидаємо лише для ІНШОГО запису: сам обʼєкт booking оновлюється від будь-якої зміни в розкладі,
  // і раніше через це закривалась форма редагування й «оживало» вікно, що вже закривається
  useEffect(() => {
    setClosing(false); setEditOpen(false); setTagPickerOpen(false); setBadgePickerOpen(false);
  }, [booking?.id]);
  useEffect(() => {
    if (!booking) return;
    const dateStr = booking.date || (() => {
      const d = new Date(); d.setHours(0,0,0,0);
      d.setDate(d.getDate() + booking.day);
      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    })();
    const hh = String(Math.floor(booking.startMin/60)).padStart(2,'0');
    const mm = String(booking.startMin%60).padStart(2,'0');
    const slotKey = `${dateStr}_${hh}:${mm}`;
    const r = ref(db, `queue/${slotKey}/entries`);
    const unsub = onValue(r, snap => {
      if (!snap.exists()) { setQueueEntries([]); return; }
      const entries = Object.values(snap.val())
        .filter(e => e.status === 'waiting')
        .sort((a,b) => (a.order ?? a.addedAt ?? 0) - (b.order ?? b.addedAt ?? 0));
      setQueueEntries(entries);
    });
    return () => unsub();
  }, [booking?.id, booking?.date, booking?.day, booking?.startMin]);

  // Маневри: залипаюча відмітка "відпрацьовано в цьому уроці" (на бронюванні) +
  // накопичувальний лічильник за весь час (на профілі учня).
  useEffect(() => {
    if (!booking) return;
    setManeuverState(booking.maneuvers || {});
    setManeuverResults(booking.maneuverResults || {});
    if (!booking.userId) { setManeuverCounts({}); setAllBadges({}); return; }
    const r = ref(db, `users/${booking.userId}/maneuverCounts`);
    const unsub = onValue(r, snap => setManeuverCounts(snap.val() || {}));
    const rb = ref(db, `users/${booking.userId}/badges`);
    const unsubB = onValue(rb, snap => setAllBadges(snap.val() || {}));
    return () => { unsub(); unsubB(); };
  }, [booking]);

  // Поки вікно відкрите, урок могли скасувати (учень або з іншого пристрою) — показуємо це й нічого вже не міняємо
  const gone = !!booking && !(bookings || []).some(x => x.id === booking.id);
  useEffect(() => {
    if (!gone) return;
    const tm = setTimeout(() => setClosing(true), 3500);
    return () => clearTimeout(tm);
  }, [gone]);

  const toggleManeuver = (key) => {
    if (!booking || gone || maneuverState[key]) return;
    setManeuverState(s => ({ ...s, [key]: true }));
    setManeuverResults(s => ({ ...s, [key]: "success" }));
    update(ref(db, `bookings/${booking.userId}/${booking.id}/maneuvers`), { [key]: true }).catch(dbFail("admin-v5:5707"));
    update(ref(db, `bookings/${booking.userId}/${booking.id}/maneuverResults`), { [key]: "success" }).catch(dbFail("admin-v5:5708"));
    update(ref(db, `users/${booking.userId}/maneuverCounts`), { [key]: increment(1) }).catch(dbFail("admin-v5:5709"));
    update(ref(db, `users/${booking.userId}/maneuverSuccessCounts`), { [key]: increment(1) }).catch(dbFail("admin-v5:5710"));
  };
  // Перемикач "вдало/невдало" — доступний лише для вже відпрацьованого в
  // цьому уроці маневру. За замовчуванням маневр рахується вдалим (щоб не
  // додавати зайвий тап на типовий кейс); адмін може позначити невдалу спробу.
  const toggleManeuverResult = (key) => {
    if (!booking || !maneuverState[key]) return;
    const next = (maneuverResults[key] || "success") === "success" ? "fail" : "success";
    setManeuverResults(s => ({ ...s, [key]: next }));
    update(ref(db, `bookings/${booking.userId}/${booking.id}/maneuverResults`), { [key]: next }).catch(dbFail("admin-v5:5719"));
    update(ref(db, `users/${booking.userId}/maneuverSuccessCounts`), { [key]: increment(next === "success" ? 1 : -1) }).catch(dbFail("admin-v5:5720"));
  };

  // Медаль за конкретний урок — прив'язана до booking.id, тому клієнт може
  // показати її саме біля цього завершеного запису, а не загальним списком.
  const awardBookingBadge = (icon, label) => {
    if (!booking) return;
    fbPush(ref(db, `users/${booking.userId}/badges`), { icon, label, awardedAt: new Date().getTime(), bookingId: booking.id }).catch(dbFail("admin-v5:5727"));
    setBadgePickerOpen(false);
  };
  const removeBookingBadge = (badgeId) => {
    if (!booking) return;
    remove(ref(db, `users/${booking.userId}/badges/${badgeId}`)).catch(dbFail("admin-v5:5732"));
  };

  // booking може стати null синхронно (напр. cancel обнуляє вибір), поки closing=true.
  // Guard "!booking && !closing" пропускав такий кадр далі й падав на booking.serviceId
  // (сірий екран). Достатньо: немає booking — нічого не рендеримо. Анімацію закриття це
  // не ламає — при звичайному закритті booking лишається до кінця анімації (onClose на animationEnd).
  if (!booking) return null;
  const act = (action, b) => { if (!gone) onAction(action, b); };

  // Минулий запис при увімкненому settings.lockPastBookings — заборонено
  // редагувати ціну/тривалість і скасовувати (перенос теж заблокований —
  // окремо, на рівні drag у ScheduleView).
  const isPastLocked = (() => {
    if (!settings.lockPastBookings) return false;
    const dateStr = booking.date || (() => {
      const d = new Date(); d.setHours(0,0,0,0);
      d.setDate(d.getDate() + booking.day);
      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    })();
    const endMs = new Date(`${dateStr}T${String(Math.floor(booking.startMin/60)).padStart(2,'0')}:${String(booking.startMin%60).padStart(2,'0')}:00`).getTime() + (booking.durMin||60) * 60000; // від часу початку: так і в день переведення годинника
    return endMs <= Date.now();
  })();

  const svc   = settings.services.find(s => s.id === booking.serviceId)
             || settings.services.find(s => s.active && s.type===(booking.serviceType||booking.type) && Number(s.duration)===booking.durMin);
  const c     = colorOf(svc?.colorId);
  const day = booking.date
    ? (() => { const d = new Date(booking.date + "T12:00:00"); const dow = (d.getDay()+6)%7; return { num:d.getDate(), month:_MLABELS[d.getMonth()], label:_DLABELS[dow], fullLabel:_DLABELS_FULL[dow], wk:dow>=5 }; })()
    : getDayInfo(booking.day);
  // Сусідні записи цього учня об'єднані на картці розкладу — тут показуємо
  // сумарну ціну й тривалість (booking сам лишається одним "чесним" записом
  // для дій: скасувати/неявка/повтор діють лише на нього).
  const durMinDisplay = mergeInfo ? mergeInfo.durMin : booking.durMin;
  const discountAmtDisplay = (booking.discount && booking.customPrice == null) ? Math.round(booking.discount * booking.durMin / 60) : 0;
  const ownPrice = computeBookingPrice(booking, settings.services);
  const price = mergeInfo ? mergeInfo.price : ownPrice;
  const ini   = booking.name.trim().split(" ").slice(0, 2).map(w => w[0]).join("");
  // Порядковий номер цього уроку серед усіх уроків учня (без особистих подій
  // і скасованих) — бейдж у шапці картки запису.
  const lessonNumber = (() => {
    if (booking.type === "personal") return null;
    const studentLessons = (bookings || [])
      .filter(x => x.userId === booking.userId && x.status !== "cancelled" && x.type !== "personal")
      .sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.startMin - b.startMin));
    const idx = studentLessons.findIndex(x => x.id === booking.id);
    return idx >= 0 ? idx + 1 : studentLessons.length + 1;
  })();
  const typeLabel = booking.type === "school" ? "🎓 Автошкола" : "🚗 Приватний";

  const sameDayBookings = (bookings || []).filter(x =>
    x.id !== booking.id && x.status !== "cancelled" &&
    (booking.date ? x.date === booking.date : x.day === booking.day)
  );
  const otherDayTotal = sameDayBookings.reduce((sum, x) => sum + computeBookingPrice(x, settings.services), 0);
  const nextStart = sameDayBookings
    .filter(x => x.startMin > booking.startMin)
    .reduce((min, x) => Math.min(min, x.startMin), Infinity);
  const maxDurMin = nextStart === Infinity ? 360 : Math.max(15, nextStart - booking.startMin);
  // Конфлікт нової тривалості: перетин з наступним записом або вихід за робочі години
  const _wantDur = parseInt(draftDur, 10) || booking.durMin;
  const durConflict = !editOpen ? null
    : (nextStart !== Infinity && booking.startMin + _wantDur > nextStart) ? "Час зайнятий"
    : (settings.workEnd != null && booking.startMin + _wantDur > settings.workEnd * 60 && _wantDur > booking.durMin) ? "Поза робочим часом"
    : null;

  const openEdit = () => {
    // Редагування завжди діє лише на цей окремий запис — навіть якщо картка
    // об'єднана, стартуємо від його власної (не сумарної) ціни.
    setDraftPrice(String(ownPrice));
    setDraftDur(String(booking.durMin));
    setEditRate(booking.durMin > 0 ? ownPrice / booking.durMin : 0);
    setEditOpen(true);
  };
  const onDurChange = (v) => {
    setDraftDur(v);
    const n = parseInt(v, 10);
    if (isNaN(n)) return;
    // Ціна не ручна — рахуємо за тарифом (з надбавкою і знижкою), щоб після збереження вона лишилась автоматичною
    if (booking.manualPrice == null) setDraftPrice(String(computeBookingPrice({ ...booking, durMin: n }, settings.services)));
    else if (editRate) setDraftPrice(String(Math.round(editRate * n)));
  };
  const saveEdit = () => {
    if (gone) return;
    if (durConflict || draftPrice.trim() === "") return; // порожня ціна — не «0 ₴»: безкоштовний урок вводять нулем
    const p = Math.max(0, parseInt(draftPrice, 10) || 0);
    const d = Math.min(maxDurMin, Math.max(15, parseInt(draftDur, 10) || booking.durMin));
    // Ручну ціну фіксуємо лише якщо інструктор справді змінив суму; збіглася з розрахунковою (тариф, надбавка, знижка) — лишаємо авто,
    // щоб ціна далі сама відстежувала знижку/зміну тарифу.
    const autoP = computeBookingPrice({ ...booking, manualPrice: null, durMin: d }, settings.services);
    onAction("editBooking", { ...booking, manualPrice: p === autoP ? null : p, durMin: d, durationHours: d / 60 });
    setEditOpen(false);
  };

  const IcoPhone = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2A19.79 19.79 0 0 1 4.14 6.18 2 2 0 0 1 6.12 4h3a2 2 0 0 1 2 1.72c.13 1 .37 1.98.72 2.91a2 2 0 0 1-.45 2.11L10 12a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.93.35 1.91.59 2.91.72A2 2 0 0 1 22 16.92z"/></svg>;
  const IcoChat  = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>;
  const IcoProfile = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>;
  const IcoHistory = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>;

  const _close = () => setClosing(true);

  return (
    <>
      <style>{`
        @keyframes _bm-up{from{transform:translateY(100%)}to{transform:translateY(0)}}
        @keyframes _bm-down{from{transform:translateY(0);opacity:1}to{transform:translateY(100%);opacity:0}}
        @keyframes _bm-bg-in{from{opacity:0}to{opacity:1}}
        @keyframes _bm-bg-out{from{opacity:1}to{opacity:0}}
      `}</style>
      <div onClick={closing ? undefined : _close} style={{
        position:"fixed",inset:0,zIndex:200,
        background:shade(0.55),
        display:"flex",alignItems:"flex-end",justifyContent:"center",
        backdropFilter:"blur(8px)",
        animation: closing ? `_bm-bg-out 0.26s ease-in forwards` : `_bm-bg-in 0.2s ease-out`,
      }}>
        <div onClick={e=>e.stopPropagation()}
          onAnimationEnd={closing ? ()=>{ setClosing(false); onClose(); } : undefined}
          style={{
            position:"relative",
            width:"100%",maxWidth:480,background:BG_DEEP,
            borderRadius:"24px 24px 0 0",
            boxShadow:`0 -2px 0 ${c}66, 0 -16px 60px ${shade(0.6)}`,
            maxHeight:"85vh",overflowY:"auto",
            WebkitOverflowScrolling:"touch",scrollbarWidth:"none",
            pointerEvents: closing ? "none" : undefined,
            animation: closing
              ? `_bm-down 0.26s ease-in forwards`
              : `_bm-up 0.38s cubic-bezier(0.34,1.56,0.64,1)`, paddingBottom:"calc(0px + env(safe-area-inset-bottom, 0px))" }}>
          <button aria-label="Закрити" onClick={_close} style={{
            position:"absolute",top:10,right:12,zIndex:5,
            width:26,height:26,borderRadius:RAD.sm,border:"none",cursor:"pointer",
            background:"rgba(239,68,68,0.18)",color:"#ef4444",
            display:"flex",alignItems:"center",justifyContent:"center",
            fontSize:13,fontWeight:800,lineHeight:1,
          }}>✕</button>

          {/* Header: handle + student info */}
          <div style={{
            padding:"10px 16px 14px",
            background:`linear-gradient(145deg,${c}22,${c}0d)`,
            borderBottom:`1px solid ${c}28`,
            borderRadius:"24px 24px 0 0",
          }}>
            <div style={{width:36,height:4,borderRadius:2,background:`${c}66`,margin:"0 auto 12px"}}/>
            <div style={{display:"flex",alignItems:"center",gap:10}}>
              <div style={{
                width:40,height:40,borderRadius:RAD.md,flexShrink:0,
                background:`linear-gradient(145deg,${c},color-mix(in srgb,${c} 55%,#000))`,
                boxShadow:`0 0 0 2px ${c}44`,
                display:"flex",alignItems:"center",justifyContent:"center",
                fontSize:15,fontWeight:900,color:"#fff",
              }}>{ini}</div>
              <div style={{flex:1,minWidth:0}}>
                <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                  <div style={{fontSize:15,fontWeight:800,color:TEXT,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{booking.name}</div>
                  {lessonNumber != null && (
                    <span style={{
                      fontSize:9,fontWeight:800,padding:"2px 7px",borderRadius:RAD.full,flexShrink:0,
                      background:`${BLUE}1f`,color:BLUE,
                    }}>🚗 {lessonNumber}-й урок</span>
                  )}
                </div>
                <div style={{fontSize:10,color:c,fontWeight:700,marginTop:1}}>{typeLabel}</div>
              </div>
            </div>
            {filmingConsent != null && (
              <div style={{
                display:"flex", alignItems:"center", gap:6, marginTop:8,
                background:`${filmingConsent ? GREEN : RED}1f`,
                border:`1px solid ${filmingConsent ? GREEN : RED}44`,
                borderRadius:RAD.sm, padding:"5px 9px",
              }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={filmingConsent ? GREEN : RED} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 8a2 2 0 0 1 2-2h2l1.5-2h7L17 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>
                  <circle cx="12" cy="13" r="3.2"/>
                  {!filmingConsent && <line x1="2" y1="2" x2="22" y2="22"/>}
                </svg>
                <span style={{fontSize:10.5,fontWeight:700,color:filmingConsent ? GREEN : RED}}>{filmingConsent ? "Дозвіл на зйомку відео/аудіо" : "Зйомка заборонена"}</span>
              </div>
            )}
          </div>

          {/* Перевірка ціни сервером (functions/enforceBookingPrice): виправлена або неперевірена ціна */}
          {(booking.priceClientSent != null || booking.priceCheck === "mismatch") && booking.manualPrice == null && (
            <div style={{margin:"10px 14px 0",padding:"9px 12px",borderRadius:RAD.md,fontSize:12,fontWeight:700,lineHeight:1.4,
              background:`${GOLD}1f`,border:`1px solid ${GOLD}55`,color:GOLD}}>
              {booking.priceClientSent != null
                ? `⚠️ Ціну виправлено сервером: застосунок учня передав ${booking.priceClientSent === "none" ? "без ціни" : `${booking.priceClientSent}₴`}, за тарифом — ${booking.price}₴.`
                : `⚠️ Ціну не вдалося перевірити автоматично (${booking.priceCheckReason || "?"}) — перевірте вручну.`}
            </div>
          )}
          {siblings?.length > 1 && (
            <div style={{display:"flex",gap:6,padding:"10px 10px 0",overflowX:"auto"}}>
              {siblings.map(g => (
                <button key={g.id} data-testid={`sib-${g.id}`} onClick={()=>onPickSibling(g)} style={{
                  flex:"1 0 auto",padding:"8px 12px",borderRadius:RAD.sm,border:"none",cursor:"pointer",fontFamily:"inherit",fontSize:13,fontWeight:800,
                  background: g.id === booking.id ? `${BLUE}2e` : ink(0.06), color: g.id === booking.id ? BLUE : TEXT_FAINT,
                }}>{String(Math.floor(g.startMin/60)).padStart(2,"0")}:{String(g.startMin%60).padStart(2,"0")}{g.studentNote ? " 📝" : ""}</button>
              ))}
            </div>
          )}
          {gone && !closing && (
            <div data-testid="booking-gone" style={{margin:"10px 10px 0",padding:"10px 12px",borderRadius:RAD.md,textAlign:"center",fontSize:13,fontWeight:800,background:"rgba(239,68,68,0.14)",color:"#ef4444"}}>
              Цей урок уже скасовано
            </div>
          )}
          {/* Action buttons */}
          <div style={{padding:"10px 10px 4px",display:"flex",gap:8}}>
            <button disabled={!String(booking.phone || "").replace(/\D/g, "")} onClick={() => onAction("call", booking)} style={{ ...(!String(booking.phone || "").replace(/\D/g, "") && { opacity:0.4 }),
              flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:7,
              padding:"11px",borderRadius:RAD.md,border:"none",cursor:"pointer",fontFamily:"inherit",
              background:"rgba(52,211,153,0.12)",color:"#34d399",fontSize:13,fontWeight:800,
            }}>{IcoPhone} Дзвонити</button>
            {booking.status === "pending" && <button onClick={() => { act("confirm", booking); _close(); }} style={{
              flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:7,
              padding:"11px",borderRadius:RAD.md,border:"none",cursor:"pointer",fontFamily:"inherit",
              background:"rgba(158,224,122,0.15)",color:"#5fb83d",fontSize:13,fontWeight:800,
            }}>✓ Підтвердити</button>}
            <button onClick={() => onAction("chat", booking)} style={{
              flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:7,
              padding:"11px",borderRadius:RAD.md,border:"none",cursor:"pointer",fontFamily:"inherit",
              background:ink(0.1),color:BLUE,fontSize:13,fontWeight:800,
            }}>{IcoChat} Чат</button>
          </div>
          <div style={{padding:"0 10px 4px",display:"flex",gap:8}}>
            <button onClick={() => onViewStudent?.(booking.userId, false)} style={{
              flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:7,
              padding:"11px",borderRadius:RAD.md,border:"none",cursor:"pointer",fontFamily:"inherit",
              background:`${PURPLE}1f`,color:PURPLE,fontSize:13,fontWeight:800,
            }}>{IcoProfile} Профіль</button>
            <button onClick={() => onViewStudent?.(booking.userId, true)} style={{
              flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:7,
              padding:"11px",borderRadius:RAD.md,border:"none",cursor:"pointer",fontFamily:"inherit",
              background:`${GOLD}1f`,color:GOLD,fontSize:13,fontWeight:800,
            }}>{IcoHistory} Історія</button>
          </div>

          {/* Ціна/час — синя колірна картка (редагувати + дата/час/ціна разом) */}
          {!isPastLocked && <LateNotifyRow key={booking.id} booking={booking}/>}

          <AttendanceRow booking={booking} bookings={bookings}/>

          {booking.studentNote && (
            <div style={{
              margin:"12px 14px 0",padding:"10px 14px",borderRadius:RAD.md,
              background:`${GOLD}14`,border:`1px solid ${GOLD}4d`,
            }}>
              <div style={{fontSize:10,fontWeight:700,letterSpacing:.5,color:GOLD,marginBottom:3}}>💬 Коментар учня</div>
              <div style={{fontSize:13,color:TEXT,lineHeight:1.4,whiteSpace:"pre-wrap",wordBreak:"break-word"}}>{booking.studentNote}</div>
            </div>
          )}
          <div style={{
            margin:"12px 14px 0",padding:"12px 14px",borderRadius:RAD.md,
            background:`linear-gradient(155deg,color-mix(in srgb,${BLUE} 40%,${BG_DEEP}) 0%,${BG_DEEP} 100%)`,
            border:`1px solid color-mix(in srgb,${BLUE} 38%,transparent)`,
          }}>
            {!editOpen && !isPastLocked && (
              <button onClick={openEdit} style={{
                width:"100%",padding:"10px",borderRadius:RAD.md,border:"none",cursor:"pointer",fontFamily:"inherit",
                background:"rgba(0,0,0,0.22)",color:"#fff",fontSize:13,fontWeight:800,
                display:"flex",alignItems:"center",justifyContent:"center",gap:7,marginBottom:12,
              }}>✎ Редагувати ціну і час</button>
            )}

            {/* Edit sheet: ціна/тривалість */}
            {editOpen && (
              <div style={{marginBottom:12}}>
                <div style={{textAlign:"center",fontSize:10,fontWeight:700,color:GOLD,marginBottom:10}}>
                  Разом за день: {otherDayTotal + (parseInt(draftPrice,10)||0)}₴
                </div>
                <div style={{display:"flex",gap:10,marginBottom:8}}>
                  <div style={{flex:1}}>
                    <div style={{fontSize:9,fontWeight:700,letterSpacing:1,color:ink(0.7),textTransform:"uppercase",marginBottom:5,textAlign:"center"}}>Тривалість, хв</div>
                    <input type="number" min={15} max={maxDurMin} step={5} value={draftDur}
                      onChange={e=>onDurChange(e.target.value)}
                      style={{width:"100%",textAlign:"center",padding:"9px 6px",borderRadius:RAD.sm,border:"1px solid rgba(255,255,255,0.18)",background:"rgba(0,0,0,0.22)",color:"#fff",fontSize:14,fontWeight:800,fontFamily:"inherit"}}/>
                  </div>
                  <div style={{flex:1}}>
                    <div style={{fontSize:9,fontWeight:700,letterSpacing:1,color:ink(0.7),textTransform:"uppercase",marginBottom:5,textAlign:"center"}}>Ціна, ₴</div>
                    <input type="number" min={0} step={50} value={draftPrice}
                      onChange={e=>setDraftPrice(e.target.value)}
                      style={{width:"100%",textAlign:"center",padding:"9px 6px",borderRadius:RAD.sm,border:"1px solid rgba(255,255,255,0.18)",background:"rgba(0,0,0,0.22)",color:"#fff",fontSize:14,fontWeight:800,fontFamily:"inherit"}}/>
                  </div>
                </div>
                <div style={{marginBottom:8}}>
                  <DurPicker dark max={maxDurMin} value={parseInt(draftDur,10)||booking.durMin} onChange={v=>onDurChange(String(v))}/>
                </div>
                {durConflict && (
                  <div style={{fontSize:12,color:"#ef4444",textAlign:"center",marginBottom:8,fontWeight:700}}>{durConflict}</div>
                )}
                <div style={{fontSize:9,color:ink(0.65),textAlign:"center",marginBottom:10}}>
                  Макс. тривалість зараз: {maxDurMin}хв · ціна перераховується автоматично при зміні тривалості
                </div>
                <div style={{display:"flex",gap:8}}>
                  <button onClick={()=>setEditOpen(false)} style={{flex:1,padding:"9px",borderRadius:RAD.sm,border:"none",cursor:"pointer",fontFamily:"inherit",background:"rgba(0,0,0,0.22)",color:"rgba(255,255,255,.75)",fontSize:12.5,fontWeight:700}}>Скасувати</button>
                  <button onClick={saveEdit} disabled={!!durConflict} style={{flex:1,padding:"9px",borderRadius:RAD.sm,border:"none",cursor:"pointer",fontFamily:"inherit",opacity:durConflict?0.45:1,background:GREEN,color:"#0a0d0a",fontSize:12.5,fontWeight:800}}>Зберегти</button>
                </div>
              </div>
            )}

            {/* Info grid */}
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr"}}>
              {[
                { label:"Дата",  val:`${day.num} ${day.month}`, sub:day.label },
                { label:"Час",   val:`${fmtTime(booking.startMin)}`, sub:`–${fmtTime(booking.startMin+durMinDisplay)}` },
                { label:"Ціна",  val:`${price}₴`, sub: mergeInfo ? `${mergeInfo.count} ${plural(mergeInfo.count, "запис", "записи", "записів")}, ${durMinDisplay}хв` : booking.surcharge && discountAmtDisplay ? `+${booking.surcharge}₴ / −${discountAmtDisplay}₴` : booking.surcharge ? `+${booking.surcharge}₴` : discountAmtDisplay ? `−${discountAmtDisplay}₴ знижка` : (svc ? `${svc.duration}хв` : "—"), gold: !!booking.surcharge && !mergeInfo },
              ].map(({ label, val, sub, gold }, i) => (
                <div key={i} style={{
                  padding:"4px 6px",
                  display:"flex",flexDirection:"column",alignItems:"center",textAlign:"center",
                  borderRight: i < 2 ? "1px solid rgba(255,255,255,0.18)" : "none",
                }}>
                  <div style={{fontSize:8,fontWeight:700,letterSpacing:1,color:ink(0.7),textTransform:"uppercase",marginBottom:5}}>{label}</div>
                  <div style={{fontSize:15,fontWeight:900,color: gold ? GOLD : ink(1),lineHeight:1}}>{val}</div>
                  <div style={{fontSize:9,color: gold ? `${GOLD}cc` : ink(0.65),marginTop:3,fontWeight:600}}>{sub}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Мітка — booking.tag/tagManual, якщо ручна; інакше показуємо автотег
              (за порядком уроку/сумою боргу), рахований у батьківському компоненті. */}
          {(() => {
            const displayTag = booking.tagManual ? (booking.tag || null) : (booking.tag || autoTag || null);
            const isAuto = !booking.tagManual && !booking.tag && !!autoTag;
            return (
              <div style={{
                margin:"12px 14px 0",padding:"12px 14px",borderRadius:RAD.md,
                background:`linear-gradient(155deg,color-mix(in srgb,${GOLD} 38%,${BG_DEEP}) 0%,${BG_DEEP} 100%)`,
                border:`1px solid color-mix(in srgb,${GOLD} 35%,transparent)`,
              }}>
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}}>
                  <div style={{fontSize:9,fontWeight:700,letterSpacing:1,color:ink(0.7),textTransform:"uppercase"}}>
                    🏷️ Мітка {isAuto && <span style={{color:ink(0.55),textTransform:"none",letterSpacing:0}}>(авто)</span>}
                  </div>
                  <div onClick={() => setTagPickerOpen(o => !o)} style={{
                    fontSize:11,fontWeight:800,color:"#fff",cursor:"pointer",padding:"2px 8px",
                    borderRadius:RAD.sm,background:"rgba(0,0,0,0.28)",
                  }}>{tagPickerOpen ? "Закрити" : (displayTag ? "Змінити" : "+ Додати")}</div>
                </div>
                {displayTag && !tagPickerOpen && (() => {
                  const tp = TAG_PRESETS.find(t=>t.id===displayTag);
                  if (!tp) return null;
                  const label = displayTag === "debt" && booking.debtAmount > 0 ? `${tp.label} ${booking.debtAmount}₴` : tp.label;
                  return (
                    <div onClick={()=>act("setTag",{...booking,tag:null})} title="Тап — прибрати" style={{
                      display:"inline-flex",alignItems:"center",gap:5,padding:"5px 9px",borderRadius:RAD.lg,
                      background:"rgba(0,0,0,0.28)",border:`1px solid ${tp.color}66`,cursor:"pointer",
                    }}>
                      <span style={{fontSize:14}}>{tp.icon}</span>
                      <span style={{fontSize:11,fontWeight:700,color:"#fff"}}>{label}</span>
                    </div>
                  );
                })()}
                {displayTag === "debt" && !tagPickerOpen && (
                  <div style={{display:"flex",alignItems:"center",gap:6,marginTop:7}}>
                    <input
                      type="number" inputMode="decimal" min="0"
                      placeholder="Сума боргу, ₴"
                      value={debtInput}
                      onChange={e=>setDebtInput(e.target.value)}
                      onKeyDown={e=>{ if(e.key==="Enter") act("setTag",{...booking,tag:"debt",debtAmount:Number(debtInput)||0}); }}
                      style={{
                        flex:1,padding:"7px 10px",borderRadius:RAD.sm,
                        border:"1px solid rgba(255,255,255,0.18)",background:"rgba(0,0,0,0.22)",color:"#fff",
                        fontSize:12,outline:"none",boxSizing:"border-box",
                      }}
                    />
                    <button onClick={()=>act("setTag",{...booking,tag:"debt",debtAmount:Number(debtInput)||0})} style={{
                      padding:"7px 12px",borderRadius:RAD.sm,border:"none",cursor:"pointer",fontFamily:"inherit",
                      background:"rgba(0,0,0,0.28)",color:"#fff",fontSize:12,fontWeight:800,
                    }}>Зберегти</button>
                  </div>
                )}
                {tagPickerOpen && (
                  <div style={{display:"grid",gridTemplateColumns:"repeat(2,1fr)",gap:7,paddingTop:displayTag?8:0}}>
                    {TAG_PRESETS.map(tp=>(
                      <button key={tp.id} onClick={()=>{ act("setTag",{...booking,tag: displayTag===tp.id?null:tp.id}); setTagPickerOpen(false); }} style={{
                        display:"flex",alignItems:"center",justifyContent:"center",gap:6,
                        padding:"9px 4px",borderRadius:RAD.md,cursor:"pointer",fontFamily:"inherit",
                        border: displayTag===tp.id ? `1.5px solid ${tp.color}` : "1px solid rgba(255,255,255,0.15)",
                        background: displayTag===tp.id ? `${tp.color}33` : "rgba(0,0,0,0.22)",
                      }}>
                        <span style={{fontSize:15}}>{tp.icon}</span>
                        <span style={{fontSize:11,fontWeight:700,color:"#fff"}}>{tp.label}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div style={{marginTop:8,fontSize:10.5,lineHeight:1.4,color:ink(0.55)}}>
                  Позначка на картці запису в розкладі (1-й урок, іспит, борг тощо). Перший урок ставиться автоматично, решту — вручну («Змінити»).
                </div>
              </div>
            );
          })()}

          {/* Маневри — фіолетова колірна картка */}
          <div data-maneuvers="1" style={{
            margin:"12px 14px 0",padding:"12px 14px",borderRadius:RAD.md,
            background:`linear-gradient(155deg,color-mix(in srgb,${PURPLE} 40%,${BG_DEEP}) 0%,${BG_DEEP} 100%)`,
            border:`1px solid color-mix(in srgb,${PURPLE} 38%,transparent)`,
          }}>
            <div style={{fontSize:9,fontWeight:700,letterSpacing:1,color:ink(0.7),textTransform:"uppercase",marginBottom:8}}>
              🚗 Маневри
            </div>
            <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:8}}>
              {[
                { key:"rozvorot",   label:"Розворот" },
                { key:"parking90",  label:"Паркування 90" },
                { key:"parking45",  label:"Паркування 45" },
              ].map(m => {
                const active = !!maneuverState[m.key];
                const count = maneuverCounts[m.key] || 0;
                const isSuccess = (maneuverResults[m.key] || "success") === "success";
                return (
                  <div key={m.key} style={{position:"relative"}}>
                    <button onClick={() => toggleManeuver(m.key)} style={{
                      width:"100%", fontFamily:"inherit",
                      background: active ? `linear-gradient(155deg,${PURPLE},color-mix(in srgb,${PURPLE} 55%,#000))` : "rgba(0,0,0,0.22)",
                      border:`1.5px solid ${active ? PURPLE : "rgba(255,255,255,0.15)"}`,
                      borderRadius:RAD.md, padding:"10px 4px",
                      textAlign:"center", fontSize:10.5, fontWeight:700,
                      color: "#fff",
                      cursor: active ? "default" : "pointer",
                      boxShadow: active ? `0 3px 12px ${PURPLE}66` : "none",
                    }}>
                      {m.label}
                    </button>
                    <div style={{
                      position:"absolute", top:-7, right:-6,
                      background:GOLD, color:"#1a1200", fontSize:9, fontWeight:900,
                      width:18, height:18, borderRadius:"50%",
                      display:"flex", alignItems:"center", justifyContent:"center",
                      border:`2px solid ${BG_DEEP}`, pointerEvents:"none",
                    }}>{count}</div>
                    {active && (
                      <div onClick={() => toggleManeuverResult(m.key)} style={{
                        position:"absolute", bottom:-7, right:-6,
                        background: isSuccess ? GREEN : RED, color:"#fff", fontSize:10, fontWeight:900,
                        width:18, height:18, borderRadius:"50%",
                        display:"flex", alignItems:"center", justifyContent:"center",
                        border:`2px solid ${BG_DEEP}`, cursor:"pointer",
                      }} title={isSuccess ? "Вдало (тап — позначити невдало)" : "Невдало (тап — позначити вдало)"}>
                        {isSuccess ? "✓" : "✕"}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div style={{marginTop:8,fontSize:10.5,lineHeight:1.4,color:ink(0.55)}}>
              Тап по маневру — відмітити, що його відпрацювали на цьому уроці. Золотий кружок — скільки разів учень відпрацював його за весь час. ✓ / ✕ — вдало чи невдало (тап — змінити).
            </div>
          </div>

          {/* Медаль за урок — золота колірна картка (прив'язана до цього booking, видно учню біля завершеного запису) */}
          <div style={{
            margin:"10px 14px 0",padding:"12px 14px",borderRadius:RAD.md,
            background:`linear-gradient(155deg,color-mix(in srgb,${GOLD} 38%,${BG_DEEP}) 0%,${BG_DEEP} 100%)`,
            border:`1px solid color-mix(in srgb,${GOLD} 36%,transparent)`,
          }}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}}>
              <div style={{fontSize:9,fontWeight:700,letterSpacing:1,color:ink(0.8),textTransform:"uppercase"}}>
                🏅 Заохочення за урок
              </div>
              <div onClick={() => setBadgePickerOpen(o => !o)} style={{
                fontSize:11,fontWeight:800,color:"#fff",cursor:"pointer",padding:"2px 8px",
                borderRadius:RAD.sm,background:"rgba(0,0,0,0.25)",
              }}>{badgePickerOpen ? "Закрити" : "+ Додати"}</div>
            </div>
            {Object.entries(allBadges).filter(([,b])=>b.bookingId===booking.id).length > 0 && (
              <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:badgePickerOpen?8:0}}>
                {Object.entries(allBadges).filter(([,b])=>b.bookingId===booking.id).map(([bid,b])=>(
                  <div key={bid} onClick={()=>removeBookingBadge(bid)} title="Тап — прибрати" style={{
                    display:"flex",alignItems:"center",gap:5,padding:"5px 9px",borderRadius:RAD.lg,
                    background:"rgba(0,0,0,0.22)",border:"1px solid rgba(255,255,255,0.25)",cursor:"pointer",
                  }}>
                    <span style={{fontSize:14}}>{b.icon}</span>
                    <span style={{fontSize:11,fontWeight:700,color:"#fff"}}>{b.label}</span>
                  </div>
                ))}
              </div>
            )}
            {badgePickerOpen && (
              <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:7,paddingBottom:4}}>
                {BADGE_PRESETS.map((bp,i)=>(
                  <button key={i} onClick={()=>awardBookingBadge(bp.icon,bp.label)} style={{
                    display:"flex",flexDirection:"column",alignItems:"center",gap:4,
                    padding:"9px 4px",borderRadius:RAD.md,border:"1px solid rgba(255,255,255,0.18)",cursor:"pointer",
                    background:"rgba(0,0,0,0.22)",fontFamily:"inherit",
                  }}>
                    <span style={{fontSize:18}}>{bp.icon}</span>
                    <span style={{fontSize:9,fontWeight:700,color:"rgba(255,255,255,.85)",textAlign:"center",lineHeight:1.2}}>{bp.label}</span>
                  </button>
                ))}
              </div>
            )}
            <div style={{marginTop:8,fontSize:10.5,lineHeight:1.4,color:ink(0.55)}}>
              Нагорода учню за цей урок. Учень побачить її біля цього уроку в «Моїх записах». Тап по значку — прибрати.
            </div>
          </div>


          {/* Queue */}
          {queueEntries.length > 0 && (
            <div style={{padding:"10px 14px",borderBottom:`1px solid ${ink(0.06)}`}}>
              <div style={{fontSize:9,fontWeight:700,letterSpacing:1,color:GOLD,textTransform:"uppercase",marginBottom:6}}>
                ⏳ Черга ({queueEntries.length})
              </div>
              {queueEntries.map((e, i) => (
                <div key={e.uid||i} style={{display:"flex",alignItems:"center",gap:8,padding:"4px 0",borderBottom: i < queueEntries.length-1 ? `1px solid ${ink(0.05)}` : "none"}}>
                  <div style={{width:16,height:16,borderRadius:RAD.xs,background:ink(0.08),display:"flex",alignItems:"center",justifyContent:"center",fontSize:8,fontWeight:800,color:GOLD,flexShrink:0}}>{i+1}</div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:12,fontWeight:700,color:TEXT,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{e.name || "—"}</div>
                    {e.phone && <div style={{fontSize:10,color:DIM}}>{e.phone}</div>}
                  </div>
                  {e.uid && (() => {
                    const dateStr = booking.date || (() => {
                      const d = new Date(); d.setHours(0,0,0,0);
                      d.setDate(d.getDate() + (booking.day || 0));
                      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
                    })();
                    const hh = String(Math.floor(booking.startMin/60)).padStart(2,'0');
                    const mm = String(booking.startMin%60).padStart(2,'0');
                    const slotKey = `${dateStr}_${hh}:${mm}`;
                    return (
                      <button aria-label="Видалити" onClick={() => update(ref(db, '/'), {
                        [`queue/${slotKey}/entries/${e.uid}`]: null,
                        [`userQueue/${e.uid}/${slotKey}`]: null,
                      }).catch(dbFail("admin-v5:6230"))}
                        style={{width:22,height:22,borderRadius:RAD.xs,border:"none",cursor:"pointer",flexShrink:0,
                          background:"rgba(239,68,68,0.15)",color:"rgba(248,113,113,0.9)",fontSize:11,fontWeight:800,
                          display:"flex",alignItems:"center",justifyContent:"center"}}>✕</button>
                    );
                  })()}
                </div>
              ))}
            </div>
          )}

          {/* Cancel link */}
          {isPastLocked ? (
            <div style={{
              width:"100%",padding:"10px",textAlign:"center",
              borderTop:`1px solid ${ink(0.06)}`,
              color:TEXT_FAINT,fontSize:10.5,fontWeight:600,
              marginTop:4,marginBottom:20,
            }}>🔒 Минулий запис — редагування й скасування заблоковано</div>
          ) : (
            <button onClick={() => { act("cancel", booking); _close(); }} style={{
              width:"100%",padding:"10px",border:"none",cursor:"pointer",
              background:"none",borderTop:`1px solid ${ink(0.06)}`,
              color:"rgba(248,113,113,0.7)",fontSize:11,fontWeight:600,
              marginTop:4,marginBottom:20,
            }}>{mergeInfo?.count > 1 ? `Скасувати лише урок о ${String(Math.floor(booking.startMin/60)).padStart(2,"0")}:${String(booking.startMin%60).padStart(2,"0")} (усі — ✕ на картці)` : "Скасувати запис"}</button>
          )}

        </div>
      </div>
    </>
  );
}

// ═══════════════════════════════════════════════════════════════
// DRUM ROLL PICKER (iOS-style scroll wheel)
// ═══════════════════════════════════════════════════════════════
