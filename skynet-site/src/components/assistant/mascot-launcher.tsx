"use client";

import { useSyncExternalStore } from "react";
import { MessageSquare } from "lucide-react";

const COOKIE_KEY = "skynet-cookie-notice";

function subscribeCookieNotice(listener: () => void): () => void {
  window.addEventListener(COOKIE_KEY, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(COOKIE_KEY, listener);
    window.removeEventListener("storage", listener);
  };
}

function getCookieDismissed(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(COOKIE_KEY) === "dismissed";
}

export function MascotLauncher({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const cookieDismissed = useSyncExternalStore(
    subscribeCookieNotice,
    getCookieDismissed,
    () => false
  );

  if (open) return null;

  return (
    <div
      className={
        cookieDismissed
          ? "skynet-bot-launcher"
          : "skynet-bot-launcher skynet-bot-launcher--above-cookie"
      }
    >
      <button
        type="button"
        className="skynet-bot-launcher-btn"
        aria-label="Открыть чат-помощник SkyNet по подбору тарифа"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="skynet-bot-mascot-avatar" aria-hidden="true">
          <svg viewBox="0 0 36 36" width="28" height="28" fill="none">
            <circle cx="18" cy="18" r="17" fill="#6fb316" />
            <rect x="9" y="11" width="18" height="14" rx="6" fill="#ffffff" />
            <circle cx="14.5" cy="17.5" r="2" fill="#273035" />
            <circle cx="21.5" cy="17.5" r="2" fill="#273035" />
            <path
              d="M14.5 21.5c1 .9 2.2 1.2 3.5 1.2s2.5-.3 3.5-1.2"
              stroke="#6fb316"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            <line x1="18" y1="6" x2="18" y2="11" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
            <circle cx="18" cy="5.5" r="2" fill="#ffffff" />
          </svg>
        </span>
        <span className="skynet-bot-launcher-text">
          <strong>Помочь выбрать тариф?</strong>
          <small>Адрес, скорость, роутер</small>
        </span>
        <MessageSquare size={18} className="skynet-bot-launcher-icon" aria-hidden="true" />
      </button>
    </div>
  );
}
