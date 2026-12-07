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
