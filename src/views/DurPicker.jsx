import { RAD } from "../radius.js";
import { useContext } from "react";
import { BLUE, GREEN, ThemeContext } from "../theme.js";

// Вибір тривалості: пігулки + «−/+» (крок 15 хв) для довільного значення
export default function DurPicker({ value, onChange, dark, min = 15, max = 480 }) {
  const { SURF_LO, DIM, SO } = useContext(ThemeContext);
  const PRESETS = [30, 45, 60, 90, 120];
  const set = (v) => onChange(Math.min(max, Math.max(min, v)));
  const pill = (active) => ({
    flex:"1 1 auto", minWidth:44, padding:"9px 6px", borderRadius:RAD.sm, border:"none", cursor:"pointer", fontFamily:"inherit",
    textAlign:"center", fontSize:13, fontWeight:active?800:500, transition:"all .12s",
    background: active ? (dark ? GREEN : "linear-gradient(165deg,#2f6fe0,#1d4ed8)") : (dark ? "rgba(0,0,0,0.22)" : SURF_LO),
    color: active ? (dark ? "#0a0d0a" : "#fff") : (dark ? "rgba(255,255,255,.75)" : DIM),
    boxShadow: active ? (dark ? "none" : `0 4px 12px ${BLUE}55`) : (dark ? "none" : SO),
  });
  return (
    <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
      <button aria-label="Зменшити" type="button" onClick={()=>set(value - 15)} style={{...pill(false),flex:"0 0 auto",minWidth:40,fontSize:16,fontWeight:800}}>−</button>
      {PRESETS.map(m => (
        <button type="button" key={m} onClick={()=>set(m)} style={pill(value === m)}>{m}</button>
      ))}
      <button aria-label="Збільшити" type="button" onClick={()=>set(value + 15)} style={{...pill(false),flex:"0 0 auto",minWidth:40,fontSize:16,fontWeight:800}}>+</button>
      {!PRESETS.includes(value) && (
        <div style={{...pill(true),flex:"0 0 auto",cursor:"default"}}>{value} {"хв"}</div>
      )}
    </div>
  );
}
