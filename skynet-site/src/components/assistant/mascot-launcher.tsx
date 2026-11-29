"use client";

import { MessageSquare } from "lucide-react";
import type { Ref } from "react";
import { MascotCharacter } from "./mascot-icon";
import { useNoticeDismissed } from "../sites/skynet/browser-notice";

export function MascotLauncher({
  open,
  onToggle,
  buttonRef,
}: {
  open: boolean;
  onToggle: () => void;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  const cookieDismissed = useNoticeDismissed();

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
        ref={buttonRef}
        className="skynet-bot-launcher-btn"
        aria-label="Открыть чат с помощником Скаем для подбора тарифа SkyNet"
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
