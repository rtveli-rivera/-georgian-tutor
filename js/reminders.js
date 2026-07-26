// reminders.js — service-worker registration, update banner, and the
// no-server daily lesson reminder.
//
// How reminders work (same approach as Plant Tracker):
// - In-app: whenever the app is opened/focused (and hourly while open), if
//   reminders are on and today's lesson isn't done, show one notification.
// - Background (installed Android/Chromium PWA only): Periodic Background
//   Sync wakes sw.js ~daily and runs the same check even when the app is
//   closed. iPhone/Safari can't do background reminders without a push
//   server, so there it's open/reopen only.
// - Both paths share the 'notifyLog' day-stamp in IndexedDB, so you never
//   get more than one nudge per calendar day.
// Keep the day-key + copy logic in sync with sw.js.

import { getState, setState } from './db.js';
import { dayKey } from './lesson.js';
import * as native from './native.js';

let _reg = null;

export async function initServiceWorker(onUpdateReady) {
  if (!('serviceWorker' in navigator)) return null;
  try {
    _reg = await navigator.serviceWorker.register('./sw.js');
  } catch (e) {
    console.warn('SW registration failed (normal on plain http):', e.message);
    return null;
  }

  // Update flow: a new waiting worker → tell the app to show the banner (once).
  let bannerShown = false;
  const notifyIfWaiting = () => {
    if (_reg.waiting && onUpdateReady && !bannerShown) {
      bannerShown = true;
      onUpdateReady(applyUpdate);
    }
  };
  notifyIfWaiting();
  _reg.addEventListener('updatefound', () => {
    const nw = _reg.installing;
    if (!nw) return;
    nw.addEventListener('statechange', () => {
      if (nw.state === 'installed' && navigator.serviceWorker.controller) notifyIfWaiting();
    });
  });
  let refreshed = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshed) return;
    refreshed = true;
    location.reload();
  });

  // Check for a new version whenever the app comes to the foreground and hourly.
  // visibilitychange matters on mobile: an installed Android app usually
  // RESUMES (no reload, no focus event), so it's the only signal that fires.
  const check = () => _reg.update().catch(() => {});
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
  setInterval(check, 60 * 60 * 1000);
  return _reg;
}

function applyUpdate() {
  if (_reg && _reg.waiting) _reg.waiting.postMessage({ type: 'SKIP_WAITING' });
}

// Manual check from Settings. Returns 'update-ready' | 'latest' | 'no-sw'.
export async function checkForUpdate() {
  if (!_reg) return 'no-sw';
  try { await _reg.update(); } catch { /* offline etc. */ }
  // Give a found update a moment to reach the waiting state.
  for (let i = 0; i < 20; i++) {
    if (_reg.waiting) return 'update-ready';
    if (!_reg.installing) break;
    await new Promise(r => setTimeout(r, 250));
  }
  return _reg.waiting ? 'update-ready' : 'latest';
}

// ---- reminder preference -------------------------------------------------

export async function remindersEnabled() {
  return !!(await getState('remindersEnabled'));
}

// Returns 'on' | 'denied' | 'unsupported' | 'off'
export async function setRemindersEnabled(on) {
  if (!on) {
    await setState('remindersEnabled', false);
    if (native.isNative) await native.rearmReminders({ enabled: false }); // cancel pending
    return 'off';
  }
  // Native app: use the OS notification permission and pre-schedule the batch.
  if (native.isNative) {
    const ok = await native.requestNativePermission();
    if (!ok) return 'denied';
    await setState('remindersEnabled', true);
    await native.rearmReminders({ enabled: true, now: new Date() });
    return 'on';
  }
  if (!('Notification' in window)) return 'unsupported';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return 'denied';
  await setState('remindersEnabled', true);
  await registerPeriodicSync();
  await inAppDailyCheck(); // fire today's nudge immediately if due
  return 'on';
}

// Background wake-ups on installed Android/Chromium PWAs. Harmless no-op elsewhere.
// Called on EVERY app start (not just at toggle time): Chrome only grants the
// periodic-background-sync permission once the app is installed and used, so
// a toggle flipped too early would otherwise never get its registration.
export async function registerPeriodicSync() {
  try {
    if (!_reg || !('periodicSync' in _reg)) return false;
    const status = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (status.state !== 'granted') return false;
    await _reg.periodicSync.register('kartuli-daily-check', { minInterval: 12 * 60 * 60 * 1000 });
    return true;
  } catch { return false; }
}

// ---- in-app daily check (mirrors sw.js runDailyLessonCheck) ---------------

export async function inAppDailyCheck() {
  if (!(await remindersEnabled())) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const today = dayKey();
  const log = await getState('lessonLog', {});
  if (log[today] && log[today].completed) return;

  const notifyLog = await getState('notifyLog', {});
  if (notifyLog.lesson === today) return;

  const streak = await getState('streak', { count: 0, lastDay: null });
  const y = new Date(); y.setDate(y.getDate() - 1);
  const missedYesterday = streak.lastDay !== dayKey(y) && streak.lastDay !== today;

  let title, body;
  if (streak.count >= 2 && missedYesterday) {
    title = '🔥 Your Georgian streak is at risk!';
    body = "You missed yesterday — do today's 25 minutes and start rebuilding. შენ შეგიძლია!";
  } else if (streak.count >= 2) {
    title = '🇬🇪 დღევანდელი გაკვეთილი გელოდება!';
    body = `Today's lesson is waiting. Keep your 🔥 ${streak.count}-day streak alive — it's 25 minutes.`;
  } else {
    title = '🇬🇪 დღევანდელი გაკვეთილი გელოდება!';
    body = "Today's Georgian lesson is waiting — warm-up, reviews, and your speaker mission. 25 minutes.";
  }

  try {
    if (_reg) await _reg.showNotification(title, { body, tag: 'kartuli-daily', icon: './icons/icon-192.png', badge: './icons/icon-192.png' });
    else new Notification(title, { body });
    // Stamp the once-per-day log only AFTER the notification actually showed,
    // so a failed attempt doesn't burn the whole day.
    notifyLog.lesson = today;
    await setState('notifyLog', notifyLog);
  } catch { /* notification blocked mid-flight; we'll retry on next check */ }
}

async function rearmNative() {
  return native.rearmReminders({ enabled: await remindersEnabled(), now: new Date() });
}

export async function startReminderLoop() {
  // Native app: the OS delivers pre-scheduled reminders even when the app is
  // closed, so we (re-)arm the daily 6pm batch on open, on resume, and hourly
  // instead of running the in-app web notifier (which would double-fire).
  if (native.isNative) {
    await native.initNative({ onResume: rearmNative });
    rearmNative();
    setInterval(rearmNative, 60 * 60 * 1000);
    window.addEventListener('focus', rearmNative);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') rearmNative();
    });
    return;
  }
  if (await remindersEnabled()) registerPeriodicSync(); // re-attempt every boot
  inAppDailyCheck();
  window.addEventListener('focus', inAppDailyCheck);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') inAppDailyCheck();
  });
  setInterval(inAppDailyCheck, 60 * 60 * 1000);
}

// --- Settings diagnostics ---------------------------------------------------

export async function reminderDiagnostics() {
  // Native app: report the OS notification permission and that delivery is
  // OS-scheduled (no service-worker periodic sync involved).
  if (native.isNative) {
    const st = await native.nativeNotificationStatus();
    return {
      native: true,
      enabled: await remindersEnabled(),
      permission: st.code === 'active' ? 'granted' : st.code === 'blocked' ? 'denied' : 'default',
      swActive: true,
      periodicSync: st.code === 'active' ? 'active (OS-scheduled 6pm)' : 'inactive',
      lastNotified: (await getState('notifyLog', {})).lesson || 'OS-scheduled',
    };
  }
  const d = {
    native: false,
    enabled: await remindersEnabled(),
    permission: ('Notification' in window) ? Notification.permission : 'unsupported',
    swActive: !!(_reg && _reg.active),
    periodicSync: 'unsupported',
    lastNotified: (await getState('notifyLog', {})).lesson || 'never',
  };
  try {
    if (_reg && 'periodicSync' in _reg) {
      const tags = await _reg.periodicSync.getTags();
      d.periodicSync = tags.includes('kartuli-daily-check') ? 'registered' : 'not registered';
    }
  } catch { d.periodicSync = 'unavailable'; }
  return d;
}

export async function sendTestNotification() {
  if (native.isNative) {
    const ok = await native.sendTestNotification();
    return ok ? 'sent' : 'denied';
  }
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission !== 'granted') {
    const p = await Notification.requestPermission();
    if (p !== 'granted') return 'denied';
  }
  try {
    if (_reg) await _reg.showNotification('🇬🇪 Test — kartuli coach', { body: 'Notifications work! ეს ტესტია.', tag: 'kartuli-test', icon: './icons/icon-192.png' });
    else new Notification('🇬🇪 Test — kartuli coach', { body: 'Notifications work! ეს ტესტია.' });
    return 'sent';
  } catch (e) {
    return 'failed: ' + e.message;
  }
}
