import { RAD } from "../radius.js";
import { GOLD, GREEN } from "../theme.js";
import { TEXT_FAINT, fmtTime } from "./admin-shared.js";

export default function SlotOptionsSheet(props) {
  const { isBusyAt, openSlots, BG_DEEP, TEXT, applySlotOption, deleteSlot, fixedPriceEditing, fixedPriceInput, ink, ltmOpenedAtRef, setBroadcastInit, setFixedPriceEditing, setFixedPriceInput, setFormData, setPersonalEventData, setSlotClosing, setSlotOptions, setSurchargeEditing, settings, shade, slotClosing, slotOptions, surchargeEditing, toggleSlotFree } = props;
  return (
    <>
    {/* ── Меню опцій слота (довгий тап на вільний слот) — bottom sheet ── */}
    {(slotOptions || slotClosing) && (()=>{
      const _so0 = slotOptions || {};
      const _closeSO = () => { setFixedPriceEditing(false); setSlotClosing(true); };
      const _soStartMin = _so0.startTime
        ? (([h,m]) => h*60+m)(_so0.startTime.split(":").map(Number))
        : 0;
      const _soSelMin = _so0.selectedMin ?? _soStartMin;
      // Позначки й кнопки — для вибраного чипом часу, а не для слота, з якого відкрили меню
      const _so = { ..._so0, slot: openSlots[_so0.dateStr]?.[fmtTime(_soSelMin)] || (_soSelMin === _soStartMin ? _so0.slot : null) || {} };
      return (
      <>
        <style>{`
          @keyframes _so-up{from{transform:translateY(100%)}to{transform:translateY(0)}}
          @keyframes _so-down{from{transform:translateY(0);opacity:1}to{transform:translateY(100%);opacity:0}}
          @keyframes _so-bg-in{from{opacity:0}to{opacity:1}}
          @keyframes _so-bg-out{from{opacity:1}to{opacity:0}}
        `}</style>
        <div onClick={slotClosing ? undefined : ()=>{ if (Date.now() - ltmOpenedAtRef.current < 700) return; _closeSO(); }} style={{
          position:"fixed",inset:0,zIndex:200,
          background:shade(0.55),
          display:"flex",alignItems:"flex-end",justifyContent:"center",
          backdropFilter:"blur(8px)",
          animation: slotClosing ? `_so-bg-out 0.26s ease-in forwards` : `_so-bg-in 0.2s ease-out`,
        }}>
          <div onClick={e=>e.stopPropagation()}
            onAnimationEnd={slotClosing ? ()=>{ setSlotClosing(false); setSlotOptions(null); } : undefined}
            style={{
              position:"relative",
              width:"100%",maxWidth:480,
              background:BG_DEEP,
              borderRadius:"24px 24px 0 0",
              boxShadow:`0 -2px 0 rgba(34,197,94,0.3), 0 -16px 60px ${shade(0.6)}`,
              maxHeight:"85vh",overflowY:"auto",
              WebkitOverflowScrolling:"touch",scrollbarWidth:"none",
              pointerEvents: slotClosing ? "none" : undefined,
              animation: slotClosing
                ? `_so-down 0.26s ease-in forwards`
                : `_so-up 0.38s cubic-bezier(0.34,1.56,0.64,1)`, paddingBottom:"calc(0px + env(safe-area-inset-bottom, 0px))" }}>
            <button aria-label="Закрити" onClick={_closeSO} style={{
              position:"absolute",top:10,right:12,zIndex:5,
              width:26,height:26,borderRadius:RAD.sm,border:"none",cursor:"pointer",
              background:"rgba(239,68,68,0.18)",color:"#ef4444",
              display:"flex",alignItems:"center",justifyContent:"center",
              fontSize:13,fontWeight:800,lineHeight:1,
            }}>✕</button>
            {/* header (includes handle) */}
            <div style={{
              padding:"10px 18px 14px",
              background:"linear-gradient(145deg,rgba(34,197,94,0.12),rgba(22,163,74,0.05))",
              borderBottom:"1px solid rgba(34,197,94,0.15)",
              borderRadius:"24px 24px 0 0",
            }}>
              <div style={{width:36,height:4,borderRadius:2,background:"rgba(34,197,94,0.35)",margin:"0 auto 12px"}}/>
              <div style={{fontSize:18,fontWeight:800,color:"#22c55e"}}>🟢 Вільний слот</div>
              <div style={{fontSize:12,color:TEXT_FAINT}}>{_so.dateStr} · {fmtTime(_soSelMin)}</div>
            </div>
            {/* time chips */}
            <div style={{padding:"12px 16px 4px"}}>
              <div style={{fontSize:11,color:TEXT_FAINT,fontWeight:600,marginBottom:8}}>Оберіть час</div>
              <div style={{display:"flex",gap:4,alignItems:"center"}}>
                {[-60,-30,0,30,60].map(delta=>{
                  const _cm = _soStartMin + delta;
                  if (_cm < 0 || _cm > 23*60+59) return null;
                  // Час, зайнятий уроком чи подією, — не «вільний слот»: дії нижче зачепили б чужий запис
                  if (delta !== 0 && isBusyAt(_so.dateStr, _cm)) return null;
                  const _isActive = _cm === _soSelMin;
                  return (
                    <button key={delta} onClick={()=>setSlotOptions(prev=>({...prev, selectedMin:_cm}))} style={{
                      flex:1,padding:"8px 2px",borderRadius:RAD.lg,cursor:"pointer",fontFamily:"inherit",
                      background: _isActive ? ink(0.14) : "transparent",
                      color: _isActive ? TEXT : TEXT_FAINT,
                      fontSize: _isActive ? 18 : 13,
                      fontWeight: _isActive ? 900 : 500,
                      border: _isActive ? `1px solid ${ink(0.22)}` : `1px solid ${ink(0.07)}`,
                      transition:"all 0.15s",
                      textAlign:"center",
                    }}>
                      {fmtTime(_cm)}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* actions */}
            <div style={{padding:"8px 10px 12px",display:"flex",flexDirection:"column",gap:5}}>
              {/* Додати букінг */}
              <button onClick={()=>{
                const today = new Date(); today.setHours(0,0,0,0);
                const slotDate = new Date(_so.dateStr + "T00:00:00");
                const day = Math.round((slotDate - today) / (1000 * 60 * 60 * 24));
                setFormData({ startMin: _soSelMin, day });
                setSlotOptions(null);
              }} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(245,158,11,0.09)",borderRadius:RAD.md,
                color:"#f59e0b",fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>👤</span> Додати букінг
              </button>
              {/* Особиста подія */}
              <button onClick={()=>{
                setPersonalEventData({ dateStr: _so.dateStr, time: fmtTime(_soSelMin), slot: _so.slot });
                setSlotOptions(null);
              }} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(45,212,191,0.09)",borderRadius:RAD.md,
                color:"#2dd4bf",fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>📌</span> Особиста подія
              </button>
              {/* Розіслати учням */}
              <button onClick={()=>{
                setBroadcastInit({ date: _so.dateStr, slot: fmtTime(_soSelMin) });
                setSlotOptions(null);
              }} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(129,140,248,0.09)",borderRadius:RAD.md,
                color:"#818cf8",fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>📣</span> Розіслати учням
              </button>
              {/* VIP слот */}
              <button onClick={()=>applySlotOption(_so.dateStr, fmtTime(_soSelMin), "vip")} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(192,132,252,0.09)",borderRadius:RAD.md,
                color:"#c084fc",fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>👑</span> VIP слот
                {_so.slot?.vipOnly && <span style={{marginLeft:"auto",fontSize:11,color:"#c084fc",opacity:0.7}}>✓ активний</span>}
              </button>
              {/* Приватний слот */}
              <button onClick={()=>applySlotOption(_so.dateStr, fmtTime(_soSelMin), "private")} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(234,179,8,0.09)",borderRadius:RAD.md,
                color:"#eab308",fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>🚗</span> Приватний слот
                {_so.slot?.privateOnly && <span style={{marginLeft:"auto",fontSize:11,color:"#eab308",opacity:0.7}}>✓ активний</span>}
              </button>
              {/* Фіксована ціна — повністю замінює тарифну ціну послуги для цього слота */}
              <button onClick={()=>{
                setFixedPriceInput(_so.slot?.fixedPrice != null ? String(_so.slot.fixedPrice) : "");
                setFixedPriceEditing(v=>!v);
              }} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(74,222,128,0.09)",borderRadius:RAD.md,
                color:GREEN,fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>💰</span> Фіксована ціна
                {_so.slot?.fixedPrice != null && <span style={{marginLeft:"auto",fontSize:11,color:GREEN,opacity:0.8}}>{_so.slot.fixedPrice}₴</span>}
              </button>
              {fixedPriceEditing && (
                <div style={{display:"flex",gap:8,padding:"2px 2px 6px"}}>
                  <input type="number" min={0} step={50} autoFocus value={fixedPriceInput}
                    onChange={e=>setFixedPriceInput(e.target.value)}
                    placeholder="Сума, ₴"
                    style={{flex:1,padding:"10px 12px",borderRadius:RAD.sm,border:`1px solid ${ink(0.12)}`,background:BG_DEEP,color:TEXT,fontSize:14,fontWeight:700,fontFamily:"inherit"}}/>
                  {_so.slot?.fixedPrice != null && (
                    <button onClick={()=>{ applySlotOption(_so.dateStr, fmtTime(_soSelMin), "fixedPrice_remove"); setFixedPriceEditing(false); }} style={{
                      padding:"10px 14px",borderRadius:RAD.sm,border:"none",cursor:"pointer",fontFamily:"inherit",
                      background:"rgba(239,68,68,0.12)",color:"#f87171",fontSize:13,fontWeight:700,
                    }}>Скинути</button>
                  )}
                  <button onClick={()=>{
                    const n = Math.max(0, parseInt(fixedPriceInput, 10) || 0);
                    if (!fixedPriceInput || n <= 0) return;
                    applySlotOption(_so.dateStr, fmtTime(_soSelMin), { fixedPrice: n });
                    setFixedPriceEditing(false);
                  }} style={{
                    padding:"10px 16px",borderRadius:RAD.sm,border:"none",cursor:"pointer",fontFamily:"inherit",
                    background:GREEN,color:"#062910",fontSize:13,fontWeight:800,
                  }}>Застосувати</button>
                </div>
              )}
              {/* Надбавка — фіксована сума з налаштувань (Settings → Надбавки) */}
              <button onClick={()=>setSurchargeEditing(v=>!v)} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(245,158,11,0.09)",borderRadius:RAD.md,
                color:GOLD,fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>⚡</span> Надбавка
                {_so.slot?.surcharge ? <span style={{marginLeft:"auto",fontSize:11,color:GOLD,opacity:0.8}}>+{_so.slot.surcharge}₴</span> : null}
              </button>
              {surchargeEditing && (
                <div style={{display:"flex",gap:6,padding:"2px 2px 6px"}}>
                  {(settings.surcharges?.length ? settings.surcharges : [100,200,300]).map(amt=>{
                    const _isActive = _so.slot?.surcharge === amt;
                    return (
                      <button key={amt} onClick={()=>{ applySlotOption(_so.dateStr, fmtTime(_soSelMin), amt); setSurchargeEditing(false); }} style={{
                        flex:1,padding:"9px 4px",borderRadius:RAD.lg,cursor:"pointer",fontFamily:"inherit",
                        background: _isActive ? "rgba(245,158,11,0.22)" : "transparent",
                        color: _isActive ? "#f59e0b" : GOLD,
                        fontSize:14,fontWeight:700,
                        border: _isActive ? `1px solid rgba(245,158,11,0.5)` : `1px solid ${ink(0.1)}`,
                        textAlign:"center",
                      }}>+{amt}₴</button>
                    );
                  })}
                  {_so.slot?.surcharge != null && (
                    <button aria-label="Видалити" onClick={()=>{ applySlotOption(_so.dateStr, fmtTime(_soSelMin), "surcharge_remove"); setSurchargeEditing(false); }} style={{
                      padding:"9px 12px",borderRadius:RAD.lg,border:"none",cursor:"pointer",fontFamily:"inherit",
                      background:"rgba(239,68,68,0.12)",color:"#f87171",fontSize:13,fontWeight:700,
                    }}>×</button>
                  )}
                </div>
              )}
              {/* Заблокувати / Розблокувати слот */}
              <button onClick={()=>{
                toggleSlotFree(_so.dateStr, fmtTime(_soSelMin), _so.slot);
                _closeSO();
              }} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background: _so.slot?.adminBlocked ? "rgba(34,197,94,0.09)" : "rgba(239,68,68,0.09)",
                borderRadius:RAD.md,
                color: _so.slot?.adminBlocked ? GREEN : "#f87171",
                fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>{_so.slot?.adminBlocked ? "🔓" : "🚫"}</span>
                {_so.slot?.adminBlocked ? "Розблокувати слот" : "Заблокувати слот"}
              </button>
              {/* Видалити слот повністю */}
              <button onClick={()=>{
                deleteSlot(_so.dateStr, fmtTime(_soSelMin));
                _closeSO();
              }} style={{
                width:"100%",padding:"13px 14px",border:"none",cursor:"pointer",
                background:"rgba(239,68,68,0.09)",borderRadius:RAD.md,
                color:"#f87171",fontSize:15,fontWeight:700,
                display:"flex",alignItems:"center",gap:10,
              }}>
                <span>🗑️</span> Видалити слот
              </button>
            </div>
            {/* Скинути — тільки якщо є що скидати */}
            {(_so.slot?.vipOnly || _so.slot?.privateOnly || _so.slot?.surcharge || _so.slot?.fixedPrice) && (
              <div style={{padding:"4px 16px 32px"}}>
                <button onClick={()=>applySlotOption(_so.dateStr, fmtTime(_soSelMin), "reset")} style={{
                  width:"100%",padding:"12px 0 0",border:"none",cursor:"pointer",
                  background:"none",color:TEXT_FAINT,fontSize:13,fontWeight:600,
                }}>Скинути</button>
              </div>
            )}
          </div>
        </div>
      </>
      );
    })()}
    </>
  );
}
