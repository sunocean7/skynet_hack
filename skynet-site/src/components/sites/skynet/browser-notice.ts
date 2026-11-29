"use client";

import { useSyncExternalStore } from "react";

const noticeKey = "skynet-cookie-notice";
let dismissedHere = false;

function subscribe(listener: () => void) {
  window.addEventListener(noticeKey, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(noticeKey, listener);
    window.removeEventListener("storage", listener);
  };
}

function readNotice() {
  try {
    return dismissedHere || window.localStorage.getItem(noticeKey) === "dismissed";
  } catch {
    return dismissedHere;
  }
}

export function useNoticeDismissed() {
  return useSyncExternalStore(subscribe, readNotice, () => false);
}

export function dismissNotice() {
  dismissedHere = true;
  try {
    window.localStorage.setItem(noticeKey, "dismissed");
  } catch {
    // Browsers with disabled storage can still dismiss the notice for this visit.
  }
  window.dispatchEvent(new Event(noticeKey));
}
