// Робота адмінки без інтернету.
// Firebase у браузері тримає дані лише в пам'яті: після перезапуску без мережі розклад був би порожнім.
// Тут — збережена на телефоні копія останніх даних (IndexedDB) і стан з'єднання.
// Записи, зроблені без мережі, Firebase сам ставить у чергу й відправляє, щойно з'єднання повернеться
// (поки застосунок відкритий).
import { useEffect, useState, useSyncExternalStore } from "react";
import { ref, onValue } from "firebase/database";
import { db } from "./firebase";

const DB_NAME = "offline-cache";
const STORE = "kv";
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("no indexedDB")); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function cacheGet(key) {
  try {
    const d = await openDb();
    return await new Promise((resolve) => {
      const tx = d.transaction(STORE, "readonly");
      const r = tx.objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => resolve(null);
    });
  } catch { return null; }
}

const pending = {};
let cleared = false;
// Запис із затримкою: великі вузли (bookings) оновлюються часто — не пишемо на кожну зміну
export function cacheSet(key, value) {
  clearTimeout(pending[key]);
  if (cleared) return;
  pending[key] = setTimeout(async () => {
    try {
      const d = await openDb();
      const tx = d.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value ?? null, key);
    } catch { /* немає місця або приватний режим — просто без копії */ }
  }, 1500);
}

// Вихід з акаунта: стираємо копію й більше нічого не зберігаємо до перезавантаження
export async function cacheClear() {
  cleared = true;
  Object.values(pending).forEach(clearTimeout);
  try {
    const d = await openDb();
    await new Promise((resolve) => {
      const tx = d.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = tx.onerror = tx.onabort = resolve;
    });
  } catch { /* копії немає */ }
}

// Знімок, схожий на DataSnapshot (для існуючих обробників, що читають лише .val()/.exists())
export function cachedSnap(value) {
  return { val: () => value, exists: () => value != null, fromCache: true };
}

// ── Стан з'єднання (один слухач .info/connected на весь застосунок) ──
const conn = { connected: false, everConnected: false };
const connSubs = new Set();
let connStarted = false;
let clearPendingTimer = null;
function startConn() {
  if (connStarted) return;
  connStarted = true;
  onValue(ref(db, ".info/connected"), snap => {
    conn.connected = snap.val() === true;
    if (conn.connected) {
      conn.everConnected = true;
      // Firebase відправляє відкладені записи одразу після з'єднання — даємо кілька секунд і знімаємо позначки
      clearTimeout(clearPendingTimer);
      clearPendingTimer = setTimeout(() => { if (conn.connected) clearPending(); }, 4000);
    } else {
      clearTimeout(clearPendingTimer);
    }
    connSubs.forEach(f => f());
  });
}
export function isDbConnected() { startConn(); return conn.connected; }
export function wasDbEverConnected() { return conn.everConnected; }
// Виклик cb, щойно з'єднання з базою (знову) встановлено
export function onDbConnected(cb) {
  startConn();
  const f = () => { if (conn.connected) cb(); };
  connSubs.add(f);
  return () => connSubs.delete(f);
}

// true — онлайн, false — немає зв'язку (із затримкою 4 с, щоб не блимати при запуску)
export function useDbOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    startConn();
    let t = null;
    const check = () => {
      clearTimeout(t);
      if (conn.connected) setOnline(true);
      else t = setTimeout(() => setOnline(false), 4000);
    };
    connSubs.add(check);
    check();
    return () => { clearTimeout(t); connSubs.delete(check); };
  }, []);
  return online;
}

// ── Зміни, зроблені без мережі й ще не відправлені ──
// Ключ запису: "uid/key" (як у вузлі bookings/{uid}/{key})
let pendingSet = new Set();
const pendSubs = new Set();
function emitPending() { pendSubs.forEach(f => f()); }
function clearPending() { if (pendingSet.size) { pendingSet = new Set(); emitPending(); } }
function subscribePending(f) { pendSubs.add(f); return () => pendSubs.delete(f); }
export function usePendingSync() {
  return useSyncExternalStore(subscribePending, () => pendingSet, () => pendingSet);
}

// Без мережі всі зміни у вузлі bookings — наші власні (сервер нічого не надсилає),
// тож різниця між попереднім і новим знімком = записи, що чекають відправки.
export function markOfflineBookingChanges(prev, next) {
  if (conn.connected) return;
  const a = prev || {}, b = next || {};
  const changed = [];
  new Set([...Object.keys(a), ...Object.keys(b)]).forEach(uid => {
    const pa = a[uid] || {}, pb = b[uid] || {};
    new Set([...Object.keys(pa), ...Object.keys(pb)]).forEach(k => {
      if (JSON.stringify(pa[k] ?? null) !== JSON.stringify(pb[k] ?? null)) changed.push(`${uid}/${k}`);
    });
  });
  if (!changed.length) return;
  pendingSet = new Set([...pendingSet, ...changed]);
  emitPending();
}

// Запуск без мережі: Firebase може віддати лише відомі йому (щойно змінені) записи —
// накладаємо їх на збережену копію, щоб розклад не «зник».
export function mergeOverCache(base, partial) {
  if (!base) return partial;
  if (!partial) return base;
  const out = { ...base };
  Object.entries(partial).forEach(([uid, v]) => {
    out[uid] = (v && typeof v === "object" && base[uid] && typeof base[uid] === "object") ? { ...base[uid], ...v } : v;
  });
  return out;
}

export function isPendingBooking(set, b) {
  return !!b && set.size > 0 && set.has(`${b.userId}/${b._fbKey || b.id}`);
}
