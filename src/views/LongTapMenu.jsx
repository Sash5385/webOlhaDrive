import { RAD } from "../radius.js";
import { useContext } from "react";
import { GREEN, ThemeContext } from "../theme.js";
import { TEXT_FAINT, fmtTime } from "./admin-shared.js";
import { db } from "../firebase";
import { dbFail } from "../errorReporter.js";
import { ref, update } from "firebase/database";

export default function LongTapMenu(props) {
  const { SHEET } = useContext(ThemeContext); // суцільний фон шита для «Туману»
  const { BG_DEEP, BORDER, SURFACE, TEXT, glow, ink, longTapMenu, ltmClosing, ltmOpenedAtRef, ltmScatter, setFormData, setLongTapMenu, setLtmClosing, setLtmScatter, setPersonalEventData, shade, toggleDayBlocked } = props;
  return (
    <>

    {(longTapMenu || ltmClosing || ltmScatter) && (()=>{
      const _menu = longTapMenu || {};
      const _closeLtm = () => setLtmClosing(true);
      const _scatterLtm = (cb) => {
        setLtmScatter(true);
        setTimeout(() => { setLtmScatter(false); setLongTapMenu(null); if(cb) cb(); }, 400);
      };
      const _ltmD = _menu.dateStr ? new Date(_menu.dateStr + "T12:00:00") : new Date();
      const _ltmLabel = _ltmD.toLocaleDateString("uk", { weekday:"short", day:"numeric", month:"short" });
      const _anyClose = ltmClosing || ltmScatter;
      return (
      <>
        <style>{`
          @keyframes _ltm-up{from{transform:translateY(100%)}to{transform:translateY(0)}}
          @keyframes _ltm-down{from{transform:translateY(0);opacity:1}to{transform:translateY(100%);opacity:0}}
          @keyframes _ltm-bg-in{from{opacity:0}to{opacity:1}}
          @keyframes _ltm-bg-out{from{opacity:1}to{opacity:0}}
          @keyframes _ltm-sc-sheet{from{opacity:1}to{opacity:0}}
          @keyframes _ltm-sc-l{from{transform:translate(0,0) rotate(0);opacity:1}to{transform:translate(-180px,70px) rotate(-22deg);opacity:0}}
          @keyframes _ltm-sc-c{from{transform:translate(0,0) scale(1);opacity:1}to{transform:translate(0,-90px) scale(0.3);opacity:0}}
          @keyframes _ltm-sc-r{from{transform:translate(0,0) rotate(0);opacity:1}to{transform:translate(180px,70px) rotate(22deg);opacity:0}}
          @keyframes _ltm-sc-chips{from{transform:translateY(0);opacity:1}to{transform:translateY(-50px);opacity:0}}
        `}</style>
        <div onClick={_anyClose ? undefined : ()=>{ if (Date.now() - ltmOpenedAtRef.current < 700) return; _closeLtm(); }} style={{
          position:"fixed",inset:0,zIndex:200,
          background:`${shade(0.55)}`,
          display:"flex",alignItems:"flex-end",
          animation: _anyClose ? `_ltm-bg-out 0.38s ease-in forwards` : `_ltm-bg-in 0.2s ease-out`,
        }}>
          <div onClick={e=>e.stopPropagation()}
            onAnimationEnd={ltmClosing ? ()=>{ setLtmClosing(false); setLongTapMenu(null); } : undefined}
            style={{
              width:"100%",
              background: SHEET || `linear-gradient(180deg,${SURFACE},${BG_DEEP})`,
              borderRadius:"20px 20px 0 0",
              padding:"10px 16px 32px",
              boxShadow:`0 -8px 40px ${shade(0.6)},inset 0 1px 0 ${glow(0.08)}`,
              border:`1px solid ${BORDER}`,borderBottom:"none",
              position:"relative",
              pointerEvents: _anyClose ? "none" : undefined,
              animation: ltmClosing
                ? `_ltm-down 0.26s ease-in forwards`
                : ltmScatter
                  ? `_ltm-sc-sheet 0.38s ease-in forwards`
                  : `_ltm-up 0.38s cubic-bezier(0.34,1.56,0.64,1)`, paddingBottom:"calc(32px + env(safe-area-inset-bottom, 0px))" }}>
            {!_anyClose && (
              <button aria-label="Закрити" onClick={_closeLtm} style={{
                position:"absolute",top:10,right:12,zIndex:5,
                width:26,height:26,borderRadius:RAD.sm,border:"none",cursor:"pointer",
                background:"rgba(239,68,68,0.18)",color:"#ef4444",
                display:"flex",alignItems:"center",justifyContent:"center",
                fontSize:13,fontWeight:800,lineHeight:1,
              }}>✕</button>
            )}
            <div style={{width:36,height:4,borderRadius:2,background:ink(0.18),margin:"0 auto 14px"}}/>
            {!ltmClosing && <div style={{marginBottom:16,
              ...(ltmScatter ? {animation:`_ltm-sc-chips 0.25s ease-in forwards`} : {}),
            }}>
              <div style={{fontSize:11,color:TEXT_FAINT,fontWeight:600,marginBottom:8}}>{_ltmLabel}</div>
              <div style={{display:"flex",gap:4,alignItems:"center"}}>
                {[-60,-30,0,30,60].map(delta=>{
                  const _cm = _menu.startMin + delta;
                  if (_cm < 0 || _cm > 23*60+30) return null;
                  const _isActive = _cm === (_menu.selectedMin ?? _menu.startMin);
                  return (
                    <button key={delta} onClick={()=>setLongTapMenu(prev=>({...prev,selectedMin:_cm}))} style={{
                      flex:1,padding:"8px 2px",borderRadius:RAD.lg,cursor:"pointer",fontFamily:"inherit",
                      background: _isActive ? ink(0.14) : "transparent",
                      color: _isActive ? TEXT : TEXT_FAINT,
                      fontSize: _isActive ? 18 : 13,
                      fontWeight: _isActive ? 900 : 500,
                      letterSpacing: _isActive ? 0.3 : 0,
                      border: _isActive ? `1px solid ${ink(0.22)}` : `1px solid ${ink(0.07)}`,
                      transition: ltmScatter ? "none" : "all 0.15s",
                      textAlign:"center",
                    }}>
                      {fmtTime(_cm)}
                    </button>
                  );
                })}
              </div>
            </div>}
            {!ltmClosing && <div style={{display:"flex",gap:10}}>
              {/* Доступна і на закритому дні — адмін може вручну відкрити
                  окремий слот, не відкриваючи весь день. */}
              <button onClick={()=>{
                  const _sm = _menu.selectedMin ?? _menu.startMin;
                  const _hh = String(Math.floor(_sm/60)).padStart(2,'0');
                  const _mm = String(_sm%60).padStart(2,'0');
                  // lunchOverride — сигнал клієнту не ховати цей слот своїм
                  // фільтром обідньої перерви.
                  update(ref(db, `timeslots/${_menu.dateStr}/slot${_hh}${_mm}`), { available: true, time: `${_hh}:${_mm}`, lunchOverride: true }).catch(dbFail("admin-v5:4830"));
                  _closeLtm();
                }} style={{
                  flex:1,padding:"16px 8px",borderRadius:RAD.md,cursor:"pointer",fontFamily:"inherit",
                  background:`linear-gradient(160deg,rgba(99,211,120,0.22),rgba(34,197,94,0.14))`,
                  color:GREEN,fontSize:12,fontWeight:800,
                  display:"flex",flexDirection:"column",alignItems:"center",gap:6,
                  border:`1px solid rgba(99,211,120,0.28)`,
                  ...(ltmScatter ? {animation:`_ltm-sc-l 0.32s ease-in forwards`} : {}),
                }}>
                  <span style={{fontSize:24}}>🕐</span>
                  Вільний слот
                </button>
              <button onClick={()=>{
                setPersonalEventData({ dateStr: _menu.dateStr, time: fmtTime(_menu.selectedMin ?? _menu.startMin) });
                _scatterLtm();
              }} style={{
                flex:1,padding:"16px 8px",borderRadius:RAD.md,cursor:"pointer",fontFamily:"inherit",
                background:"rgba(45,212,191,0.1)",
                color:"#2dd4bf",fontSize:12,fontWeight:800,
                display:"flex",flexDirection:"column",alignItems:"center",gap:6,
                border:"1px solid rgba(45,212,191,0.22)",
                ...(ltmScatter ? {animation:`_ltm-sc-c 0.28s ease-in forwards`} : {}),
              }}>
                <span style={{fontSize:24}}>📌</span>
                Особиста подія
              </button>
              <button onClick={()=>{
                const _sm = _menu.selectedMin ?? _menu.startMin;
                const today = new Date(); today.setHours(0,0,0,0);
                const dayOffset = Math.floor((new Date(_menu.dateStr + "T12:00:00") - today) / 86400000);
                setFormData({ day: Math.max(0, dayOffset), startMin: _sm });
                _scatterLtm();
              }} style={{
                flex:1,padding:"16px 8px",borderRadius:RAD.md,cursor:"pointer",fontFamily:"inherit",
                background:"rgba(99,102,241,0.1)",
                color:"#818cf8",fontSize:12,fontWeight:800,
                display:"flex",flexDirection:"column",alignItems:"center",gap:6,
                border:"1px solid rgba(99,102,241,0.22)",
                ...(ltmScatter ? {animation:`_ltm-sc-c 0.28s ease-in forwards`} : {}),
              }}>
                <span style={{fontSize:24}}>📝</span>
                Додати запис
              </button>
              <button onClick={()=>{
                toggleDayBlocked(_menu.dateStr);
                _closeLtm();
              }} style={{
                flex:1,padding:"16px 8px",borderRadius:RAD.md,cursor:"pointer",fontFamily:"inherit",
                background:"rgba(239,68,68,0.09)",
                color:"#f87171",fontSize:12,fontWeight:800,
                display:"flex",flexDirection:"column",alignItems:"center",gap:6,
                border:"1px solid rgba(239,68,68,0.2)",
                ...(ltmScatter ? {animation:`_ltm-sc-r 0.32s ease-in forwards`} : {}),
              }}>
                <span style={{fontSize:24}}>{_menu.isClosedDay ? "🔓" : "🔒"}</span>
                {_menu.isClosedDay ? "Відкрити" : "Закрити"} день
              </button>
            </div>}
          </div>
        </div>
      </>
      );
    })()}
    </>
  );
}
