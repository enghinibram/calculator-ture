// =====================================================================
// CALCULATORTURE — Edge Function: send-shift-reminders
// Rulează orar (pg_cron + pg_net) și trimite o notificare push userilor
// Premium (is_premium=true, push_product_active=true și premium_expires
// nedepășit) a căror tură
// începe în următoarele 2-3 ore, conform pattern-ului lor din
// user_settings + ora de start setată manual (shift_start_time).
//
// Deploy: supabase functions deploy send-shift-reminders
// Secrete necesare (supabase secrets set ...):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (deja există, folosite și de
//   validate-compliance), VAPID_SUBJECT, VAPID_PUBLIC_KEY,
//   VAPID_PRIVATE_KEY, PUSH_REMINDER_CRON_SECRET (nou, doar pentru acest
//   job — vezi migrația 20260903015736_push_reminders.sql).
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const supabase = createClient(supabaseUrl, supabaseServiceKey);

// Config VAPID citită și validată la fiecare request (nu la încărcarea
// modulului): dacă lipsește un secret, funcția răspunde cu 500 generic
// în loc să crape workerul pentru orice request, inclusiv cele
// neautentificate. Motivul exact apare doar în logurile funcției.
function configureVapidOrThrow() {
  const subject = Deno.env.get("VAPID_SUBJECT");
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!subject || !publicKey || !privateKey) {
    throw new Error(
      "Lipsesc secrete VAPID (VAPID_SUBJECT / VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) — rulează `supabase secrets set`."
    );
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
}

const TIMEZONE = "Europe/Bucharest";
const REMINDER_WINDOW_MIN_HOURS = 2;
const REMINDER_WINDOW_MAX_HOURS = 3;

// -----------------------------------------------------------------
// Identic cu PATTERNS din app.js — orice modificare acolo (tipuri noi
// de tură) trebuie oglindită aici, altfel reminder-ele ies din sincron
// cu ce vede userul în calendar.
// -----------------------------------------------------------------
type ShiftDay = { type: "zi" | "noapte" | "liber"; label: string };
const PATTERNS: Record<string, { ore: number; zile: ShiftDay[] }> = {
  "12/24-12/48": {
    ore: 12,
    zile: [
      { type: "zi", label: "Z" },
      { type: "noapte", label: "N" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
  "12/24": {
    ore: 12,
    zile: [
      { type: "zi", label: "Z" },
      { type: "liber", label: "" },
      { type: "noapte", label: "N" },
      { type: "liber", label: "" },
    ],
  },
  "12/24-24/72": {
    ore: 12,
    zile: [
      { type: "zi", label: "Z" },
      { type: "noapte", label: "N" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
  "8/3-dimineata": {
    ore: 8,
    zile: [
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
  "8/3-dupaamiaza": {
    ore: 8,
    zile: [
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
  "8/3-noapte": {
    ore: 8,
    zile: [
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
  "8/3-rotativ": {
    ore: 8,
    zile: [
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "zi", label: "D" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "A" },
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "noapte", label: "N" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
  "24/48": {
    ore: 24,
    zile: [
      { type: "zi", label: "24" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
  "24/72": {
    ore: 24,
    zile: [
      { type: "zi", label: "24" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
      { type: "liber", label: "" },
    ],
  },
};

type YMD = { y: number; m: number; d: number };

function parseISODateParts(iso: string): YMD {
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m, d };
}

function dayDiffYMD(a: YMD, b: YMD): number {
  const ua = Date.UTC(a.y, a.m - 1, a.d);
  const ub = Date.UTC(b.y, b.m - 1, b.d);
  return Math.round((ub - ua) / 86400000);
}

function parseSet(raw: string | null): Set<string> | null {
  if (!raw) return null;
  try {
    return new Set(JSON.parse(raw));
  } catch {
    return null;
  }
}

// Zi de CO/CM (concediu) — nu e tură reală, chiar dacă pattern-ul ar
// indica altfel pentru acea dată. Oglindește logica din recalc() (app.js).
function isExemptDay(row: { co_days: string | null; cm_days: string | null }, todayKey: string): boolean {
  const co = parseSet(row.co_days);
  const cm = parseSet(row.cm_days);
  return !!(co && co.has(todayKey)) || !!(cm && cm.has(todayKey));
}

// Întoarce ziua întreagă din pattern (tip + label), nu doar tipul:
// tura A (după-amiază) are tipul "noapte" în PATTERNS, așa că textul
// notificării trebuie ales după label, nu după tip (audit P-2).
function getShiftDay(
  today: YMD,
  turaType: string,
  startDateStr: string | null,
  customDays: Set<string> | null
): ShiftDay | null {
  if (turaType === "custom") {
    const key = `${today.y}-${today.m}-${today.d}`;
    return customDays && customDays.has(key) ? { type: "zi", label: "" } : { type: "liber", label: "" };
  }
  if (!startDateStr) return null;
  const pat = PATTERNS[turaType];
  if (!pat) return null;
  const start = parseISODateParts(startDateStr);
  const diff = dayDiffYMD(start, today);
  const idx = ((diff % pat.zile.length) + pat.zile.length) % pat.zile.length;
  return pat.zile[idx];
}

// Textul notificării, ales după label-ul turei. Fără label cunoscut
// (ex. zilele custom) cădem pe tip: "noapte" → "de noapte", altfel nimic.
const SHIFT_LABEL_TEXT: Record<string, string> = {
  D: "de dimineață ",
  A: "de după-amiază ",
  N: "de noapte ",
  Z: "de zi ",
  "24": "de 24h ",
};

function reminderBody(day: ShiftDay, hh: number, mm: number): string {
  const kind = SHIFT_LABEL_TEXT[day.label] ?? (day.type === "noapte" ? "de noapte " : "");
  return `⏰ Tura ta ${kind}începe azi la ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}.`;
}

// Premium activ = premium_expires setat și în viitor. Un premium_expires
// gol e tratat ca expirat, la fel ca în checkPremiumStatus() din app.js.
function isPremiumNotExpired(row: { premium_expires: string | null }, now: Date): boolean {
  if (!row.premium_expires) return false;
  return new Date(row.premium_expires).getTime() > now.getTime();
}

const GENERIC_ERROR = "Internal server error";

// -----------------------------------------------------------------
// Utilitare de fus orar — totul calculat explicit prin Intl cu
// timeZone fix, ca rezultatul să nu depindă de fusul orar al mediului
// de rulare (Deno rulează de regulă în UTC, dar nu ne bazăm pe asta).
// -----------------------------------------------------------------
function getZonedYMD(date: Date, timeZone: string): YMD {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

function zonedTimeToUtc(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): Date {
  const asUTC = Date.UTC(y, m - 1, d, hh, mm, 0);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = fmt.formatToParts(new Date(asUTC));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asIfLocal = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  const offset = asIfLocal - asUTC; // cât de "înainte" de UTC e fusul la acest moment
  return new Date(asUTC - offset);
}

// -----------------------------------------------------------------
// Funcție principală
// -----------------------------------------------------------------
async function runReminders() {
  const now = new Date();
  const today = getZonedYMD(now, TIMEZONE);
  const todayKey = `${today.y}-${today.m}-${today.d}`;
  const todayDateCol = `${today.y}-${String(today.m).padStart(2, "0")}-${String(today.d).padStart(2, "0")}`;

  // TEMPORAR: azi push_product_active e ținut sincron cu is_premium (vezi
  // lemonsqueezy-webhook.js) — dar cele două vor deveni independente când
  // push devine vandabil separat, la useri non-Premium. Nu presupune că
  // filtrul de mai jos poate fi simplificat la doar is_premium.
  const { data: premiumUsers, error: puErr } = await supabase
    .from("premium_status")
    .select("user_id, premium_expires")
    .eq("is_premium", true)
    .eq("push_product_active", true);
  if (puErr) {
    console.error("premium_status query failed", { code: puErr.code, message: puErr.message });
    return { success: false, error: GENERIC_ERROR };
  }

  const premiumIds = (premiumUsers ?? [])
    .filter((p: { premium_expires: string | null }) => isPremiumNotExpired(p, now))
    .map((p: { user_id: string }) => p.user_id);
  if (premiumIds.length === 0) return { success: true, checked: 0, sent: 0 };

  const { data: settingsRows, error: usErr } = await supabase
    .from("user_settings")
    .select("user_id, tura_type, start_date, custom_days, co_days, cm_days, shift_start_time")
    .in("user_id", premiumIds)
    .not("shift_start_time", "is", null);
  if (usErr) {
    console.error("user_settings query failed", { code: usErr.code, message: usErr.message });
    return { success: false, error: GENERIC_ERROR };
  }
  if (!settingsRows || settingsRows.length === 0) return { success: true, checked: 0, sent: 0 };

  const userIds = settingsRows.map((r: { user_id: string }) => r.user_id);
  const { data: subs, error: subErr } = await supabase
    .from("push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth_key")
    .in("user_id", userIds);
  if (subErr) {
    console.error("push_subscriptions query failed", { code: subErr.code, message: subErr.message });
    return { success: false, error: GENERIC_ERROR };
  }

  type Sub = { id: string; user_id: string; endpoint: string; p256dh: string; auth_key: string };
  const subsByUser = new Map<string, Sub[]>();
  for (const s of (subs ?? []) as Sub[]) {
    const arr = subsByUser.get(s.user_id) ?? [];
    arr.push(s);
    subsByUser.set(s.user_id, arr);
  }

  let checked = 0;
  let sent = 0;

  for (const row of settingsRows) {
    checked++;

    const userSubs = subsByUser.get(row.user_id);
    if (!userSubs || userSubs.length === 0) continue; // are ora setată, dar niciun device abonat

    if (isExemptDay(row, todayKey)) continue; // CO/CM azi

    const shiftDay = getShiftDay(
      today,
      row.tura_type,
      row.start_date,
      parseSet(row.custom_days)
    );
    if (!shiftDay || (shiftDay.type !== "zi" && shiftDay.type !== "noapte")) continue;

    const [hh, mm] = String(row.shift_start_time).split(":").map(Number);
    const shiftStartUTC = zonedTimeToUtc(today.y, today.m, today.d, hh, mm, TIMEZONE);
    const hoursUntil = (shiftStartUTC.getTime() - now.getTime()) / 3600000;

    if (hoursUntil < REMINDER_WINDOW_MIN_HOURS || hoursUntil >= REMINDER_WINDOW_MAX_HOURS) continue;

    // Dedupe: o singură notificare per user per zi de tură, indiferent
    // de câte rulări orare "văd" aceeași tură în fereastra de 2-3h.
    // Ziua se marchează în jurnal abia DUPĂ ce cel puțin o trimitere a
    // reușit — dacă toate eșuează (sau rularea e întreruptă înainte de
    // trimitere), ziua rămâne nemarcată și o rulare ulterioară poate
    // reîncerca. Dacă verificarea jurnalului eșuează, sărim, ca o eroare
    // tranzitorie să nu ducă la notificări duble.
    const { data: already, error: checkErr } = await supabase
      .from("push_reminder_log")
      .select("user_id")
      .eq("user_id", row.user_id)
      .eq("shift_date", todayDateCol)
      .maybeSingle();
    if (checkErr) {
      console.error("Reminder log check failed", { code: checkErr.code, message: checkErr.message });
      continue;
    }
    if (already) continue;

    const payload = JSON.stringify({
      title: "Calculator Ture",
      body: reminderBody(shiftDay, hh, mm),
      url: "/",
    });

    let delivered = 0;
    for (const sub of userSubs) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth_key } },
          payload
        );
        delivered++;
      } catch (err) {
        // Logăm doar id-ul rândului, serviciul de push, codul HTTP și
        // motivul — niciodată endpoint-ul, cheile sau headerele (obiectul
        // de eroare din web-push le conține pe toate).
        const e = err as { statusCode?: number; body?: string; message?: string };
        let service = "necunoscut";
        try {
          service = new URL(sub.endpoint).host;
        } catch { /* endpoint invalid */ }
        console.error("Push failed", {
          sub_id: sub.id,
          service,
          status: e?.statusCode ?? null,
          reason: String(e?.body || e?.message || "").slice(0, 200),
        });
        if (e?.statusCode === 404 || e?.statusCode === 410) {
          // Subscripție expirată/invalidă — o ștergem, ca userul să nu
          // rămână cu o intrare moartă în push_subscriptions.
          await supabase.from("push_subscriptions").delete().eq("id", sub.id);
        }
      }
    }

    if (delivered === 0) {
      console.error("Reminder not delivered to any subscription; day left unmarked", {
        user_id: row.user_id,
        shift_date: todayDateCol,
        subscriptions: userSubs.length,
      });
      continue;
    }

    sent += delivered;
    const { error: logErr } = await supabase
      .from("push_reminder_log")
      .insert({ user_id: row.user_id, shift_date: todayDateCol });
    // 23505 = rândul există deja (o rulare paralelă a marcat ziua) — ok.
    if (logErr && logErr.code !== "23505") {
      console.error("Reminder log insert failed", { code: logErr.code, message: logErr.message });
    }
  }

  return { success: true, checked, sent };
}

// -----------------------------------------------------------------
// Handler HTTP (apelat de pg_cron prin pg_net, o dată pe oră)
// -----------------------------------------------------------------
Deno.serve(async (req) => {
  const authHeader = req.headers.get("Authorization");
  const cronSecret = Deno.env.get("PUSH_REMINDER_CRON_SECRET");
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  try {
    configureVapidOrThrow();
  } catch (err) {
    console.error("VAPID config error", { message: (err as Error).message });
    return new Response(JSON.stringify({ success: false, error: GENERIC_ERROR }), {
      headers: { "Content-Type": "application/json" },
      status: 500,
    });
  }

  const result = await runReminders();
  return new Response(JSON.stringify(result), {
    headers: { "Content-Type": "application/json" },
    status: result.success ? 200 : 500,
  });
});
