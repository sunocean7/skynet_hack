"use client";

import { useSyncExternalStore } from "react";
import { MessageSquare } from "lucide-react";
import { MascotCharacter } from "./mascot-icon";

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
        aria-label="Открыть чат с помощником Портом для подбора тарифа SkyNet"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="skynet-bot-mascot-avatar" aria-hidden="true">
          <MascotCharacter size={48} />
        </span>
        <span className="skynet-bot-launcher-text">
          <strong>Помочь с тарифом?</strong>
          <small>Подберу скорость и проверю роутер</small>
        </span>
        <MessageSquare size={20} className="skynet-bot-launcher-icon" aria-hidden="true" />
      </button>
    </div>
  );
}
