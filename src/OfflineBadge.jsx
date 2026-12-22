// Бейдж «Офлайн» під шапкою адмінки
import { useState } from "react";
import { useDbOnline, usePendingSync } from "./offline";
import { RAD } from "./radius";

function plural(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "зміна";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "зміни";
  return "змін";
}

// Бейдж «Офлайн» під шапкою: видно одразу, що зв'язку немає і скільки змін чекає
export function OfflineBadge() {
  const online = useDbOnline();
  const pend = usePendingSync();
  const [open, setOpen] = useState(false);
  const n = pend.size;
  if (online && n === 0) return null;
  const off = !online;
  return (
    <div data-testid="offline-badge" role="status" onClick={() => setOpen(o => !o)} style={{
      margin: "6px 10px 0", padding: "8px 12px", borderRadius: RAD.md, cursor: "pointer",
      background: off ? "rgba(245,158,11,0.16)" : "rgba(59,130,246,0.14)",
      border: `1px solid ${off ? "rgba(245,158,11,0.5)" : "rgba(59,130,246,0.45)"}`,
      color: "inherit", fontSize: 12, lineHeight: 1.4, boxSizing: "border-box",
      backdropFilter: "blur(20px)",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
        <span style={{
          width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
          background: off ? "#f59e0b" : "#3b82f6",
        }}/>
        <span style={{ flex: 1 }}>
          {off ? "Офлайн" : "Відправляю зміни…"}
          {n > 0 && <span style={{ fontWeight: 600, opacity: 0.85 }}> · {n} {plural(n)} не відправлено</span>}
        </span>
        <span style={{ opacity: 0.6, fontSize: 11 }}>{open ? "▲" : "▼"}</span>
      </div>
      {open && (
        <div style={{ marginTop: 6, fontWeight: 400, opacity: 0.9 }}>
          {off
            ? "Немає інтернету. Показую збережений розклад. Записи з пунктирною рамкою ще не відправлені: вони підуть самі, коли з'явиться мережа. Не закривайте застосунок до того."
            : "Мережа є, зміни відправляються."}
        </div>
      )}
    </div>
  );
}
