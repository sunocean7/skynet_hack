"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  FileCheck2,
  Headphones,
  Loader2,
  MapPin,
  RotateCcw,
  Send,
  X,
} from "lucide-react";
import {
  ApiClientError,
  clearStoredCreds,
  ensureSession,
  requestOperatorHandoff,
  sendChatMessage,
  type StoredSessionCreds,
} from "./api";
import { AssistantCards } from "./cards";
import { MascotLauncher } from "./mascot-launcher";
import { OrderForm } from "./order-form";
import type {
  ApplicationRecord,
  ApplicationSnapshot,
  ChatClientAction,
  ChatMessageRecord,
  CoverageRequestRecord,
  SessionState,
} from "./types";
import "./assistant.css";

const QUICK_STARTERS = [
  "Демо-улица, 10, СПб — живу один, смотрю сериалы, хочу акцию",
  "Демо-улица, 20, корпус 1, СПб — семья из 4 человек, игры, роутер DemoRouter R100",
  "Демо-улица, 99, СПб — проверить подключение",
  "Расскажи про роутер Cudy WR3000 и терминал ONT",
];

const INITIAL_GREETING: ChatMessageRecord = {
  id: "welcome",
  role: "assistant",
  content:
    "Привет! Я помогу проверить ваш дом, подобрать домашний интернет SkyNet под ваши задачи и проверить, не урежет ли скорость ваш роутер. Напишите населённый пункт, улицу, дом и что важно для интернета дома.",
  created_at: "",
};

export function AssistantWidget() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"chat" | "application" | "coverage">("chat");
  const [creds, setCreds] = useState<StoredSessionCreds | null>(null);
  const [sessionState, setSessionState] = useState<SessionState | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([INITIAL_GREETING]);
  const [latestSnapshot, setLatestSnapshot] = useState<ApplicationSnapshot | null>(null);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState("Обрабатываем запрос…");
  const [error, setError] = useState<{ message: string; retryMessage?: string; retryAction?: ChatClientAction } | null>(null);

  const listEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    listEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [open, messages, loading, view]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  async function initSession(forceNew = false): Promise<StoredSessionCreds | null> {
    setLoading(true);
    setLoadingLabel("Подключаем диалог…");
    setError(null);
    try {
      const res = await ensureSession(forceNew);
      setCreds(res.creds);
      setSessionState(res.state);
      if (res.messages.length > 0) {
        setMessages(res.messages);
        for (const msg of [...res.messages].reverse()) {
          const sum = msg.cards?.find((c) => c.type === "application_summary");
          if (sum && sum.type === "application_summary" && sum.snapshot) {
            setLatestSnapshot(sum.snapshot);
            break;
          }
        }
      } else {
        setMessages([INITIAL_GREETING]);
        setLatestSnapshot(null);
      }
      return res.creds;
    } catch (err) {
      setError({
        message:
          err instanceof ApiClientError
            ? err.message
            : "Не удалось открыть сессию помощника.",
      });
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function handleToggleOpen() {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen && !creds) {
      await initSession(false);
    }
    if (nextOpen) {
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
  }

  async function handleResetSession() {
    clearStoredCreds();
    setView("chat");
    setLatestSnapshot(null);
    await initSession(true);
  }

  async function dispatchChat(text?: string, action?: ChatClientAction, appendUserBubble = true) {
    const cleanText = (text ?? "").trim();
    if (!cleanText && !action) return;

    let activeCreds = creds;
    if (!activeCreds) {
      activeCreds = await initSession(false);
      if (!activeCreds) return;
    }

    setError(null);
    if (cleanText && appendUserBubble) {
      setMessages((prev) => [
        ...prev,
        {
          id: `local-user-${Date.now()}`,
          role: "user",
          content: cleanText,
          created_at: new Date().toISOString(),
        },
      ]);
      setInput("");
    }

    setLoading(true);
    setLoadingLabel(
      action
        ? "Пересчитываем условия…"
        : "Проверяем адрес, тарифы и оборудование…"
    );

    try {
      const res = await sendChatMessage({
        creds: activeCreds,
        message: cleanText || undefined,
        clientAction: action,
      });

      setSessionState(res.state);
      const summaryCard = res.cards.find((c) => c.type === "application_summary");
      if (summaryCard && summaryCard.type === "application_summary" && summaryCard.snapshot) {
        setLatestSnapshot(summaryCard.snapshot);
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `local-bot-${Date.now()}`,
          role: "assistant",
          content: res.reply,
          cards: res.cards,
          sources: res.sources,
          actionRequired: res.actionRequired,
          created_at: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setError({
        message:
          err instanceof ApiClientError
            ? err.message
            : "Ошибка связи с сервером. Нажмите «Повторить».",
        retryMessage: cleanText || undefined,
        retryAction: action,
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmitText(event: FormEvent) {
    event.preventDefault();
    if (loading || !input.trim()) return;
    await dispatchChat(input);
  }

  async function handleOpenOrderForm() {
    if (!creds) return;
    const res = await sendChatMessage({
      creds,
      clientAction: { type: "prepare_application" },
    }).catch((err) => {
      setError({
        message: err instanceof ApiClientError ? err.message : "Не удалось подготовить сводку.",
      });
      return null;
    });

    if (!res) return;
    setSessionState(res.state);
    const sum = res.cards.find((c) => c.type === "application_summary");
    if (sum && sum.type === "application_summary" && sum.snapshot && sum.ready) {
      setLatestSnapshot(sum.snapshot);
      setView("application");
    } else {
      setMessages((prev) => [
        ...prev,
        {
          id: `local-bot-${Date.now()}`,
          role: "assistant",
          content: res.reply,
          cards: res.cards,
          actionRequired: res.actionRequired,
          created_at: new Date().toISOString(),
        },
      ]);
    }
  }

  async function handleHandoff() {
    if (!creds || loading) return;
    setLoading(true);
    setLoadingLabel("Готовим сводку для оператора…");
    setError(null);
    try {
      const res = await requestOperatorHandoff(creds);
      setMessages((prev) => [
        ...prev,
        {
          id: `local-handoff-${Date.now()}`,
          role: "assistant",
          content: `Подготовил сводку диалога (${res.summary.address ?? "адрес ещё не указан"}, тариф: ${res.summary.selectedTariffId ?? "не выбран"}). Позвоните в круглосуточный контакт-центр SkyNet: ${res.summary.contactPhone}.`,
          created_at: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setError({
        message: err instanceof ApiClientError ? err.message : "Не удалось подготовить сводку.",
      });
    } finally {
      setLoading(false);
    }
  }

  function handleApplicationSubmitted(app: ApplicationRecord) {
    setMessages((prev) => [
      ...prev,
      {
        id: `local-app-${Date.now()}`,
        role: "assistant",
        content: `Заявка ${app.id} сохранена (${app.address_text}, тариф ${app.snapshot.tariff.name}).`,
        created_at: app.created_at,
      },
    ]);
  }

  function handleCoverageSubmitted(cov: CoverageRequestRecord) {
    setMessages((prev) => [
      ...prev,
      {
        id: `local-cov-${Date.now()}`,
        role: "assistant",
        content: `Запрос на проверку технической возможности ${cov.id} оформлен для адреса: ${cov.address_text}.`,
        created_at: cov.created_at,
      },
    ]);
  }

  const canOpenOrder = Boolean(
    sessionState?.resolvedAddress?.zoneId && sessionState?.selectedTariffId
  );
  const needsCoverageCheck = Boolean(
    sessionState?.resolvedAddress &&
      sessionState.resolvedAddress.coverageStatus === "unknown"
  );

  return (
    <div className="skynet-bot-root">
      <MascotLauncher open={open} onToggle={() => void handleToggleOpen()} />

      {open && (
        <section
          className="skynet-bot-panel"
          role="dialog"
          aria-modal="true"
          aria-label="Консультант SkyNet"
        >
          <header className="skynet-bot-header">
            <div className="skynet-bot-header-title">
              <span className="skynet-bot-dot" aria-hidden="true" />
              <div>
                <strong>Помощник SkyNet</strong>
                <small>{loading ? loadingLabel : "Подбор тарифа и проверка роутера"}</small>
              </div>
            </div>
            <div className="skynet-bot-header-actions">
              <button
                type="button"
                className="skynet-bot-icon-btn"
                title="Передать сводку оператору"
                aria-label="Сводка для оператора"
                onClick={() => void handleHandoff()}
              >
                <Headphones size={17} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="skynet-bot-icon-btn"
                title="Начать новый диалог"
                aria-label="Начать новый диалог"
                onClick={() => void handleResetSession()}
              >
                <RotateCcw size={17} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="skynet-bot-icon-btn"
                title="Закрыть чат"
                aria-label="Закрыть чат"
                onClick={() => setOpen(false)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </header>

          {sessionState && (
            <div className="skynet-bot-status-bar">
              <span>
                <MapPin size={13} aria-hidden="true" />{" "}
                {sessionState.resolvedAddress?.formattedAddress || "Адрес не указан"}
              </span>
              <div className="skynet-bot-status-actions">
                {needsCoverageCheck && (
                  <button
                    type="button"
                    className="skynet-bot-mini-btn"
                    onClick={() => setView("coverage")}
                  >
                    Проверить покрытие
                  </button>
                )}
                {canOpenOrder && (
                  <button
                    type="button"
                    className="skynet-bot-mini-btn skynet-bot-mini-btn--green"
                    onClick={() => void handleOpenOrderForm()}
                  >
                    <FileCheck2 size={13} aria-hidden="true" />
                    <span>Оформить</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {view !== "chat" && creds && sessionState ? (
            <div className="skynet-bot-body">
              <OrderForm
                mode={view === "application" ? "application" : "coverage"}
                creds={creds}
                state={sessionState}
                snapshot={latestSnapshot}
                onBack={() => setView("chat")}
                onSubmittedApplication={handleApplicationSubmitted}
                onSubmittedCoverage={handleCoverageSubmitted}
              />
            </div>
          ) : (
            <>
              <div className="skynet-bot-messages">
                {messages.length <= 1 && (
                  <div className="skynet-bot-starters">
                    {QUICK_STARTERS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        disabled={loading}
                        className="skynet-bot-starter-chip"
                        onClick={() => void dispatchChat(q)}
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}

                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`skynet-bot-msg skynet-bot-msg--${msg.role}`}
                  >
                    <div className="skynet-bot-bubble">{msg.content}</div>
                    {msg.role === "assistant" && sessionState && (
                      <AssistantCards
                        cards={msg.cards ?? []}
                        sources={msg.sources}
                        state={sessionState}
                        busy={loading}
                        onAction={(action) => void dispatchChat(undefined, action, false)}
                        onOpenOrderForm={() => void handleOpenOrderForm()}
                      />
                    )}
                    {msg.role === "assistant" && msg.actionRequired === "open_coverage_form" && (
                      <div className="skynet-bot-inline-cta">
                        <button
                          type="button"
                          className="skynet-bot-btn skynet-bot-btn--secondary"
                          onClick={() => setView("coverage")}
                        >
                          Оформить запрос проверки покрытия
                        </button>
                      </div>
                    )}
                  </div>
                ))}

                {loading && (
                  <div className="skynet-bot-loading">
                    <Loader2 size={16} className="skynet-bot-spin" aria-hidden="true" />
                    <span>{loadingLabel}</span>
                  </div>
                )}

                {error && (
                  <div className="skynet-bot-error" role="alert">
                    <span>{error.message}</span>
                    {(error.retryMessage || error.retryAction) && (
                      <button
                        type="button"
                        className="skynet-bot-mini-btn"
                        onClick={() =>
                          void dispatchChat(error.retryMessage, error.retryAction, false)
                        }
                      >
                        Повторить
                      </button>
                    )}
                  </div>
                )}
                <div ref={listEndRef} />
              </div>

              <form className="skynet-bot-composer" onSubmit={handleSubmitText}>
                <input
                  ref={inputRef}
                  type="text"
                  maxLength={2000}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Адрес, задачи или модель роутера…"
                  aria-label="Сообщение для помощника SkyNet"
                  disabled={loading}
                />
                <button
                  type="submit"
                  disabled={loading || !input.trim()}
                  aria-label="Отправить сообщение"
                >
                  <Send size={17} aria-hidden="true" />
                </button>
              </form>
            </>
          )}
        </section>
      )}
    </div>
  );
}
