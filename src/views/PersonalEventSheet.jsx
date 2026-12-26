import { RAD } from "../radius.js";
import { useContext } from "react";
import { SCRIM, panel } from "../ui.jsx";
import { ThemeContext } from "../theme.js";

export default function PersonalEventSheet(props) {
  const { SHEET } = useContext(ThemeContext); // «Туман»: непрозора шторка замість скла
  const { BORDER, DIM, FAINT, SURFACE, SURF_HI, SURF_LO, TEXT, deletePersonalEvent, ink, peEditDate, peEditDur, peEditNote, peEditReminderHours, peEditTime, peEditTitle, personalEventView, savePersonalEventEdit, setPeEditDate, setPeEditDur, setPeEditNote, setPeEditReminderHours, setPeEditTime, setPeEditTitle, setPersonalEventView, shade } = props;
  return (
    <>
    {personalEventView && (
      <div onClick={()=>setPersonalEventView(null)} style={{
        position:"fixed",inset:0,zIndex:200,background:shade(SCRIM),
        display:"flex",alignItems:"center",justifyContent:"center",
        backdropFilter:"blur(8px)",
      }}>
        <div onClick={e=>e.stopPropagation()} style={{
          width:300,background:SHEET || panel(SURF_HI, SURFACE),borderRadius:RAD.lg,overflow:"hidden",
          boxShadow:`0 8px 40px ${shade(0.5)}, 0 0 0 1.5px rgba(45,212,191,0.3)`,
        }}>
          <div style={{padding:"14px 16px 12px",background:"rgba(45,212,191,0.1)",borderBottom:"1px solid rgba(45,212,191,0.15)",display:"flex",alignItems:"center",justifyContent:"space-between",gap:10}}>
            <div style={{fontSize:13,fontWeight:800,color:"#2dd4bf"}}>📌 Особиста подія</div>
            <button onClick={()=>setPersonalEventView(null)} aria-label="Закрити" style={{width:32,height:32,borderRadius:RAD.sm,border:"none",background:"rgba(239,68,68,0.18)",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",color:"#ef4444",fontSize:15,fontWeight:800,flexShrink:0,fontFamily:"inherit",padding:0}}>✕</button>
          </div>
          <div style={{padding:"14px 16px",display:"flex",flexDirection:"column",gap:12}}>
            <div>
              <div style={{fontSize:10,fontWeight:700,letterSpacing:1.2,color:FAINT,textTransform:"uppercase",marginBottom:6}}>Назва</div>
              <input
                value={peEditTitle}
                onChange={e=>setPeEditTitle(e.target.value)}
                style={{
                  width:"100%",padding:"9px 11px",borderRadius:RAD.sm,
                  background:SURF_LO,border:`1px solid ${BORDER}`,
                  color:TEXT,fontSize:14,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                }}
              />
            </div>
            <div style={{display:"flex",gap:8}}>
              <div style={{flex:1}}>
                <div style={{fontSize:10,fontWeight:700,letterSpacing:1.2,color:FAINT,textTransform:"uppercase",marginBottom:6}}>Дата</div>
                <input
                  type="date"
                  value={peEditDate}
                  onChange={e=>setPeEditDate(e.target.value)}
                  style={{
                    width:"100%",padding:"9px 11px",borderRadius:RAD.sm,
                    background:SURF_LO,border:`1px solid ${BORDER}`,
                    color:TEXT,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                  }}
                />
              </div>
              <div style={{flex:1}}>
                <div style={{fontSize:10,fontWeight:700,letterSpacing:1.2,color:FAINT,textTransform:"uppercase",marginBottom:6}}>Час</div>
                <div style={{display:"flex",gap:6}}>
                  <select
                    value={peEditTime.split(":")[0] || "09"}
                    onChange={e=>setPeEditTime(`${e.target.value}:${peEditTime.split(":")[1] || "00"}`)}
                    style={{
                      flex:1,padding:"9px 4px",borderRadius:RAD.sm,
                      background:SURF_LO,border:`1px solid ${BORDER}`,
                      color:TEXT,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                    }}
                  >
                    {Array.from({length:24},(_,h)=>String(h).padStart(2,"0")).map(h=>(
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                  <select
                    value={peEditTime.split(":")[1] || "00"}
                    onChange={e=>setPeEditTime(`${peEditTime.split(":")[0] || "09"}:${e.target.value}`)}
                    style={{
                      flex:1,padding:"9px 4px",borderRadius:RAD.sm,
                      background:SURF_LO,border:`1px solid ${BORDER}`,
                      color:TEXT,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                    }}
                  >
                    {["00","05","10","15","20","25","30","35","40","45","50","55"].map(m=>(
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            <div>
              <div style={{fontSize:10,fontWeight:700,letterSpacing:1.2,color:FAINT,textTransform:"uppercase",marginBottom:6}}>Тривалість</div>
              <div style={{display:"flex",gap:6}}>
                <select
                  value={String(Math.floor(peEditDur/60))}
                  onChange={e=>setPeEditDur(Math.max(15, Number(e.target.value)*60 + (peEditDur%60)))}
                  style={{
                    flex:1,padding:"9px 4px",borderRadius:RAD.sm,
                    background:SURF_LO,border:`1px solid ${BORDER}`,
                    color:TEXT,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                  }}
                >
                  {[0,1,2,3,4,5].map(h=>(
                    <option key={h} value={h}>{h} год</option>
                  ))}
                </select>
                <select
                  value={String(peEditDur%60).padStart(2,"0")}
                  onChange={e=>setPeEditDur(Math.max(15, Math.floor(peEditDur/60)*60 + Number(e.target.value)))}
                  style={{
                    flex:1,padding:"9px 4px",borderRadius:RAD.sm,
                    background:SURF_LO,border:`1px solid ${BORDER}`,
                    color:TEXT,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                  }}
                >
                  {["00","15","30","45"].map(m=>(
                    <option key={m} value={m}>{m} хв</option>
                  ))}
                </select>
              </div>
              <div style={{display:"flex",gap:4,marginTop:6}}>
                {[1,2,3,4,5].map(h=>(
                  <button key={h} onClick={()=>setPeEditDur(h*60)} style={{
                    flex:1,padding:"5px 0",borderRadius:RAD.sm,border:"none",cursor:"pointer",fontSize:11,fontWeight:700,fontFamily:"inherit",
                    background: peEditDur===h*60 ? "rgba(45,212,191,0.2)" : SURFACE,
                    color: peEditDur===h*60 ? "#2dd4bf" : DIM,
                  }}>{h}г</button>
                ))}
              </div>
            </div>
            <div>
              <div style={{fontSize:10,fontWeight:700,letterSpacing:1.2,color:FAINT,textTransform:"uppercase",marginBottom:6}}>Нотатка</div>
              <textarea
                value={peEditNote}
                onChange={e=>setPeEditNote(e.target.value)}
                rows={2}
                style={{
                  width:"100%",padding:"9px 11px",borderRadius:RAD.sm,resize:"none",
                  background:SURF_LO,border:`1px solid ${BORDER}`,
                  color:TEXT,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                }}
              />
            </div>
            <div>
              <div style={{fontSize:10,fontWeight:700,letterSpacing:1.2,color:FAINT,textTransform:"uppercase",marginBottom:6}}>⏰ Нагадування з будильником</div>
              <select
                value={peEditReminderHours ?? ""}
                onChange={e=>setPeEditReminderHours(e.target.value === "" ? null : Number(e.target.value))}
                style={{
                  width:"100%",padding:"9px 11px",borderRadius:RAD.sm,
                  background:SURF_LO,border:`1px solid ${BORDER}`,
                  color:TEXT,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",
                }}
              >
                <option value="">Без нагадування</option>
                <option value="0.25">За 15 хв</option>
                <option value="0.5">За 30 хв</option>
                <option value="1">За 1 годину</option>
                <option value="2">За 2 години</option>
                <option value="4">За 4 години</option>
                <option value="24">За 1 день</option>
              </select>
            </div>
            <button
              disabled={!peEditTitle.trim() || !peEditDate || !peEditTime}
              onClick={savePersonalEventEdit}
              style={{
                width:"100%",padding:"12px",borderRadius:RAD.md,border:"none",cursor:"pointer",fontFamily:"inherit",
                background: peEditTitle.trim() && peEditDate && peEditTime ? "linear-gradient(145deg,#2dd4bf,#14b8a6)" : ink(0.07),
                color: peEditTitle.trim() && peEditDate && peEditTime ? "#fff" : FAINT,
                fontSize:14,fontWeight:800,
              }}
            >Зберегти</button>
          </div>
          <button onClick={deletePersonalEvent} style={{
            width:"100%",padding:"12px",border:"none",cursor:"pointer",
            borderTop:`1px solid ${BORDER}`,
            background:"none",color:"#f87171",fontSize:13,fontWeight:700,
          }}>Видалити подію</button>
        </div>
      </div>
    )}
    </>
  );
}
