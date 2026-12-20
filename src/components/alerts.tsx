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
