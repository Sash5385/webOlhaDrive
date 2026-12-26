import { SURF_HI, SURF_LO, DIM, FAINT, ACCENT, ACC_HI, GREEN, BLUE, PURPLE, GOLD, RED, SO, SI } from "../theme.js";

// Спільні константи/хелпери адмін-розкладу (виокремлено з olhadrive-admin-v5.jsx,
// щоб NewBookingModal та інші частини могли жити в окремих файлах).
// local aliases for legacy names used in this file
export const SURFACE_HI = SURF_HI;
export const SURFACE_LO = SURF_LO;
export const TEXT_DIM   = DIM;
export const TEXT_FAINT = FAINT;
export const ACCENT_HI  = ACC_HI;
export const SHADOW_OUT = SO;
export const SHADOW_IN  = SI;

// Palette for service colors
export const PALETTE = [
  { id:"green",  name:"Зелений",   color:GREEN },
  { id:"yellow", name:"Жовтий",    color:GOLD },
  { id:"blue",   name:"Синій",     color:BLUE },
  { id:"purple", name:"Фіолетовий",color:PURPLE },
  { id:"red",    name:"Червоний",  color:ACCENT },
  { id:"teal",   name:"Бірюзовий", color:"#2dd4bf" },
  { id:"pink",   name:"Рожевий",   color:"#f472b6" },
  { id:"orange", name:"Оранжевий", color:"#fb923c" },
];

// Мітки на записі — фіксований список, обираються в модалці бронювання.
// "exam"/"first"/"debt" також можуть виставлятись автоматично (див. getAutoTag) —
// але лише поки інструктор жодного разу не чіпав мітку цього запису вручну.
export const TAG_PRESETS = [
  { id:"exam",   icon:"🚨", label:"Іспит",     color: RED },
  { id:"check",  icon:"🔍", label:"Перевірка", color: "#2dd4bf" },
  { id:"first",  icon:"⭐", label:"1-й урок",  color: BLUE },
  { id:"debt",   icon:"💸", label:"Борг",      color: GOLD },
  { id:"repeat", icon:"🔁", label:"Повтор",    color: GREEN },
];

export const _DLABELS = ["Пн","Вт","Ср","Чт","Пт","Сб","Нд"];

export const _MLABELS = ["січ","лют","бер","кві","тра","чер","лип","сер","вер","жов","лис","гру"];

export const fmtTime = (m) => `${String(Math.floor(m/60)).padStart(2,"0")}:${String(m%60).padStart(2,"0")}`;

export const colorOf = (id) => PALETTE.find(p=>p.id===id)?.color || GREEN;

// ═══════════════════════════════════════════════════════════════
// BOOKING DETAIL MODAL
// ═══════════════════════════════════════════════════════════════

// Медалі за урок — присвоюються прямо в модалці бронювання (прив'язані до booking.id)
export const BADGE_PRESETS = [
  { icon:"🏅", label:"Молодець" },
  { icon:"🥇", label:"Найкращий учень" },
  { icon:"⭐", label:"Відмінна їзда" },
  { icon:"🎯", label:"Точне паркування" },
  { icon:"🚦", label:"Знавець ПДР" },
  { icon:"🏆", label:"Готовий до іспиту" },
];


// ═══════════════════════════════════════════════════════════════
// GLOBAL CSS (slots from v4, rest v3)
// ═══════════════════════════════════════════════════════════════

export const _DLABELS_FULL = ["Понеділок","Вівторок","Середа","Четвер","П'ятниця","Субота","Неділя"];

export const _MLABELS_FULL = ["січня","лютого","березня","квітня","травня","червня","липня","серпня","вересня","жовтня","листопада","грудня"];

export const getDayInfo = (offsetFromToday) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetFromToday);
  const dow = (d.getDay() + 6) % 7; // Mon=0..Sun=6
  return { num: d.getDate(), month: _MLABELS[d.getMonth()], monthFull: _MLABELS_FULL[d.getMonth()], year: d.getFullYear(), label: _DLABELS[dow], fullLabel: _DLABELS_FULL[dow], wk: dow >= 5 };
};

// Ціна послуги на дату уроку: з nextPriceFrom діє nextPrice (заплановане підвищення)
export const effectivePrice = (svc, dateStr) => (
  svc.nextPrice != null && svc.nextPriceFrom && dateStr && dateStr >= svc.nextPriceFrom ? svc.nextPrice : svc.price
);

// Ціна одного booking — та сама формула, що й у картці розкладу.
// Винесена окремо, щоб рахувати суму для об'єднаних (сусідніх) записів.
export const computeBookingPrice = (b, servicesList) => {
  if (b.manualPrice != null) return b.manualPrice;
  // Ціна, записана в слот при бронюванні (клієнт: тариф + надбавка − знижка/індив. ціна) —
  // джерело істини, поки тривалість не змінилась після запису.
  const _hrs = b.durationHours != null ? b.durationHours : b.durMin / 60;
  if (typeof b.price === "number" && b.price >= 0 && Math.round(_hrs * 60) === b.durMin) return b.price;
  // Індивідуальна фікс. ціна учня (₴/год у картці учня) — виставляється
  // адміном вручну і діє на всі уроки цього учня замість тарифу послуги;
  // знижка при цьому не застосовується (ціна вже персональна).
  if (b.customPrice != null) {
    const base = Math.round((b.customPrice / 60) * b.durMin);
    return Math.max(0, Math.round(base + (b.surcharge || 0)));
  }
  const svc = (servicesList || []).find(s => s.id === b.serviceId)
           || (servicesList || []).find(s => s.active && s.type === (b.serviceType || b.type) && Number(s.duration) === b.durMin);
  const basePrice = svc
    ? Math.round((effectivePrice(svc, b.date) / svc.duration) * b.durMin)
    : b.price && b.durationHours
      ? Math.round((b.price / (b.durationHours * 60)) * b.durMin)
      : (b.price || 0);
  // Знижка учня (грн/год, фіксована сума) — діє на годину, масштабується на тривалість.
  const discount = (b.discountAmt ?? b.discount ?? 0) * (b.durMin / 60);
  return Math.max(0, Math.round(basePrice + (b.surcharge || 0) - discount));
};

export const fmtDur = (m) => { const h=Math.floor(m/60),min=m%60; return h===0?`${min}хв`:min===0?`${h}год`:`${h}год ${min}хв`; };
