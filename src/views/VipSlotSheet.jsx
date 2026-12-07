import { GREEN, PURPLE } from "../theme.js";
import { SHADOW_OUT, SURFACE_HI, TEXT_DIM, TEXT_FAINT, fmtDur, fmtTime, getDayInfo } from "./admin-shared.js";
import { db } from "../firebase";
import { dbFail } from "../errorReporter.js";
import { ref, update } from "firebase/database";

export default function VipSlotSheet(props) {
  const { BG_DEEP, SURFACE, absDayToDateStr, ink, setVipSlotModal, setVipSlotModalClosing, shade, vipSlotModal, vipSlotModalClosing } = props;
  return (
    <>
    {(vipSlotModal || vipSlotModalClosing) && (() => {
      const _closeVip = () => setVipSlotModalClosing(true);
      return (
        <>
          <style>{`
            @keyframes _vip-up{from{transform:translateY(100%)}to{transform:translateY(0)}}
            @keyframes _vip-down{from{transform:translateY(0);opacity:1}to{transform:translateY(100%);opacity:0}}
            @keyframes _vip-bg-in{from{opacity:0}to{opacity:1}}
            @keyframes _vip-bg-out{from{opacity:1}to{opacity:0}}
          `}</style>
          <div onClick={vipSlotModalClosing ? undefined : _closeVip} style={{
            position:"fixed",inset:0,zIndex:200,background:shade(0.55),
            display:"flex",alignItems:"flex-end",justifyContent:"center",
            backdropFilter:"blur(8px)",
            animation: vipSlotModalClosing ? `_vip-bg-out 0.26s ease-in forwards` : `_vip-bg-in 0.2s ease-out`,
          }}>
            <div onClick={e=>e.stopPropagation()}
              onAnimationEnd={vipSlotModalClosing ? ()=>{ setVipSlotModalClosing(false); setVipSlotModal(null); } : undefined}
              style={{
                position:"relative",
                width:"100%",maxWidth:480,background:BG_DEEP,
                borderRadius:"24px 24px 0 0",
                boxShadow:`0 -2px 0 rgba(168,85,247,0.4), 0 -16px 60px ${shade(0.6)}`,
                display:"flex",flexDirection:"column",overflow:"hidden",
                pointerEvents: vipSlotModalClosing ? "none" : undefined,
                animation: vipSlotModalClosing ? `_vip-down 0.26s ease-in forwards` : `_vip-up 0.38s cubic-bezier(0.34,1.56,0.64,1)`, paddingBottom:"calc(0px + env(safe-area-inset-bottom, 0px))" }}>
              <button aria-label="Закрити" onClick={_closeVip} style={{
                position:"absolute",top:10,right:12,zIndex:5,
                width:26,height:26,borderRadius:8,border:"none",cursor:"pointer",
                background:"rgba(239,68,68,0.18)",color:"#ef4444",
                display:"flex",alignItems:"center",justifyContent:"center",
                fontSize:13,fontWeight:800,lineHeight:1,
              }}>✕</button>
              <div style={{
                padding:"16px 16px 18px",
                background:"linear-gradient(145deg,rgba(168,85,247,0.18),rgba(124,58,237,0.08))",
                borderBottom:"1px solid rgba(168,85,247,0.2)",
              }}>
                <div style={{width:38,height:4,borderRadius:2,background:ink(0.18),margin:"0 auto 14px"}}/>
                <div style={{display:"flex",alignItems:"center",gap:14}}>
                  <div style={{
                    width:52,height:52,borderRadius:26,flexShrink:0,
                    background:"linear-gradient(145deg,#a855f7,#7c3aed)",
                    boxShadow:"0 0 0 3px rgba(168,85,247,0.3), 0 6px 20px rgba(168,85,247,0.4)",
                    display:"flex",alignItems:"center",justifyContent:"center",fontSize:24,
                  }}>👑</div>
                  <div>
                    <div style={{fontSize:18,fontWeight:900,color:PURPLE}}>VIP Слот</div>
                    <div style={{fontSize:12,color:TEXT_DIM,marginTop:3}}>
                      {getDayInfo(vipSlotModal.day).fullLabel} · {fmtTime(vipSlotModal.startMin)} · {fmtDur(vipSlotModal.durMin)}
                    </div>
                    <div style={{fontSize:11,color:TEXT_FAINT,marginTop:4}}>
                      Тільки для учнів категорії VIP
                    </div>
                  </div>
                </div>
              </div>
              <div style={{padding:"14px 16px 32px",display:"flex",flexDirection:"column",gap:10}}>
                <button onClick={()=>{
                  const v = vipSlotModal;
                  const dateStr = v._dateStr || absDayToDateStr(v.day);
                  const hh = String(Math.floor(v.startMin / 60)).padStart(2, "0");
                  const mm = String(v.startMin % 60).padStart(2, "0");
                  update(ref(db, `timeslots/${dateStr}/slot${hh}${mm}`), { vipOnly: false }).catch(dbFail("admin-v5:5214"));
                  _closeVip();
                }} style={{
                  width:"100%",padding:"14px",borderRadius:18,border:"none",cursor:"pointer",
                  background:`linear-gradient(160deg,${GREEN},#4ade80)`,
                  color:"#fff",fontSize:14,fontWeight:800,
                  boxShadow:`0 6px 20px ${GREEN}55`,
                }}>🗑 Видалити VIP слот</button>
                <button onClick={_closeVip} style={{
                  width:"100%",padding:"13px",borderRadius:18,border:"none",cursor:"pointer",
                  background:`linear-gradient(135deg,${SURFACE_HI},${SURFACE})`,
                  color:TEXT_DIM,fontSize:13,fontWeight:700,boxShadow:SHADOW_OUT,
                }}>Закрити</button>
              </div>
            </div>
          </div>
        </>
      );
    })()}
    </>
  );
}
