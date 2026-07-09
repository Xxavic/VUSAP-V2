// ============================================================
// VUSAP — Narrow-Slice Live Backend Client (Gate 3)
// ------------------------------------------------------------
// This file is the ONLY thing that talks to Supabase. It exposes a small
// set of functions that mirror the in-memory LIVE_SESSION/RECORDS API
// closely enough that app.js's check-in functions can call these instead,
// behind the LIVE_BACKEND_ENABLED flag — see wiring notes at the bottom
// of this file for exactly which functions in app.js change and how.
//
// Nothing else in the app should import or reference this file. Every
// other screen keeps working exactly as it does today, against the
// in-memory arrays.
// ============================================================

// ------------------------------------------------------------
// CONFIG — fill these in once the Supabase project exists.
// ------------------------------------------------------------
const SUPABASE_CONFIG = {
  url: "https://yuvhollupschvwebfvvs.supabase.co",       // e.g. https://xxxxx.supabase.co
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl1dmhvbGx1cHNjaHZ3ZWJmdnZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMwMjY5MTMsImV4cCI6MjA5ODYwMjkxM30.JDeVgbKFGFTmvCnmmtjRPa6-9s7ovHtnqzPresrgSA8",       // Project Settings -> API -> anon/public key
  demoLecturerEmail: "lecturer.demo@vusap.test",
  demoStudentEmail: "student.demo@vusap.test",
  demoPassword: "demo2026",              // same password for both demo accounts, for simplicity
};

// Loaded via a <script> tag pointing at the Supabase CDN bundle, followed
// by a <script> tag for this file, both added in index.html — see wiring
// notes at the bottom of this file.
let supabaseClient = null;

function initSupabaseClient() {
  if (supabaseClient) return supabaseClient;
  if (typeof window.supabase === "undefined") {
    console.error("[VUSAP live backend] supabase-js not loaded — check the <script> tag in index.html");
    return null;
  }
  if (!SUPABASE_CONFIG.url || SUPABASE_CONFIG.url === "YOUR_SUPABASE_PROJECT_URL"
      || !SUPABASE_CONFIG.anonKey || SUPABASE_CONFIG.anonKey === "YOUR_SUPABASE_ANON_KEY") {
    console.error("[VUSAP live backend] SUPABASE_CONFIG.url / anonKey are still placeholder values — fill them in at the top of supabase-slice/client.js with your real project URL and anon key from Supabase Project Settings -> API.");
    return null;
  }
  supabaseClient = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);
  return supabaseClient;
}

// ------------------------------------------------------------
// AUTH
// ------------------------------------------------------------
// Minimal — just enough to authenticate as one of the two demo accounts.
// This does NOT replace the app's existing USERS-based login for every
// other screen; it's a parallel, narrower login used only to obtain a
// Supabase session for RLS purposes when LIVE_BACKEND_ENABLED is on.

async function liveBackendSignIn(role) {
  const client = initSupabaseClient();
  if (!client) return { error: "Supabase client not initialized" };

  const email = role === "lecturer" ? SUPABASE_CONFIG.demoLecturerEmail : SUPABASE_CONFIG.demoStudentEmail;
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: SUPABASE_CONFIG.demoPassword,
  });
  if (error) {
    console.error("[VUSAP live backend] sign-in failed:", error.message);
    return { error: error.message };
  }
  return { user: data.user };
}

async function liveBackendSignOut() {
  const client = initSupabaseClient();
  if (!client) return;
  await client.auth.signOut();
}

// ------------------------------------------------------------
// SESSION LIFECYCLE (mirrors startSession() / endSession() / regenerateSessionToken())
// ------------------------------------------------------------

async function liveStartSession({ courseCode, courseName, room, lecturerName, windowSeconds, tokenRotateSeconds }) {
  const client = initSupabaseClient();
  if (!client) return { error: "Supabase client not initialized — check SUPABASE_CONFIG and that supabase-js loaded" };
  const { data: authData } = await client.auth.getUser();
  if (!authData?.user) return { error: "Not signed in to the live backend" };

  const pin = String(Math.floor(100000 + Math.random() * 900000));
  const token = "QR-" + Math.random().toString(36).slice(2, 10).toUpperCase();

  const { data, error } = await client
    .from("attendance_sessions")
    .insert({
      course_code: courseCode,
      course_name: courseName,
      room,
      lecturer_name: lecturerName,
      lecturer_auth_id: authData.user.id,
      window_seconds: windowSeconds,
      pin,
      token,
      token_rotate_seconds: tokenRotateSeconds,
      active: true,
    })
    .select()
    .single();

  if (error) {
    console.error("[VUSAP live backend] failed to start session:", error.message);
    return { error: error.message };
  }
  return { session: data };
}

async function liveEndSession(sessionId) {
  const client = initSupabaseClient();
  if (!client) return { error: "Supabase client not initialized" };
  const { error } = await client
    .from("attendance_sessions")
    .update({ active: false })
    .eq("id", sessionId);
  if (error) console.error("[VUSAP live backend] failed to end session:", error.message);
  return { error: error?.message };
}

async function liveRotateSessionToken(sessionId) {
  const client = initSupabaseClient();
  if (!client) return { error: "Supabase client not initialized" };
  const token = "QR-" + Math.random().toString(36).slice(2, 10).toUpperCase();
  const { error } = await client
    .from("attendance_sessions")
    .update({ token })
    .eq("id", sessionId);
  if (error) console.error("[VUSAP live backend] failed to rotate token:", error.message);
  return { token, error: error?.message };
}

// ------------------------------------------------------------
// CHECK-IN (mirrors completeCheckIn())
// ------------------------------------------------------------
// NOTE: this intentionally does NOT duplicate checkLateSubmissionFraud()
// or checkStudentAttendanceThreshold() logic here — per the scoping
// document (Section 4.1), those stay exactly as built in app.js and
// simply run against whatever data is passed to them, whether it came
// from the in-memory RECORDS array or from a row read back from Supabase.

async function liveCheckIn({ sessionId, reg, name, programme, status }) {
  const client = initSupabaseClient();
  if (!client) return { error: "Supabase client not initialized" };
  const { data: authData } = await client.auth.getUser();
  if (!authData?.user) return { error: "Not signed in to the live backend" };

  const { data, error } = await client
    .from("attendance_records")
    .insert({
      session_id: sessionId,
      student_auth_id: authData.user.id,
      reg, name, programme, status,
    })
    .select()
    .single();

  if (error) {
    // Unique constraint violation = already checked in — treat as a soft
    // duplicate, matching completeCheckIn()'s existing dedupe behavior.
    if (error.code === "23505") {
      return { alreadyCheckedIn: true };
    }
    console.error("[VUSAP live backend] check-in failed:", error.message);
    return { error: error.message };
  }
  return { record: data };
}

// ------------------------------------------------------------
// REALTIME SUBSCRIPTIONS
// ------------------------------------------------------------
// Replaces refreshLiveSessionRoster()'s 1-second local-array polling, and
// replaces the Student side's need to poll for session start/end/token
// rotation. Each function returns an unsubscribe handle — callers are
// responsible for calling it when leaving the relevant screen.

// Student's Check-In screen needs to find the CURRENT live session for a
// given course before it can subscribe to it — a Student's device has no
// way to already know the Lecturer's liveSessionId, since that value only
// ever gets set on the Lecturer's own device when they start the session.
// This looks it up directly from Supabase instead of assuming it's known.
async function liveFindActiveSession(courseCode) {
  const client = initSupabaseClient();
  if (!client) return { error: "Supabase client not initialized" };
  const { data, error } = await client
    .from("attendance_sessions")
    .select()
    .eq("course_code", courseCode)
    .eq("active", true)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[VUSAP live backend] failed to find active session:", error.message);
    return { error: error.message };
  }
  if (!data) return { session: null }; // no active session for this course right now — not an error
  return { session: data };
}

// Lecturer's Live Session screen: get every new/changed check-in record
// for this session, live, without polling.
function subscribeToSessionRoster(sessionId, onChange) {
  const client = initSupabaseClient();
  if (!client) return () => {}; // no-op unsubscribe if the client never initialized
  const channel = client
    .channel(`roster-${sessionId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "attendance_records", filter: `session_id=eq.${sessionId}` },
      (payload) => onChange(payload.new)
    )
    .subscribe();
  return () => client.removeChannel(channel);
}

// Student's Check-In screen: get notified the moment the session's token
// rotates, or the session ends — no polling, no stale QR shown.
function subscribeToSessionUpdates(sessionId, onUpdate) {
  const client = initSupabaseClient();
  if (!client) return () => {}; // no-op unsubscribe if the client never initialized
  const channel = client
    .channel(`session-${sessionId}`)
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "attendance_sessions", filter: `id=eq.${sessionId}` },
      (payload) => onUpdate(payload.new)
    )
    .subscribe();
  return () => client.removeChannel(channel);
}

// ------------------------------------------------------------
// WIRING NOTES — how this is actually connected in app.js
// ------------------------------------------------------------
// LOGIN: You do NOT log into the app using a Supabase email/password
// directly. The app's login screen (handleLogin() in app.js) still only
// ever checks the normal mock USERS table with an ID like VU-LEC-101 or
// a student's reg number — that never changes. When LIVE_BACKEND_ENABLED
// is true, handleLogin() ALSO signs into Supabase automatically in the
// background for Lecturer/Student roles, using the matching demo email
// from SUPABASE_CONFIG above and the shared demoPassword. This happens
// silently the moment a Lecturer or Student logs in normally — there is
// no separate login step. If this background sign-in fails (wrong
// SUPABASE_CONFIG values, demo account doesn't exist yet, etc.), the
// person still gets into the app normally, but check-in will fail with a
// toast, since the RLS policies require a real Supabase session.
//
// SESSIONS: startSession() calls liveStartSession() and stores the
// returned row's id as LIVE_SESSION.liveSessionId. endSession() calls
// liveEndSession(LIVE_SESSION.liveSessionId). Token rotation (inside
// startSessionTicker()) calls liveRotateSessionToken() instead of
// mutating LIVE_SESSION.token locally.
//
// CHECK-IN: completeCheckIn() is ADDITIVE, not replaced — the original
// in-memory RECORDS.push() always happens regardless of the flag, and
// liveCheckIn() is called alongside it when LIVE_BACKEND_ENABLED. This
// means every other screen that reads RECORDS (Attendance Records,
// Reports, Fraud Center, Session History) keeps working unmodified either
// way, and checkLateSubmissionFraud() / checkStudentAttendanceThreshold()
// are untouched — they just run against whichever data was written.
//
// ROSTER: refreshLiveSessionRoster() (which reads the in-memory RECORDS
// array) is reused as-is — it's called both by the local 1-second ticker
// (when the flag is off) AND as the callback for
// subscribeToSessionRoster() (when the flag is on), rather than having
// two separate rendering code paths.
//
// TOKEN SYNC: on the Student's Check-In screen, subscribeToSessionUpdates()
// keeps LIVE_SESSION.token/pin/active in sync with the Lecturer's Supabase
// row, so QR/PIN validation always compares against the current value
// without polling.
//
// Every one of the above is scoped to the specific functions listed —
// no other screen in the app branches on LIVE_BACKEND_ENABLED at all.
