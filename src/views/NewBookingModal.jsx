import { useState, useRef, useEffect, useMemo, useContext } from "react";
import PhoneField from "../PhoneField.jsx";
import { ref, onValue, off } from "firebase/database";
import { db } from "../firebase";
import { GREEN, BLUE, GOLD, RED, ThemeContext } from "../theme.js";
import { useBackClose } from "../ui.jsx";
import { isClosedDay, dayWindow, dayEndMin, buildBusyByDate, overlapsBusy, dayHasFreeWindow } from "../availability.js";
import { TAG_PRESETS, _DLABELS, _MLABELS, fmtTime, colorOf } from "./admin-shared.js";
import DurPicker from "./DurPicker.jsx";

// ═══════════════════════════════════════════════════════════════
// NEW BOOKING MODAL — compact bottom sheet
// ═══════════════════════════════════════════════════════════════
export default function NewBookingModal({ data, onClose, onConfirm, settings, bookings = [], blockedSlots }) {
  useBackClose(!!data, onClose); // «Назад» закриває вікно
  const { BG_DEEP, SURFACE, SURF_LO, BORDER, TEXT, DIM, FAINT, ACCENT, SO, SI, SHADE, INK } = useContext(ThemeContext);
  const shade=a=>`rgba(${SHADE},${a})`,ink=a=>`rgba(${INK},${a})`;
  const SURFACE_LO = SURF_LO, TEXT_DIM = DIM, TEXT_FAINT = FAINT, SHADOW_OUT = SO, SHADOW_IN = SI;
  const timeStep = data?.freeSnap ? 5 : (settings.snapMin || 30);
  const timeItems = useMemo(()=>{
    const arr=[];
    for(let m=Math.round(settings.workStart*60); m<Math.round(settings.workEnd*60); m+=timeStep)
      arr.push({label:fmtTime(m), value:m});
    return arr;
  },[settings.workStart, settings.workEnd, timeStep]);

  const activeServices = useMemo(()=>
    settings.services.filter(s=>s.active)
  ,[settings.services]);

  const [search,     setSearch]     = useState("");
  const [selStudent, setSelStudent] = useState(null);
  const [phone,      setPhone]      = useState("");
  const [newName,    setNewName]    = useState("");
  const [newPhone,   setNewPhone]   = useState("");
  const [dateOffset, setDateOffset] = useState(0);
  const [timeVal,    setTimeVal]    = useState(null);
  const [svcId,      setSvcId]      = useState(null);
  const [durSel,     setDurSel]     = useState(null); // null = тривалість послуги
  const [note,       setNote]       = useState("");
  const [debtAmount, setDebtAmount] = useState("");
  const [newTag,     setNewTag]     = useState(null); // ручна мітка запису
  const [debtOn,     setDebtOn]     = useState(false);
  const [students,   setStudents]   = useState([]);
  const [closing,    setClosing]    = useState(false);
  const [step,       setStep]       = useState(0);     // крок майстра запису
  const [leaving,    setLeaving]    = useState(false); // анімація зникнення кроку
  const [calMonth,   setCalMonth]   = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [skipDT,     setSkipDT]     = useState(false); // відкрито з конкретного слота — дата й час уже відомі
  const [dragY,      setDragY]      = useState(0);     // свайп вниз для закриття
  const dragRef = useRef(null);
  const [numPad,     setNumPad]     = useState(false); // пошук цифровою клавіатурою (останні цифри телефону)
  const searchRef = useRef(null);

  useEffect(()=>{
    const r = ref(db, "users");
    const handler = onValue(r, snap => {
      const d = snap.val() || {};
      setStudents(Object.entries(d).map(([uid, u]) => {
        const p = u.profile || {};
        return { id:uid, name:p.name||u.name||"Учень", phone:p.phone||u.phone||"" };
      }).filter(s=>s.name!=="Учень"||s.phone));
    });
    return () => off(r, "value", handler);
  }, []);

  useEffect(()=>{
    if(data){
      const snapped = timeItems.find(t=>t.value>=(data.startMin??settings.workStart*60));
      setTimeVal(data.full ? null : (snapped?.value ?? timeItems[0]?.value ?? null));
      setDateOffset(Math.max(0, data.day??0));
      setSearch(""); setSelStudent(null); setPhone("");
      setNewName(""); setNewPhone(""); setNote("");
      setDebtAmount(""); setNewTag(null); setDebtOn(false);
      setSvcId(null); setDurSel(null);
      setLeaving(false); setDragY(0);
      const d0 = new Date(); d0.setDate(d0.getDate() + Math.max(0, data.day ?? 0));
      setCalMonth(new Date(d0.getFullYear(), d0.getMonth(), 1));
      // «Як минулого»: учень, послуга і тривалість з попереднього уроку — одразу останній крок
      const pr = data.preset;
      if (pr?.student) { setSelStudent(pr.student); setPhone(pr.student.phone || ""); }
      const prSvc = pr?.svcId ? (settings.services || []).find(x => x.id === pr.svcId && x.active) : null;
      if (prSvc) {
        setSvcId(prSvc.id);
        if (pr.durMin && pr.durMin !== prSvc.duration) setDurSel(pr.durMin);
      } else if (pr?.durMin) setDurSel(pr.durMin);
      setSkipDT(!pr && !data.full && data.startMin != null);
      setStep(pr?.student ? (prSvc ? 4 : 3) : 0);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[!!data]);

  const sortedStudents = useMemo(() => {
    const lastBooked = {};
    bookings.forEach(b => {
      if (b.userId && b.createdAt && (!lastBooked[b.userId] || b.createdAt > lastBooked[b.userId]))
        lastBooked[b.userId] = b.createdAt;
    });
    return [...students].sort((a, b) => {
      const la = lastBooked[a.id] || 0;
      const lb = lastBooked[b.id] || 0;
      if (la || lb) return lb - la;
      return a.name.localeCompare(b.name, "uk");
    });
  }, [students, bookings]);

  if(!data && !closing) return null;

  const ymd = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const today0 = (() => { const t = new Date(); t.setHours(0,0,0,0); return t; })();
  const offStr = (off) => { const t = new Date(today0); t.setDate(t.getDate() + (off || 0)); return ymd(t); };

  const isNewStudent = selStudent?.id === "new";
  // Дубль: новий учень з номером, що вже є серед учнів (останні 9 цифр)
  const last9 = p => (p || "").replace(/\D/g, "").slice(-9);
  const dupeKey = isNewStudent ? last9(newPhone) : "";
  const dupeStudent = dupeKey.length === 9 ? students.find(x => last9(x.phone) === dupeKey) : null;
  const dupeBanner = dupeStudent && (
    <div style={{display:"flex",alignItems:"center",gap:10,padding:"10px 13px",borderRadius:14,background:`${GOLD}14`,border:`1px solid ${GOLD}40`}}>
      <div style={{flex:1,minWidth:0,fontSize:12,color:TEXT}}>⚠️ Учень з цим номером уже є: <b>{dupeStudent.name}</b></div>
      <button onClick={()=>{ setSelStudent(dupeStudent); setPhone(dupeStudent.phone); setNewName(""); setNewPhone(""); }}
        style={{flexShrink:0,padding:"7px 12px",borderRadius:10,border:"none",cursor:"pointer",fontFamily:"inherit",fontSize:12,fontWeight:800,background:`linear-gradient(165deg,${GOLD},#e6a800)`,color:"#1a1200"}}>Обрати</button>
    </div>
  );
  const selSvc    = activeServices.find(s=>s.id===svcId) ?? null;
  const finalName = isNewStudent ? newName.trim() : selStudent ? selStudent.name : search.trim();
  const finalPhone= isNewStudent ? newPhone.trim() : phone || (selStudent?.phone ?? "");
  const dur = durSel ?? (selSvc?.duration ?? 60);
  const nbDateStr = offStr(dateOffset);
  const nbPrice = selSvc ? (durSel == null ? selSvc.price : Math.round(selSvc.price / selSvc.duration * Math.max(0, dur))) : 0;

  const isClosed = (ds) => isClosedDay(settings, ds);
  // Робочі години ДАНОЇ дати: override → розклад дня → глобальні
  const dayWin = (ds) => dayWindow(settings, ds);
  // Активні записи + вручну заблоковані адміном слоти (timeslots/…/adminBlocked) по датах
  const byDate = buildBusyByDate(bookings, blockedSlots, x => offStr(x.day));
  // Кінець робочого дня обраної дати (у вихідний, де запис дозволено з попередженням, — глобальний)
  const weMin = dayEndMin(settings, nbDateStr);
  const overlaps = (ds, s, d) => overlapsBusy(byDate, ds, s, d);
  const durOutside = !!selSvc && timeVal != null && timeVal + dur > weMin;
  const durBusy = !!selSvc && timeVal != null && overlaps(nbDateStr, timeVal, dur);
  const readyToConfirm = finalName.length > 1 && !!selSvc && timeVal != null && !durOutside && !durBusy;
  const canConfirm  = readyToConfirm && !!finalPhone;

  const nowM = (() => { const n = new Date(); return n.getHours()*60 + n.getMinutes(); })();
  const slotState = (ds, m, isToday) => (isToday && m < nowM) ? "past"
    : (byDate[ds] || []).some(x => m >= x.startMin && m < x.startMin + x.durMin) ? "busy" : "free";
  const lunchOn = settings.lunchEnabled ?? true;
  const lS = (settings.lunchStart ?? 12) * 60, lE = (settings.lunchEnd ?? 13) * 60;
  // Чи є на дату вільне вікно під найкоротшу послугу: з урахуванням робочих годин ЦЬОГО дня
  // (override → розклад дня → глобальні), обіду, наявних записів і поточного часу (для сьогодні).
  // Раніше точка ставала зеленою від будь-якого вільного кроку сітки — навіть у вихідні
  // та поза робочими годинами дня.
  const minSvcDur = activeServices.length ? Math.min(...activeServices.map(x => x.duration || 60)) : 60;
  const dayHasFree = (ds, isToday) => dayHasFreeWindow({ settings, byDate, ds, minDur: minSvcDur, step: timeStep, isToday, nowMin: nowM });
  const fits = (d) => timeVal != null && timeVal + d <= weMin && !overlaps(nbDateStr, timeVal, d);
  const selDate = new Date(today0); selDate.setDate(selDate.getDate() + dateOffset);
  const dayLbl = `${_DLABELS[(selDate.getDay()+6)%7]}, ${selDate.getDate()} ${_MLABELS[selDate.getMonth()]}`;
  const MONTHS = ["Січень","Лютий","Березень","Квітень","Травень","Червень","Липень","Серпень","Вересень","Жовтень","Листопад","Грудень"];

  const q        = search.toLowerCase().trim();
  // Цифри шукаємо в телефоні без пробілів/дужок; спершу ті, чий номер закінчується на ці цифри
  const qDigits = /^[\d\s+()-]+$/.test(q) ? q.replace(/\D/g, "") : "";
  const filtered = !q ? sortedStudents : qDigits
    ? sortedStudents.filter(s => s.phone.replace(/\D/g, "").includes(qDigits))
        .sort((a, b) => b.phone.replace(/\D/g, "").endsWith(qDigits) - a.phone.replace(/\D/g, "").endsWith(qDigits))
    : sortedStudents.filter(s=>s.name.toLowerCase().includes(q)||s.phone.includes(q));

  const SL = ({children})=>(
    <div style={{fontSize:11,fontWeight:700,letterSpacing:1.2,color:TEXT_FAINT,
      textTransform:"uppercase",marginBottom:7}}>{children}</div>
  );

  const _close = () => setClosing(true);
  const debtTagOn = debtOn || Number(debtAmount) > 0;

  const handleConfirm = () => {
    if(!canConfirm) return;
    const tag = debtTagOn ? "debt" : newTag;
    onConfirm({
      id:`b-${Date.now()}`,
      day:dateOffset, date:nbDateStr, startMin:timeVal, durMin:dur,
      name:finalName, phone:finalPhone, serviceId:selSvc.id,
      type:selSvc.type||"private", status:"confirmed",
      hoursDone:0, categoryId:null, isVipOnly:false,
      userId: (!isNewStudent && selStudent?.id) ? selStudent.id : null,
      ...(note.trim() && { note:note.trim() }),
      ...(Number(debtAmount) > 0 && { debtAmount: Number(debtAmount) }),
      ...(tag && { tag, tagManual: true }),
    });
    _close();
  };

  // ── Майстер у 5 кроків: окремі вікна з пружинною анімацією ──
  const STEPS = [
    { k:"cl",  t:"Учень",           ic:"👤" },
    { k:"d",   t:"Дата",            ic:"📅" },
    { k:"t",   t:"Час початку",     ic:"🕐" },
    { k:"svc", t:"Послуга",         ic:"📋" },
    { k:"fin", t:"Мітки та деталі", ic:"🏷️" },
  ];
  const curStep = STEPS[Math.min(step, STEPS.length-1)];
  const go = (n) => { if (leaving || n === step) return; setLeaving(true); setTimeout(() => { setStep(n); setLeaving(false); }, 200); };
  // Відкрито зі слота: після учня одразу «Послуга», «Назад» з послуги — до учня
  const next = () => go(skipDT && step === 0 ? 3 : step + 1);
  const prev = () => go(skipDT && step === 3 ? 0 : step - 1);

  // Стилі: симетричні кнопки на всю ширину
  const GRID = (cols, gap = 8) => ({ display:"grid", gridTemplateColumns:`repeat(${cols},minmax(0,1fr))`, gap });
  const BTN = (x = {}) => ({ width:"100%", minWidth:0, minHeight:46, borderRadius:14, border:`1.5px solid ${BORDER}`,
    background:SURFACE_LO, color:TEXT, fontFamily:"inherit", fontSize:14, fontWeight:700, cursor:"pointer",
    boxShadow:SHADOW_OUT, display:"flex", alignItems:"center", justifyContent:"center", gap:8, padding:"8px 12px",
    transition:"transform .1s, background .12s", ...x });
  const INP = { width:"100%", boxSizing:"border-box", padding:"11px 13px", borderRadius:14, border:`1.5px solid ${BORDER}`,
    background:SURFACE_LO, color:TEXT, fontSize:14, fontWeight:600, outline:"none", fontFamily:"inherit" };
  const btnSecondary = BTN({ minHeight:50, color:TEXT_DIM, fontSize:15, fontWeight:800 });
  const btnPrimary = (on) => BTN({ minHeight:50, border:"none", fontSize:15, fontWeight:800,
    background:on ? `linear-gradient(160deg,${GREEN},#4ade80)` : SURFACE_LO, color:on ? "#fff" : TEXT_FAINT,
    boxShadow:on ? `0 6px 20px ${GREEN}55` : SHADOW_OUT, cursor:on ? "pointer" : "default" });
  const backBtn = <button onClick={prev} style={btnSecondary}><span>‹</span><span>Назад</span></button>;
  const nextBtn = (on) => <button disabled={!on} onClick={next} style={btnPrimary(on)}><span>Далі</span><span>›</span></button>;

  const clientOk = isNewStudent ? newName.trim().length > 1 : !!selStudent;

  // «Повторити минулий запис»: остання послуга й час цього учня
  const lastB = (!isNewStudent && selStudent) ? bookings
    .filter(x => x.userId === selStudent.id && x.status !== "cancelled" && x.type !== "vip-slot" && x.startMin != null && activeServices.some(sv => sv.id === x.serviceId))
    .sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.createdAt || 0) - (a.createdAt || 0))[0] : null;
  const lastSvc = lastB ? activeServices.find(x => x.id === lastB.serviceId) : null;
  const repeatLast = () => {
    setSvcId(lastSvc.id); setDurSel(lastB.durMin && lastB.durMin !== lastSvc.duration ? lastB.durMin : null);
    if (!skipDT) {
      // найближчий такий самий день тижня (до 9 тижнів), де цей час вільний
      const wd = lastB.date ? new Date(lastB.date + "T12:00:00").getDay() : null;
      let found = null;
      for (let i = 0; i < 63 && found == null; i++) {
        const dt = new Date(today0); dt.setDate(dt.getDate() + i);
        if (wd != null && dt.getDay() !== wd) continue;
        if (!isClosed(ymd(dt)) && slotState(ymd(dt), lastB.startMin, i === 0) === "free") found = i;
      }
      if (found == null) { go(1); return; }
      const d = new Date(today0); d.setDate(d.getDate() + found);
      setDateOffset(found); setTimeVal(lastB.startMin); setCalMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    }
    go(4);
  };
  const repeatCard = lastSvc && step === (skipDT ? 3 : 1) && (
    <button onClick={repeatLast} style={BTN({justifyContent:"flex-start",textAlign:"left",marginBottom:12,border:`1.5px solid ${GOLD}66`,background:`${GOLD}14`})}>
      <span style={{fontSize:20}}>🔁</span>
      <span style={{display:"flex",flexDirection:"column",minWidth:0}}>
        <span>Повторити минулий запис</span>
        <span style={{fontSize:12,color:TEXT_DIM,fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
          {lastSvc.name} · {fmtTime(lastB.startMin)}{!skipDT && lastB.date && <> · {_DLABELS[(new Date(lastB.date + "T12:00:00").getDay() + 6) % 7]}</>}
        </span>
      </span>
    </button>
  );

  // Свайп вниз по шапці — закрити
  const swipe = {
    onTouchStart: e => { dragRef.current = e.touches[0].clientY; },
    onTouchMove: e => { if (dragRef.current != null) setDragY(Math.max(0, e.touches[0].clientY - dragRef.current)); },
    onTouchEnd: () => { dragRef.current = null; if (dragY > 90) _close(); else setDragY(0); },
  };

  const body = () => {
    if (curStep.k === "cl") {
      if (isNewStudent) return (
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          <SL>Новий учень</SL>
          <input type="text" placeholder="Ім'я та прізвище" value={newName} onChange={e=>setNewName(e.target.value)} style={INP}/>
          <PhoneField placeholder="+380..." value={newPhone} onChange={setNewPhone} inputStyle={INP}/>
          {dupeBanner}
        </div>
      );
      return (
        <>
          <div style={{display:"flex",alignItems:"center",gap:8,padding:"10px 13px",borderRadius:14,background:SURFACE_LO,border:`1.5px solid ${BORDER}`,boxShadow:SHADOW_IN}}>
            <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke={TEXT_FAINT} strokeWidth="2.5" strokeLinecap="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
            <input ref={searchRef} type="text" inputMode={numPad ? "tel" : "text"}
              placeholder={numPad ? "Останні цифри телефону" : "Пошук за ім'ям або телефоном"} value={search} onChange={e=>setSearch(e.target.value)}
              style={{flex:1,minWidth:0,background:"none",border:"none",outline:"none",color:TEXT,fontSize:14,fontWeight:600,fontFamily:"inherit"}}/>
            {search && <button aria-label="Очистити пошук" onClick={()=>setSearch("")}
              style={{background:"none",border:"none",cursor:"pointer",color:TEXT_FAINT,fontSize:18,padding:0,lineHeight:1}}>×</button>}
            {/* Перемикач клавіатури: цифри ↔ літери */}
            <button aria-label={numPad ? "Літерна клавіатура" : "Цифрова клавіатура"} onClick={()=>{
              setNumPad(v=>!v); setSearch("");
              const el = searchRef.current; if (el) { el.blur(); setTimeout(()=>el.focus(), 30); }
            }} style={{flexShrink:0,minWidth:36,height:28,borderRadius:9,cursor:"pointer",fontFamily:"inherit",
              border:`1px solid ${numPad ? GREEN : BORDER}`,background:numPad ? `${GREEN}22` : "transparent",
              color:numPad ? GREEN : TEXT_DIM,fontSize:12,fontWeight:800}}>{numPad ? "АБВ" : "123"}</button>
          </div>
          <div style={{...GRID(1,6),marginTop:10}}>
            <button onClick={()=>{setSelStudent({id:"new",name:"",phone:""});setNewName(q.length>1&&!qDigits?search.trim():"");setNewPhone(qDigits.length>=9?search.trim():"");setSearch("");}}
              style={BTN({color:GREEN,border:`1.5px solid ${GREEN}55`,background:`${GREEN}14`})}>
              <span style={{fontSize:18,lineHeight:1}}>+</span><span>{q.length>1 && !qDigits ? `Додати «${search.trim()}»` : "Новий учень"}</span>
            </button>
            {filtered.map(s => {
              const on = selStudent?.id === s.id;
              return (
                <button key={s.id} onClick={()=>{setSelStudent(s);setPhone(s.phone);setSearch("");next();}}
                  style={BTN({justifyContent:"space-between",textAlign:"left",...(on && {border:`1.5px solid ${GOLD}`,background:`${GOLD}1f`})})}>
                  <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{s.name}</span>
                  <span style={{fontSize:12,color:TEXT_FAINT,fontWeight:600,whiteSpace:"nowrap"}}>{s.phone}</span>
                </button>
              );
            })}
            {q && !filtered.length && <div style={{padding:10,fontSize:12,color:TEXT_FAINT,textAlign:"center"}}>Не знайдено</div>}
          </div>
        </>
      );
    }
    if (curStep.k === "d") {
      const y = calMonth.getFullYear(), mo = calMonth.getMonth();
      const first = (new Date(y, mo, 1).getDay() + 6) % 7, nd = new Date(y, mo + 1, 0).getDate();
      const canPrev = y > today0.getFullYear() || (y === today0.getFullYear() && mo > today0.getMonth());
      const cells = [];
      for (let i = 0; i < first; i++) cells.push(<div key={"e"+i}/>);
      for (let d = 1; d <= nd; d++) {
        const dt = new Date(y, mo, d), ds = ymd(dt), past = dt < today0, isToday = +dt === +today0;
        const sel = ds === nbDateStr, closed = isClosed(ds);
        const free = !past && !closed && dayHasFree(ds, isToday);
        const wk = (dt.getDay() + 6) % 7 >= 5;
        cells.push(
          <button key={ds} disabled={past} onClick={()=>{
            setDateOffset(Math.round((dt - today0) / 864e5));
            if (timeVal != null && slotState(ds, timeVal, isToday) !== "free") setTimeVal(null);
            next();
          }} style={BTN({minHeight:42,padding:0,flexDirection:"column",gap:3,fontSize:14,fontWeight:800,
            opacity:past?0.22:closed?0.45:1,cursor:past?"default":"pointer",
            color:sel?"#1a1200":wk?ACCENT:TEXT,
            ...(sel && {background:`linear-gradient(165deg,${GOLD},#e6a800)`,border:`1.5px solid ${GOLD}`,boxShadow:`0 4px 12px ${GOLD}55`}),
            ...(isToday && !sel && {border:`1.5px solid ${GOLD}`})})}>
            <span>{d}</span>
            <span style={{width:4,height:4,borderRadius:"50%",background:past?"transparent":sel?"#1a1200":closed?TEXT_FAINT:free?GREEN:RED}}/>
          </button>
        );
      }
      return (
        <>
          <div style={{display:"grid",gridTemplateColumns:"46px 1fr 46px",gap:8,alignItems:"center",marginBottom:10}}>
            <button aria-label="Попередній місяць" disabled={!canPrev} onClick={()=>setCalMonth(new Date(y,mo-1,1))} style={BTN({padding:0,fontSize:20,opacity:canPrev?1:0.3})}>‹</button>
            <div style={{textAlign:"center",fontSize:15,fontWeight:800,color:TEXT}}>{`${MONTHS[mo]} ${y}`}</div>
            <button aria-label="Наступний місяць" onClick={()=>setCalMonth(new Date(y,mo+1,1))} style={BTN({padding:0,fontSize:20})}>›</button>
          </div>
          <div style={GRID(7,5)}>
            {_DLABELS.map((l,i)=><div key={l} style={{textAlign:"center",fontSize:11,fontWeight:700,color:i>=5?ACCENT:TEXT_FAINT,paddingBottom:2}}>{l}</div>)}
            {cells}
          </div>
          <div style={{display:"flex",justifyContent:"center",flexWrap:"wrap",gap:"4px 14px",marginTop:10,fontSize:11,color:TEXT_FAINT}}>
            <span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:6,height:6,borderRadius:"50%",background:GREEN}}/><span>є вільний час</span></span>
            <span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:6,height:6,borderRadius:"50%",background:RED}}/><span>все зайнято</span></span>
            <span style={{display:"inline-flex",alignItems:"center",gap:5}}><span style={{width:6,height:6,borderRadius:"50%",background:TEXT_FAINT}}/><span>вихідний</span></span>
          </div>
        </>
      );
    }
    if (curStep.k === "t") {
      const isToday = dateOffset === 0;
      // Скільки хвилин вільно від цього часу до наступного запису (або кінця дня)
      const dayB = byDate[nbDateStr] || [];
      const gapOf = (m) => Math.max(0, Math.min(weMin, ...dayB.filter(x => x.startMin >= m).map(x => x.startMin)) - m);
      const fmtGap = (g) => g >= 60 ? `${Math.floor(g/60)} год${g%60 ? ` ${g%60}` : ""}` : `${g} хв`;
      // Час поза робочими годинами цього дня лишається доступним, але позначений і не рахується як «вільно»
      const win = dayWin(nbDateStr), dayOff = isClosed(nbDateStr);
      const st = timeItems.map(t => ({ ...t, s: slotState(nbDateStr, t.value, isToday), gap: gapOf(t.value),
        off: !dayOff && (t.value < win.st || t.value >= win.en) }));
      const freeCnt = st.filter(t => t.s === "free" && !t.off).length;
      return (
        <>
          <SL>{`${dayLbl} · вільно ${freeCnt}`}</SL>
          {isClosed(nbDateStr) && <div style={{fontSize:12,color:ACCENT,marginBottom:8}}>Цей день у розкладі вихідний</div>}
          <div style={GRID(4,6)}>
            {st.filter(t => t.s !== "past").map(t => {
              const busy = t.s === "busy", on = t.value === timeVal && !busy;
              const lunch = lunchOn && t.value >= lS && t.value < lE;
              return (
                <button key={t.value} disabled={busy} onClick={()=>{setTimeVal(t.value);next();}} style={BTN({
                  minHeight:48,padding:0,fontSize:15,fontWeight:800,flexDirection:"column",gap:1,
                  ...(busy && {opacity:0.3,textDecoration:"line-through",cursor:"default",boxShadow:"none"}),
                  ...(t.off && !busy && !on && {opacity:0.5}),
                  ...(lunch && !on && {background:`repeating-linear-gradient(45deg,${ink(0.03)},${ink(0.03)} 6px,${ink(0.08)} 6px,${ink(0.08)} 12px)`,color:TEXT_DIM,boxShadow:"none"}),
                  ...(on && {background:`linear-gradient(160deg,${BLUE},#3b7ae8)`,border:`1.5px solid ${BLUE}`,color:"#fff",boxShadow:`0 0 14px ${BLUE}77`})})}>
                  <span>{t.label}</span>
                  {!busy && t.off && <span style={{fontSize:9,fontWeight:700,opacity:0.8,maxWidth:"100%",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>поза графіком</span>}
                  {!busy && !t.off && t.gap < 600 && <span style={{fontSize:10,fontWeight:700,opacity:on?0.9:0.6}}>{fmtGap(t.gap)}</span>}
                </button>
              );
            })}
          </div>
          {!freeCnt && <div style={{fontSize:12,color:TEXT_FAINT,textAlign:"center",marginTop:10}}>Вільного часу немає — оберіть іншу дату</div>}
        </>
      );
    }
    if (curStep.k === "svc") return (
      <div style={GRID(1,6)}>
        {activeServices.map(s => {
          const on = s.id === svcId, c = colorOf(s.colorId || (s.type==="school"?"green":"yellow")), ok = fits(s.duration);
          return (
            <button key={s.id} onClick={()=>{ setSvcId(s.id); setDurSel(null); next(); }}
              style={BTN({justifyContent:"space-between",textAlign:"left",
                ...(on && {background:`${c}1a`,border:`1.5px solid ${c}`,boxShadow:`0 4px 14px ${c}2a`})})}>
              <span style={{width:9,height:9,borderRadius:"50%",background:c,flexShrink:0}}/>
              <span style={{display:"flex",flexDirection:"column",minWidth:0,flex:1}}>
                <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{s.name}</span>
                {!ok && <span style={{fontSize:11,color:RED,fontWeight:600}}>Не вміщається в цей час</span>}
              </span>
              <span style={{fontSize:12,fontWeight:700,color:on?c:TEXT_FAINT,whiteSpace:"nowrap"}}>{s.price}₴ · {s.duration} хв</span>
            </button>
          );
        })}
        {!activeServices.length && <div style={{fontSize:12,color:TEXT_FAINT,textAlign:"center"}}>Немає активних послуг</div>}
      </div>
    );
    // Мітки та деталі
    const need = [];
    if (finalName.length <= 1) need.push("учня");
    if (timeVal == null) need.push("час");
    if (!selSvc) need.push("послугу");
    const msg = need.length ? `Оберіть ${need.join(", ")}, щоб створити запис`
      : durOutside ? "Запис виходить за робочий час — оберіть раніший час або коротшу послугу"
      : durBusy ? "Цей час зайнятий або заблокований — оберіть інший" : null;
    const tl = TAG_PRESETS.filter(t => t.id !== "first");
    return (
      <div style={{display:"flex",flexDirection:"column",gap:12}}>
        <div>
          <SL>Мітки</SL>
          <div style={GRID(2)}>
            {tl.map((tp, ti) => {
              const isDebt = tp.id === "debt";
              const on = isDebt ? debtTagOn : newTag === tp.id;
              return (
                <button key={tp.id} type="button" onClick={()=>{
                  if (isDebt) { if (debtTagOn) { setDebtOn(false); setDebtAmount(""); } else { setDebtOn(true); setNewTag(null); } }
                  else { setNewTag(on ? null : tp.id); if (!on) { setDebtOn(false); setDebtAmount(""); } }
                }} style={BTN({
                  ...(ti === tl.length - 1 && tl.length % 2 === 1 && {gridColumn:"1 / -1"}),
                  ...(on && {border:`1.5px solid ${tp.color}`,background:`${tp.color}26`,boxShadow:`0 0 10px ${tp.color}55`})})}>
                  <span>{tp.icon}</span><span>{tp.label}</span>
                </button>
              );
            })}
          </div>
          {debtTagOn && (
            <input type="number" inputMode="decimal" min="0" autoFocus placeholder="Сума боргу, ₴"
              value={debtAmount} onChange={e=>setDebtAmount(e.target.value)} style={{...INP,marginTop:8}}/>
          )}
        </div>

        {selSvc && (
          <div>
            <SL>{"Тривалість, хв"}</SL>
            <DurPicker value={dur} onChange={v=>setDurSel(v)}/>
          </div>
        )}

        {!finalPhone && finalName.length > 1 && (
          <div>
            <SL>Телефон учня</SL>
            <PhoneField placeholder="+380..." value={isNewStudent ? newPhone : phone} onChange={isNewStudent ? setNewPhone : setPhone} inputStyle={INP}/>
            {dupeBanner && <div style={{marginTop:8}}>{dupeBanner}</div>}
          </div>
        )}

        <input type="text" placeholder="Примітка (необов'язково)" value={note} onChange={e=>setNote(e.target.value)} style={INP}/>

        {selSvc && (
          <div style={{display:"flex",alignItems:"center",gap:10,padding:"10px 13px",borderRadius:14,background:`${GOLD}14`,border:`1px solid ${GOLD}30`}}>
            <span style={{fontSize:15}}>💰</span>
            <div style={{fontSize:15,fontWeight:800,color:GOLD}}>{nbPrice}₴</div>
            <div style={{fontSize:12,color:TEXT_DIM}}>· {dur} хв</div>
            {timeVal!=null && <div style={{marginLeft:"auto",fontSize:12,color:TEXT_DIM}}>{`${fmtTime(timeVal)} → ${fmtTime(timeVal + dur)}`}</div>}
          </div>
        )}

        {msg && <div style={{fontSize:12,color:need.length ? TEXT_FAINT : ACCENT,textAlign:"center"}}>{msg}</div>}
      </div>
    );
  };

  const footer = () => {
    if (curStep.k === "cl" && isNewStudent) return <>
      <button onClick={()=>{setSelStudent(null);setNewName("");setNewPhone("");}} style={btnSecondary}><span>‹</span><span>До списку</span></button>
      {nextBtn(clientOk)}
    </>;
    if (curStep.k === "cl") return <>
      <button onClick={_close} style={btnSecondary}>Скасувати</button>
      {nextBtn(clientOk)}
    </>;
    if (curStep.k === "fin") return <>
      {backBtn}
      <button disabled={!canConfirm} onClick={handleConfirm} style={btnPrimary(canConfirm)}><span>Створити</span><span>✓</span></button>
    </>;
    return <>{backBtn}{nextBtn(curStep.k==="d" || (curStep.k==="t" ? timeVal!=null : !!selSvc))}</>;
  };

  // Чіпси з уже обраним — тап повертає на крок
  const chips = [
    [0, finalName.length > 1 ? finalName.split(" ").slice(0,2).join(" ") : null],
    [1, dayLbl],
    [2, timeVal != null ? fmtTime(timeVal) : null],
    [3, selSvc?.name],
  ].filter(([i, v]) => i < step && v);

  const cardAnim = closing || leaving ? `_nb-out 0.2s ease-in forwards` : `_nb-pop 0.55s cubic-bezier(0.34,1.56,0.64,1) both`;

  return (
    <>
      <style>{`
        @keyframes _nb-pop{0%{transform:scale(.5);opacity:0}60%{transform:scale(1.04);opacity:1}80%{transform:scale(.98)}100%{transform:scale(1)}}
        @keyframes _nb-out{to{transform:scale(.7);opacity:0}}
        @keyframes _nb-bg-in{from{opacity:0}to{opacity:1}}
        @keyframes _nb-bg-out{from{opacity:1}to{opacity:0}}
        ._nb-card button:not(:disabled):active{transform:scale(.96)}
      `}</style>
      <div onClick={closing ? undefined : _close} style={{
        position:"fixed",inset:0,zIndex:200,
        background:shade(0.55),
        display:"flex",alignItems:"center",justifyContent:"center",
        backdropFilter:"blur(8px)",
        animation: closing ? `_nb-bg-out 0.26s ease-in forwards` : `_nb-bg-in 0.2s ease-out`,
      }}>
        <div onClick={e=>e.stopPropagation()} style={{width:"calc(100% - 24px)",maxWidth:440,display:"flex",justifyContent:"center",
          transform:`translateY(${dragY}px)`,transition:dragRef.current != null ? "none" : "transform .25s cubic-bezier(0.34,1.56,0.64,1)"}}>
        <div key={step} className="_nb-card"
          onAnimationEnd={closing ? (e)=>{ if (e.target !== e.currentTarget) return; setClosing(false); onClose(); } : undefined}
          style={{
            position:"relative",
            width:"100%",background:BG_DEEP,
            borderRadius:24,
            boxShadow:`0 0 0 1px rgba(34,197,94,0.25), 0 16px 60px ${shade(0.6)}`,
            maxHeight:"88vh",display:"flex",flexDirection:"column",overflow:"hidden",
            pointerEvents: closing || leaving ? "none" : undefined,
            animation: cardAnim,
          }}>
          <button aria-label="Закрити" onClick={_close} style={{
            position:"absolute", top:10, right:12, zIndex:5,
            width:28, height:28, borderRadius:8, border:"none", cursor:"pointer",
            background:"rgba(239,68,68,0.18)", color:"#ef4444",
            display:"flex", alignItems:"center", justifyContent:"center",
            fontSize:14, fontWeight:800, lineHeight:1,
          }}>✕</button>

          {/* Шапка */}
          <div {...swipe} style={{
            padding:"8px 18px 12px",flexShrink:0,touchAction:"none",
            background:"linear-gradient(145deg,rgba(34,197,94,0.12),rgba(22,163,74,0.05))",
            borderBottom:"1px solid rgba(34,197,94,0.15)",
          }}>
            <div style={{width:36,height:4,borderRadius:2,background:"rgba(34,197,94,0.35)",margin:"0 auto 8px"}}/>
            <div style={{padding:"0 36px",textAlign:"center"}}>
              <div style={{fontSize:17,fontWeight:800,color:TEXT}}><span style={{display:"inline-flex",alignItems:"center",gap:7}}><span style={{fontSize:20}}>{curStep.ic}</span>{curStep.t}</span></div>
              <div style={{marginTop:5,fontSize:12,fontWeight:700,color:TEXT_FAINT}}>{`Крок ${step+1} з ${STEPS.length}`}</div>
            </div>
            <div style={{display:"flex",gap:5,justifyContent:"center",marginTop:8}}>
              {STEPS.map((s,i)=><span key={s.k} style={{width:24,height:4,borderRadius:2,background:i<=step?GREEN:ink(0.08),boxShadow:i<=step?`0 0 6px ${GREEN}99`:"none"}}/>)}
            </div>
          </div>

          {chips.length > 0 && (
            <div style={{display:"flex",flexWrap:"wrap",gap:6,justifyContent:"center",padding:"10px 14px 0",flexShrink:0}}>
              {chips.map(([i,v]) => (
                <button key={i} onClick={()=>go(i)} style={{padding:"4px 10px",borderRadius:12,border:`1px solid ${BORDER}`,background:SURFACE,boxShadow:SHADOW_OUT,
                  color:TEXT,fontSize:12,fontWeight:700,cursor:"pointer",fontFamily:"inherit",maxWidth:"100%",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{v}</button>
              ))}
            </div>
          )}

          <div style={{flex:1,minHeight:0,overflowY:"auto",WebkitOverflowScrolling:"touch",scrollbarWidth:"none",padding:"14px 14px 4px"}}>
            {repeatCard}
            {body()}
          </div>

          <div style={{...GRID(2),padding:"12px 14px 14px",flexShrink:0}}>
            {footer()}
          </div>
        </div>
        </div>
      </div>
    </>
  );
}
