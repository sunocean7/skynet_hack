"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Camera } from "lucide-react";
import { manualRouterModel, readRouterLabel } from "./label-reader";

export function RouterPhoto({ onConfirm }: { onConfirm: (name: string | null) => Promise<boolean> }) {
  const details = useRef<HTMLDetailsElement>(null);
  const reader = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reader.current?.abort();
    };
  }, []);

  function cancelReading() {
    reader.current?.abort();
    reader.current = null;
  }

  async function selectFile(file: File) {
    cancelReading();
    const controller = new AbortController();
    reader.current = controller;
    setName("");
    setStatus("Читаю наклейку в вашем браузере…");
    try {
      const model = await readRouterLabel(file, controller.signal);
      if (controller.signal.aborted) return;
      setName(model ?? "");
      setStatus(model ? "Сверьте название с наклейкой." : "Не удалось прочитать модель. Введите её вручную.");
    } catch {
      if (!controller.signal.aborted) {
        setStatus("Не удалось прочитать фото. Выберите JPG, PNG или WebP до 15 МБ либо введите модель.");
      }
    } finally {
      if (reader.current === controller) reader.current = null;
    }
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (submitting || !name.trim()) return;
    cancelReading();
    const model = manualRouterModel(name);
    setSubmitting(true);
    try {
      if (!await onConfirm(model)) throw new Error("Ошибка отправки");
      if (mounted.current && details.current) {
        if (!model) {
          setStatus("Точной модели нет в справочнике. Модель роутера пока не подтверждена.");
          return;
        }
        const returnFocus = details.current.contains(document.activeElement);
        setName("");
        setStatus("");
        details.current.open = false;
        if (returnFocus) details.current.querySelector("summary")?.focus();
      }
    } catch {
      if (mounted.current) setStatus("Не удалось сохранить модель. Попробуйте ещё раз.");
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  }

  return (
    <details className="skynet-bot-photo" ref={details} onToggle={event => {
      if (!event.currentTarget.open) {
        cancelReading();
        setName("");
        setStatus("");
      }
    }}>
      <summary><Camera size={15} aria-hidden="true" /> Фото наклейки роутера</summary>
      <div className="skynet-bot-photo-panel">
        <label className="skynet-bot-photo-upload">
          Выбрать фото
          <input type="file" accept="image/jpeg,image/png,image/webp" disabled={submitting}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void selectFile(file);
            }} />
        </label>
        <form onSubmit={confirm} className="skynet-bot-photo-form">
          <label className="skynet-bot-photo-model">
            Модель роутера
            <input type="text" value={name} autoComplete="off" maxLength={64}
              placeholder="Например, Archer C64" disabled={submitting}
              onChange={event => {
                cancelReading();
                setName(event.target.value);
                setStatus("");
              }} />
          </label>
          <button type="submit" disabled={submitting || !name.trim()} aria-label="Подтвердить модель">
            Подтвердить
          </button>
        </form>
        <p className="skynet-bot-photo-status" role="status">{status}</p>
      </div>
    </details>
  );
}
