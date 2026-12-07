import { GREEN } from "../theme.js";
import { fmtDur, fmtTime, getDayInfo } from "./admin-shared.js";

export default function BlockSlotModal(props) {
  const { BG_DEEP, STRIPE_A, STRIPE_B, blockModal, blockModalClosing, glow, ink, setBlockModal, setBlockModalClosing, setBookings, shade } = props;
  return (
    <>
    {/* ── Модалка блокування ── */}
    {(blockModal || blockModalClosing) && (() => {
      const _closeBlock = () => setBlockModalClosing(true);
      return (
        <>
          <style>{`
            @keyframes _bl-up{from{transform:translateY(100%)}to{transform:translateY(0)}}
            @keyframes _bl-down{from{transform:translateY(0);opacity:1}to{transform:translateY(100%);opacity:0}}
            @keyframes _bl-bg-in{from{opacity:0}to{opacity:1}}
            @keyframes _bl-bg-out{from{opacity:1}to{opacity:0}}
          `}</style>
          <div onClick={blockModalClosing ? undefined : _closeBlock} style={{
            position:"fixed",inset:0,zIndex:200,background:shade(0.55),
            display:"flex",alignItems:"flex-end",justifyContent:"center",
            backdropFilter:"blur(8px)",
            animation: blockModalClosing ? `_bl-bg-out 0.26s ease-in forwards` : `_bl-bg-in 0.2s ease-out`,
          }}>
            <div onClick={e=>e.stopPropagation()}
              onAnimationEnd={blockModalClosing ? ()=>{ setBlockModalClosing(false); setBlockModal(null); } : undefined}
              style={{
                width:"100%",maxWidth:480,background:BG_DEEP,
                borderRadius:"24px 24px 0 0",
                position:"relative",
                boxShadow:`0 -2px 0 ${glow(0.08)}, 0 -16px 60px ${shade(0.6)}`,
                display:"flex",flexDirection:"column",overflow:"hidden",
                pointerEvents: blockModalClosing ? "none" : undefined,
                animation: blockModalClosing ? `_bl-down 0.26s ease-in forwards` : `_bl-up 0.38s cubic-bezier(0.34,1.56,0.64,1)`, paddingBottom:"calc(0px + env(safe-area-inset-bottom, 0px))" }}>
              <button aria-label="Закрити" onClick={_closeBlock} style={{
                position:"absolute",top:10,right:12,zIndex:5,
                width:26,height:26,borderRadius:8,border:"none",cursor:"pointer",
                background:"rgba(239,68,68,0.18)",color:"#ef4444",
                display:"flex",alignItems:"center",justifyContent:"center",
                fontSize:13,fontWeight:800,lineHeight:1,
              }}>✕</button>
              {/* Hero */}
              <div style={{
                padding:"14px 16px 18px",
                background:`repeating-linear-gradient(45deg,${STRIPE_A},${STRIPE_A} 8px,${STRIPE_B} 8px,${STRIPE_B} 16px)`,
                position:"relative",
              }}>
                <div style={{width:38,height:4,borderRadius:2,background:ink(0.18),margin:"0 auto 14px"}}/>
                <div style={{display:"flex",alignItems:"center",gap:14}}>
                  <div style={{
                    width:50,height:50,borderRadius:25,flexShrink:0,
                    background:ink(0.06),border:`1.5px solid ${ink(0.12)}`,
                    display:"flex",alignItems:"center",justifyContent:"center",
                  }}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={ink(0.4)} strokeWidth="2" strokeLinecap="round">
                      <rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                    </svg>
                  </div>
                  <div>
                    <div style={{fontSize:18,fontWeight:900,color:ink(0.55),letterSpacing:-0.4}}>Заблоковано</div>
                    <div style={{fontSize:12,color:ink(0.35),marginTop:3}}>
                      {getDayInfo(blockModal.day).fullLabel} · {fmtTime(blockModal.startMin)} · {fmtDur(blockModal.durMin)}
                    </div>
                  </div>
                </div>
              </div>
              {/* Buttons */}
              <div style={{padding:"14px 16px 28px",display:"flex",flexDirection:"column",gap:10}}>
                <button onClick={()=>{
                  setBookings(bs=>bs.filter(x=>x.id!==blockModal.id));
                  _closeBlock();
                }} style={{
                  width:"100%",padding:"14px",borderRadius:18,border:"none",cursor:"pointer",
                  background:`linear-gradient(160deg,${GREEN},#4ade80)`,
                  color:"#fff",fontSize:14,fontWeight:800,
                  boxShadow:`0 6px 20px ${GREEN}55`,
                }}>
                  🔓 Розблокувати
                </button>
                <button onClick={_closeBlock} style={{
                  width:"100%",padding:"13px",borderRadius:18,border:"none",cursor:"pointer",
                  background:"linear-gradient(145deg,#f87171,#b91c1c)",
                  color:"#fff",fontSize:13,fontWeight:700,
                  boxShadow:"0 4px 14px #b91c1c66",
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
