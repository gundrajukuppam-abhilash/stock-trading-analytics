"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Browser alerts for calls: a notification when a call triggers or hits T1, its target or stop. Works while
 * the app is open in a tab (also in the background); on a phone, add the site to the home screen first.
 */
const STORE = "tl_alerts";
const SENT = "tl_alerts_sent";

const supported = () => typeof window !== "undefined" && "Notification" in window;
const istDay = () => new Date(Date.now() + 19800 * 1000).toISOString().slice(0, 10);

/** Tags already alerted today, so a reload or a second tab doesn't repeat them. */
function sentToday(): { day: string; tags: string[] } {
  try {
    const v = JSON.parse(localStorage.getItem(SENT) ?? "null");
    if (v && v.day === istDay()) return v;
  } catch {
    /* start fresh */
  }
  return { day: istDay(), tags: [] };
}

async function register() {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return (await navigator.serviceWorker.getRegistration("/")) ?? (await navigator.serviceWorker.register("/sw.js"));
  } catch {
    return null;
  }
}

export function useAlerts() {
  const [on, setOn] = useState(false);
  const [available, setAvailable] = useState(true);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    setAvailable(supported());
    setDenied(supported() && Notification.permission === "denied");
    if (supported() && localStorage.getItem(STORE) === "on" && Notification.permission === "granted") {
      setOn(true);
      register();
    }
  }, []);

  const toggle = useCallback(async () => {
    if (!supported()) return;
    if (on) {
      setOn(false);
      localStorage.setItem(STORE, "off");
      return;
    }
    const perm = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    if (perm !== "granted") return setDenied(perm === "denied");
    await register();
    setOn(true);
    localStorage.setItem(STORE, "on");
  }, [on]);

  /** Sends one alert per tag per day. */
  const notify = useCallback(
    async (tag: string, title: string, body: string) => {
      if (!on || !supported() || Notification.permission !== "granted") return;
      const sent = sentToday();
      if (sent.tags.includes(tag)) return;
      sent.tags.push(tag);
      localStorage.setItem(SENT, JSON.stringify(sent));
      const opts = { body, tag, data: { url: location.pathname } };
      const reg = await register();
      if (reg) await reg.showNotification(title, opts);
      else new Notification(title, opts);
    },
    [on],
  );

  return { on, toggle, notify, available, denied };
}

export function AlertButton({ on, toggle, available, denied }: { on: boolean; toggle: () => void; available: boolean; denied: boolean }) {
  if (!available) return null;
  return (
    <button
      className={`btn btn-sm${on ? " btn-primary" : ""}`}
      onClick={toggle}
      disabled={denied}
      title={denied ? "Notifications are blocked for this site in your browser settings" : "Notify me when a call triggers, hits T1, its target or stop (while this page is open)"}
    >
      {on ? "🔔 Alerts on" : "🔕 Alerts off"}
    </button>
  );
}

/** Base64url public key → bytes, as pushManager.subscribe wants. */
function keyBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
/** iPhone and iPad only allow push from the Home Screen app. */
const needsHomeScreen = () =>
  typeof window !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent) && !window.matchMedia("(display-mode: standalone)").matches;

const traderSettings = () => {
  try {
    return JSON.parse(localStorage.getItem("tl_trader_settings") ?? "{}");
  } catch {
    return {};
  }
};

async function saveSub(sub: PushSubscription) {
  const res = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON(), settings: traderSettings() }) });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Could not turn on phone alerts.");
}

/**
 * Phone alerts that arrive while the app is closed: Nifty 15-min calls (trigger, T1, exit), checked on the
 * server every few minutes in market hours. Needs a Zerodha login to sign up; on iPhone, the Home Screen app.
 */
export function PhoneAlerts() {
  const [state, setState] = useState<"loading" | "off" | "on" | "busy" | "unsupported" | "homescreen" | "unready">("loading");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      if (needsHomeScreen()) return setState("homescreen");
      if (!pushSupported()) return setState("unsupported");
      const info = await fetch("/api/push").then((r) => r.json()).catch(() => null);
      if (!info?.ready) return setState("unready");
      const reg = await register();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      setState(sub && Notification.permission === "granted" ? "on" : "off");
      // Keeps the server copy (and your lot settings) up to date.
      if (sub && Notification.permission === "granted") saveSub(sub).catch(() => undefined);
    })();
  }, []);

  const turnOn = async () => {
    setState("busy");
    setMsg(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") throw new Error("Notifications are blocked. Allow them in Settings.");
      const reg = await register();
      if (!reg) throw new Error("This browser can't receive alerts.");
      await navigator.serviceWorker.ready;
      const { key } = await fetch("/api/push").then((r) => r.json());
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
      await saveSub(sub);
      localStorage.setItem(STORE, "on");
      setState("on");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not turn on phone alerts.");
      setState("off");
    }
  };
  const turnOff = async () => {
    setState("busy");
    const reg = await register();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      await fetch("/api/push", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => undefined);
      await sub.unsubscribe().catch(() => undefined);
    }
    setState("off");
  };
  const test = async () => {
    const reg = await register();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return setState("off");
    const res = await fetch("/api/push/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
    setMsg(res.ok ? "Test sent." : ((await res.json().catch(() => null))?.error ?? "Test failed."));
  };

  if (state === "loading" || state === "unsupported" || state === "unready") return null;
  return (
    <div className="phone-alerts small">
      {state === "homescreen" ? (
        <span className="muted">📱 For phone alerts: Share → Add to Home Screen, then open it from there.</span>
      ) : (
        <>
          <button className={`btn btn-sm${state === "on" ? " btn-primary" : ""}`} onClick={state === "on" ? turnOff : turnOn} disabled={state === "busy"}>
            {state === "on" ? "📱 Phone alerts on" : "📱 Phone alerts off"}
          </button>
          {state === "on" && (
            <button className="btn btn-sm" onClick={test}>
              Test
            </button>
          )}
          {msg && <span className="muted">{msg}</span>}
        </>
      )}
    </div>
  );
}
