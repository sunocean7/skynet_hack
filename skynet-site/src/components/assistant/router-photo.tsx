"use client";

import { Camera } from "lucide-react";
import { useEffect, useRef } from "react";
import { mountLabelReader } from "./label-reader";

export function RouterPhoto({ onConfirm }: { onConfirm: (model: string | null) => Promise<boolean> }) {
  const panel = useRef<HTMLDivElement>(null);
  const callback = useRef(onConfirm);
  useEffect(() => { callback.current = onConfirm; }, [onConfirm]);
  useEffect(() => {
    if (panel.current) return mountLabelReader(panel.current, model => callback.current(model));
  }, []);
  return (
    <details className="skynet-bot-photo">
      <summary><Camera size={15} aria-hidden="true" /> Фото наклейки роутера</summary>
      <div ref={panel} className="skynet-bot-photo-panel" />
    </details>
  );
}
