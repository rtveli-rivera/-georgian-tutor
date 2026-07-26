// native.js — Native (Capacitor/Android) local notification scheduling for the
// daily "do your Georgian" reminder.
//
// Why this exists: on the web the app can only nudge when it's opened/focused
// (or via Chrome's best-effort periodic background sync on installed PWAs).
// Inside the packaged Android app we do better: we hand the OS a list of dated
// notifications so a reminder fires at ~18:00 every day even when the app is
// fully closed — no server, no push, no FCM. Android's alarm clock delivers them
// and re-registers them after a reboot.
//
// The whole module is a no-op on the web (isNative === false), so reminders.js
// can call into it and the PWA path is untouched.

import { getState } from './db.js';
import { dayKey } from './lesson.js';

const Cap = typeof window !== 'undefined' ? window.Capacitor : undefined;

// True only inside the packaged native app. On the web this is false and every
// exported function below returns harmlessly.
export const isNative = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());

// Plugins are reached through Capacitor's bridge (no bundler needed): the native
// layer registers them under window.Capacitor.Plugins.*
function LN() { return Cap && Cap.Plugins ? Cap.Plugins.LocalNotifications : null; }
function AppPlugin() { return Cap && Cap.Plugins ? Cap.Plugins.App : null; }

// Reminders fire at 18:00 (6pm) local time. We schedule one per day across this
// horizon and re-arm on every app open/resume so the schedule stays fresh —
// today's reminder is dropped once the lesson is marked done.
const REMIND_HOUR = 18;
const HORIZON_DAYS = 30;
const CHANNEL_ID = 'georgian-daily';
// A fixed id block so re-arming can reliably cancel the previous batch.
const ID_BASE = 3000;

// Ask for (or confirm) the OS notification permission. Android 13+ requires a
// runtime grant; older versions auto-grant. Returns true if we may post.
export async function requestNativePermission() {
  const ln = LN();
  if (!ln) return false;
  try {
    let status = await ln.checkPermissions();
    if (status.display !== 'granted') status = await ln.requestPermissions();
    return status.display === 'granted';
  } catch {
    return false;
  }
}

// Reports whether native reminders can fire, for the Settings status line.
export async function nativeNotificationStatus() {
  const ln = LN();
  if (!ln) return { code: 'unsupported' };
  try {
    const status = await ln.checkPermissions();
    if (status.display === 'granted') return { code: 'active' };
    if (status.display === 'denied') return { code: 'blocked' };
    return { code: 'inactive' };
  } catch {
    return { code: 'unsupported' };
  }
}

async function ensureChannel(ln) {
  if (!ln.createChannel) return;
  try {
    await ln.createChannel({
      id: CHANNEL_ID,
      name: 'Georgian lesson reminders',
      description: 'A daily nudge to do your Georgian lesson',
      importance: 4, // high — shows a heads-up banner
      visibility: 1,
    });
  } catch { /* channels are Android-only; ignore elsewhere */ }
}

// The nudge copy. Streak-aware for today (we know the current streak); a plain,
// encouraging line for future days (whose streak we can't know in advance).
function reminderCopy(streak, isToday) {
  if (isToday && streak && streak.count >= 2) {
    return {
      title: '🇬🇪 დროა ქართულის! — Time for Georgian',
      body: `Keep your 🔥 ${streak.count}-day streak alive — today's 25-minute lesson is waiting.`,
    };
  }
  return {
    title: '🇬🇪 დროა ქართულის! — Time for Georgian',
    body: "Today's Georgian lesson is waiting — warm-up, reviews, and your speaker mission. 25 minutes.",
  };
}

// Build one reminder per day over the horizon at 18:00 local. Skips today if the
// lesson is already done (or if 6pm has passed) — the next re-arm rebuilds the
// batch, so completing the lesson mid-day clears tonight's nudge.
async function buildDailyReminders(now) {
  const out = [];
  const streak = await getState('streak', { count: 0, lastDay: null });
  const log = await getState('lessonLog', {});
  const todayDone = !!(log[dayKey(now)] && log[dayKey(now)].completed);
  for (let i = 0; i < HORIZON_DAYS; i++) {
    const at = new Date(now);
    at.setDate(at.getDate() + i);
    at.setHours(REMIND_HOUR, 0, 0, 0);
    if (at.getTime() <= now.getTime()) continue; // 6pm already passed today
    if (i === 0 && todayDone) continue;           // already did today's lesson
    const copy = reminderCopy(streak, i === 0);
    out.push({ id: ID_BASE + i, at, title: copy.title, body: copy.body });
  }
  return out;
}

async function cancelOurs(ln) {
  try {
    const pending = await ln.getPending();
    const ours = (pending.notifications || [])
      .filter((n) => n.id >= ID_BASE && n.id < ID_BASE + HORIZON_DAYS)
      .map((n) => ({ id: n.id }));
    if (ours.length) await ln.cancel({ notifications: ours });
  } catch { /* nothing pending / not supported */ }
}

// Cancel the old batch and schedule a fresh one. Call on app open, on resume,
// and hourly while open. `enabled` mirrors the app's reminder preference.
export async function rearmReminders({ enabled, now = new Date() } = {}) {
  const ln = LN();
  if (!ln) return { scheduled: 0 };

  // Reminders off, or permission not granted → make sure nothing lingers.
  if (!enabled) { await cancelOurs(ln); return { scheduled: 0 }; }
  const granted = await requestNativePermission();
  if (!granted) { await cancelOurs(ln); return { scheduled: 0, denied: true }; }

  await ensureChannel(ln);
  await cancelOurs(ln);

  const items = await buildDailyReminders(now);
  if (!items.length) return { scheduled: 0 };

  const notifications = items.map((d) => ({
    id: d.id,
    title: d.title,
    body: d.body,
    schedule: { at: d.at.toISOString(), allowWhileIdle: true },
    channelId: CHANNEL_ID,
    smallIcon: 'ic_stat_kartuli',
    autoCancel: true,
  }));
  try {
    await ln.schedule({ notifications });
    return { scheduled: notifications.length, first: items[0].at };
  } catch {
    return { scheduled: 0, error: true };
  }
}

// Fire a one-off notification a few seconds out to prove the on-device path
// works end to end (permission → channel → OS delivery). Returns true if scheduled.
export async function sendTestNotification() {
  const ln = LN();
  if (!ln) return false;
  const granted = await requestNativePermission();
  if (!granted) return false;
  await ensureChannel(ln);
  const at = new Date(Date.now() + 3000);
  try {
    await ln.schedule({
      notifications: [{
        id: ID_BASE - 1, // outside the daily-reminder id block
        title: '🇬🇪 Test — Kartuli Coach',
        body: 'Notifications work! ეს ტესტია. Your daily reminder will look like this.',
        schedule: { at: at.toISOString(), allowWhileIdle: true },
        channelId: CHANNEL_ID,
        smallIcon: 'ic_stat_kartuli',
        autoCancel: true,
      }],
    });
    return true;
  } catch {
    return false;
  }
}

// Wire up resume handling once, at boot, so reminders.js can re-arm when the user
// returns to the app.
export async function initNative({ onResume } = {}) {
  const app = AppPlugin();
  if (app && onResume) {
    try {
      app.addListener('resume', () => { onResume(); });
      app.addListener('appStateChange', (state) => { if (state && state.isActive) onResume(); });
    } catch { /* ignore */ }
  }
}
