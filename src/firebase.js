import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getDatabase, ref, set } from "firebase/database";
import { getMessaging, getToken, onMessage } from "firebase/messaging";
import { initializeAppCheck, ReCaptchaV3Provider } from "firebase/app-check";

// VITE_FIREBASE_* перевизначають конфіг лише для e2e-збірки (емулятор БД); у проді змінні не задані.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyCkkR95_vT4sYJBxwPeDT4bfkO-E7PVXe0",
  authDomain: "olhadrive-booking.firebaseapp.com",
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL || "https://olhadrive-booking-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "olhadrive-booking",
  storageBucket: "olhadrive-booking.firebasestorage.app",
  messagingSenderId: "956727837484",
  appId: "1:956727837484:web:3ca5f08dbeaa6368b02289"
};

const VAPID_KEY = "BJzB84MYVCjYxFGRJa1t2hTyMjlyYhCfDBz_wgD8VCX84rUA1ircVYMkCEe8gYrKkceaM6Mweup8AW9DoFUyncY";

const app = initializeApp(firebaseConfig);

// ─── APP CHECK (захист від ботів / SMS-накрутки) ──────────────────
// Ключ reCAPTCHA v3 (публічний site key) — з консолі Firebase → App Check.
// Порожній ключ = App Check вимкнено (нічого не ламає). Увімкнення enforcement у консолі —
// лише ПІСЛЯ того, як усі клієнти оновились і метрики App Check показують ~100% перевірених запитів.
const APPCHECK_SITE_KEY = import.meta.env.VITE_APPCHECK_SITE_KEY || ""
if (APPCHECK_SITE_KEY) {
  try {
    if (import.meta.env.DEV) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true
    initializeAppCheck(app, { provider: new ReCaptchaV3Provider(APPCHECK_SITE_KEY), isTokenAutoRefreshEnabled: true })
  } catch (e) { console.warn("AppCheck init:", e?.message) }
}
export const auth = getAuth(app);
export const db = getDatabase(app);

// Стабільний id цього браузера/пристрою — щоб токени з різних пристроїв
// (ПК і телефон адміна) не перезаписували один одного в БД.
function getDeviceId() {
  const KEY = "id4_admin_device_id";
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
}

let loggingOut = false; // поки триває вихід, токен не реєструємо знову
export async function registerAdminFCM() {
  if (loggingOut) return;
  if (!("Notification" in window)) { console.warn("FCM: Notification API not supported"); return; }
  try {
    const permission = await Notification.requestPermission();
    console.log("FCM permission:", permission);
    if (permission !== "granted") return;

    let swReg
    try {
      // Firebase push SW must live on its OWN scope so it never replaces the
      // PWA app SW at "/" (that conflict broke the "update available" flow).
      // "/firebase-cloud-messaging-push-scope" is FCM's default scope.
      const FCM_SCOPE = '/firebase-cloud-messaging-push-scope'
      const regs = await navigator.serviceWorker.getRegistrations()
      const isFbSw = r => (r.active?.scriptURL || r.installing?.scriptURL || r.waiting?.scriptURL || '').includes('firebase-messaging-sw')
      // Migration: remove any legacy firebase SW registered at the root scope.
      for (const r of regs) {
        if (isFbSw(r) && new URL(r.scope).pathname === '/') {
          await r.unregister().catch(() => {})
        }
      }
      const fresh = await navigator.serviceWorker.getRegistrations()
      swReg = fresh.find(isFbSw)
        || await navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: FCM_SCOPE })
      // Wait for the SW to become active before FCM tries to subscribe
      if (swReg && !swReg.active) {
        await new Promise(resolve => {
          const sw = swReg.installing || swReg.waiting
          if (!sw) { resolve(); return; }
          sw.addEventListener('statechange', function handler() {
            if (this.state === 'activated') { sw.removeEventListener('statechange', handler); resolve(); }
          })
        })
      }
    } catch {
      swReg = undefined
    }
    console.log("FCM SW scope:", swReg?.scope);

    const messaging = getMessaging(app);
    const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: swReg });
    console.log("FCM token obtained:", !!token, token?.slice(0, 20));

    if (token && !loggingOut) {
      const deviceId = getDeviceId();
      await set(ref(db, `admin/fcmTokens/${deviceId}`), token);
      console.log("FCM token saved to admin/fcmTokens/" + deviceId);
    } else {
      console.warn("FCM: empty token returned");
    }
  } catch (e) {
    console.error("Admin FCM error:", e.code, e.message);
  }
}

// Вихід: цей пристрій більше не отримує пушів. Кидає помилку, якщо база не підтвердила за 8 с
export async function unregisterAdminFCM() {
  loggingOut = true;
  try {
    await Promise.race([
      set(ref(db, `admin/fcmTokens/${getDeviceId()}`), null),
      new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 8000)),
    ]);
  } catch (e) { loggingOut = false; throw e; }
  // Показані сповіщення містять імена учнів — прибираємо
  try {
    for (const reg of await navigator.serviceWorker.getRegistrations()) (await reg.getNotifications()).forEach(n => n.close());
  } catch { /* браузер без сповіщень */ }
}

// Реєстрація воркера пушів (firebase-messaging-sw.js); якщо її ще нема — основний воркер
export async function getPushSwReg() {
  const regs = await navigator.serviceWorker.getRegistrations();
  return regs.find(r => (r.active?.scriptURL || "").includes("firebase-messaging-sw")) || navigator.serviceWorker.ready;
}

export function onAdminForegroundMessage(callback) {
  try {
    const messaging = getMessaging(app);
    return onMessage(messaging, callback);
  } catch {
    return () => {};
  }
}
