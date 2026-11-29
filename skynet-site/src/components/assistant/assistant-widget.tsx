"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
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
  type ChatDelivery,
  type StoredSessionCreds,
} from "./api";
import { AssistantCards } from "./cards";
import { MascotBadgeIcon } from "./mascot-icon";
import { MascotLauncher } from "./mascot-launcher";
import { OrderForm, type OrderFormDraft } from "./order-form";
import { RouterPhoto } from "./router-photo";
import type {
  ApplicationRecord,
  ApplicationSnapshot,
  ChatApiResponse,
  ChatClientAction,
  ChatMessageRecord,
  CoverageRequestRecord,
  SessionState,
} from "./types";
import "./assistant.css";

const INITIAL_GREETING: ChatMessageRecord = {
  id: "welcome",
  role: "assistant",
  content:
    "Здравствуйте! Помогу выбрать тариф и проверить ваш роутер. По какому адресу хотите подключить интернет?",
  created_at: "",
};

const mobilePanel = "(max-width: 767px)";
function subscribeToLayout(change: () => void) {
  const media = window.matchMedia(mobilePanel);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

function formSelection(state: SessionState, address?: string) {
  return JSON.stringify([address ?? state.resolvedAddress?.formattedAddress, state.resolvedAddress?.coverageStatus,
    state.selectedTariffId, state.selectedPeriodDays, state.selectedEquipmentIds, state.clientRouter, state.keepCurrentRouter, state.ontMode]);
}

export function AssistantWidget() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"chat" | "application" | "coverage">("chat");
  const [creds, setCreds] = useState<StoredSessionCreds | null>(null);
  const [sessionState, setSessionState] = useState<SessionState | null>(null);
  const [addressDraft, setAddressDraft] = useState<ChatApiResponse["addressDraft"]>(null);
  const [savedForm, setSavedForm] = useState<{
    mode: "application" | "coverage"; sessionId: string; selection: string; quote: string | null; fields: OrderFormDraft;
  } | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([INITIAL_GREETING]);
  const [latestSnapshot, setLatestSnapshot] = useState<ApplicationSnapshot | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [quoteVersion, setQuoteVersion] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState("Обрабатываем запрос…");
  const [error, setError] = useState<{ message: string; retryMessage?: string; retryAction?: ChatClientAction; delivery?: ChatDelivery } | null>(null);
  const chatRevision = useRef<string | null>(null);

  const listEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const fullScreen = useSyncExternalStore(subscribeToLayout, () => window.matchMedia(mobilePanel).matches, () => false);
  const closeChat = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => launcherRef.current?.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    function openOrderLink() {
      if (window.location.hash !== "#skay") return;
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      launcherRef.current?.click();
    }
    openOrderLink();
    window.addEventListener("hashchange", openOrderLink);
    return () => window.removeEventListener("hashchange", openOrderLink);
  }, []);

  useEffect(() => {
    if (!open) return;
    listEndRef.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      block: "nearest",
    });
  }, [open, messages, loading, view]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeChat();
      } else if (event.key === "Tab" && fullScreen && panelRef.current) {
        const elements = [...panelRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), summary, a[href], [tabindex="0"]'
        )].filter(element => element.getClientRects().length);
        const first = elements.at(0);
        const last = elements.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, fullScreen, closeChat]);

  async function initSession(forceNew = false): Promise<StoredSessionCreds | null> {
    setLoading(true);
    setLoadingLabel("Подключаем диалог…");
    setError(null);
    try {
      const res = await ensureSession(forceNew);
      chatRevision.current = res.chatRevision;
      setAddressDraft(null);
      setSavedForm(null);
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
        const address = res.state.resolvedAddress?.formattedAddress;
        const receipt = res.state.lastApplicationId ?? res.state.lastCoverageRequestId;
        const resume = receipt ? "Номер вашего обращения " + receipt + "." :
          address ? "Продолжим подбор для адреса " + address + "." : null;
        setMessages(resume ? [{ ...INITIAL_GREETING, content: resume }] : [INITIAL_GREETING]);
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
    if (loading) return;
    clearStoredCreds();
    chatRevision.current = null;
    setCreds(null);
    setSessionState(null);
    setAddressDraft(null);
    setSavedForm(null);
    setMessages([INITIAL_GREETING]);
    setInput("");
    setQuoteVersion(null);
    setDegraded(false);
    setView("chat");
    setLatestSnapshot(null);
    await initSession(true);
  }

  async function dispatchChat(text?: string, action?: ChatClientAction, appendUserBubble = true, retry?: ChatDelivery) {
    const cleanText = (text ?? "").trim();
    if (loading || (!cleanText && !action)) return false;

    let activeCreds = creds;
    if (!activeCreds) {
      activeCreds = await initSession(false);
      if (!activeCreds) return false;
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

    const delivery = retry ?? { clientTurnId: crypto.randomUUID(), previousChatRevision: chatRevision.current, addressDraft };
    try {
      const res = await sendChatMessage({
        creds: activeCreds,
        message: cleanText || undefined,
        clientAction: action,
        delivery,
      });

      chatRevision.current = res.chatRevision ?? null;
      setSessionState(res.state);
      setAddressDraft(res.addressDraft ?? null);
      const selection = formSelection(res.state, res.addressDraft?.formattedAddress);
      setSavedForm(current => current?.selection === selection ? current : null);
      setDegraded(!!res.degraded);
      setQuoteVersion(null);
      const summaryCard = res.cards.find((c) => c.type === "application_summary");
      if (summaryCard && summaryCard.type === "application_summary" && summaryCard.snapshot) {
        setLatestSnapshot(summaryCard.snapshot);
        setQuoteVersion(summaryCard.quoteVersion ?? null);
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
      return res.recovery !== "changed";
    } catch (err) {
      setError({
        message:
          err instanceof ApiClientError
            ? err.message
            : "Ошибка связи с сервером. Нажмите «Повторить».",
        retryMessage: cleanText || undefined,
        retryAction: action,
        delivery,
      });
      return false;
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
    if (!creds || loading) return false;
    setLoading(true);
    setLoadingLabel("Готовим условия заявки…");
    const res = await sendChatMessage({
      creds,
      clientAction: { type: "prepare_application" },
      delivery: { clientTurnId: crypto.randomUUID(), previousChatRevision: chatRevision.current, addressDraft },
    }).catch((err) => {
      setError({
        message: err instanceof ApiClientError ? err.message : "Не удалось подготовить сводку.",
      });
      return null;
    });

    setLoading(false);
    if (!res) return false;
    chatRevision.current = res.chatRevision ?? null;
    setSessionState(res.state);
    setAddressDraft(res.addressDraft ?? null);
    const sum = res.cards.find((c) => c.type === "application_summary");
    if (sum && sum.type === "application_summary" && sum.snapshot && sum.ready && sum.quoteVersion) {
      setSavedForm(current => current?.mode === "application" && current.quote === sum.quoteVersion ? current : null);
      setQuoteVersion(sum.quoteVersion);
      setLatestSnapshot(sum.snapshot);
      setView("application");
      return true;
    } else {
      setView("chat");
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
      return false;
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
          content: `Обращение ${res.ticket.id} сохранено в очереди оператора. Сводка подбора приложена.`,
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
    setSavedForm(null);
    setSessionState(current => current && ({ ...current, stage: "submitted", lastApplicationId: app.id }));
    setMessages((prev) => [
      ...prev,
      {
        id: `local-app-${Date.now()}`,
        role: "assistant",
        content: `Заявка ${app.id} сохранена.`,
        created_at: new Date().toISOString(),
      },
    ]);
  }

  function handleCoverageSubmitted(cov: CoverageRequestRecord) {
    setSavedForm(null);
    setSessionState(current => current && ({ ...current, lastCoverageRequestId: cov.id }));
    setMessages((prev) => [
      ...prev,
      {
        id: `local-cov-${Date.now()}`,
        role: "assistant",
        content: `Запрос на проверку покрытия ${cov.id} сохранён.`,
        created_at: new Date().toISOString(),
      },
    ]);
  }

  const canOpenOrder = Boolean(
    sessionState?.resolvedAddress?.coverageStatus === "demo_confirmed" && sessionState?.selectedTariffId && !sessionState.lastApplicationId
  );
  const needsCoverageCheck = Boolean(
    sessionState?.resolvedAddress && !sessionState.lastCoverageRequestId &&
      ["unknown", "unavailable"].includes(sessionState.resolvedAddress.coverageStatus) && !["needs_clarification", "ambiguous_building", "multiple_matches"].includes(sessionState.resolvedAddress.status)
  );
  const addressText = addressDraft?.formattedAddress ?? sessionState?.resolvedAddress?.formattedAddress;
  const selection = sessionState ? formSelection(sessionState, addressText) : "";
  const formDraft = savedForm?.mode === view && savedForm.sessionId === creds?.sessionId &&
    savedForm.selection === selection && (view === "coverage" || savedForm.quote === quoteVersion) ? savedForm.fields : undefined;

  return (
    <div className="skynet-bot-root">
      <MascotLauncher open={open} onToggle={() => void handleToggleOpen()} buttonRef={launcherRef} />

      {open && (
        <section
          className="skynet-bot-panel"
          role="dialog"
          ref={panelRef}
          aria-modal={fullScreen || undefined}
          aria-label="Консультант SkyNet"
        >
          <header className="skynet-bot-header">
            <div className="skynet-bot-header-title">
              <MascotBadgeIcon size={34} animated={loading} />
              <div>
                <strong>Скай — помощник SkyNet</strong>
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
                onClick={closeChat}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </header>

          {sessionState && (
            <div className={view === "chat" ? "skynet-bot-status-bar" : "skynet-bot-status-bar skynet-bot-status-bar--form"}>
              <span title={addressText}>
                <MapPin size={13} aria-hidden="true" />{" "}
                {addressText || "Адрес не указан"}
              </span>
              <div className="skynet-bot-status-actions">
                {view === "chat" && needsCoverageCheck && (
                  <button
                    type="button"
                    className="skynet-bot-mini-btn"
                    onClick={() => setView("coverage")}
                  >
                    Проверить покрытие
                  </button>
                )}
                {view === "chat" && canOpenOrder && (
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
                key={view + (quoteVersion ?? "")}
                quoteVersion={quoteVersion}
                refreshQuote={handleOpenOrderForm}
                mode={view === "application" ? "application" : "coverage"}
                creds={creds}
                state={sessionState}
                coverageAddress={addressDraft?.formattedAddress}
                draft={formDraft}
                snapshot={latestSnapshot}
                onBack={fields => {
                  setSavedForm(fields ? { fields, mode: view, selection, quote: quoteVersion, sessionId: creds.sessionId } : null);
                  setView("chat");
                }}
                onSubmittedApplication={handleApplicationSubmitted}
                onSubmittedCoverage={handleCoverageSubmitted}
              />
            </div>
          ) : (
            <>
              <div className="skynet-bot-messages" role="log" aria-label="Сообщения диалога" aria-live="polite" aria-relevant="additions">
                {messages.map((msg, index) => (
                  <div
                    key={msg.id}
                    className={`skynet-bot-msg skynet-bot-msg--${msg.role}`}
                  >
                    {msg.role === "assistant" ? (
                      <div className="skynet-bot-msg-row">
                        <span className="skynet-bot-msg-avatar">
                          <MascotBadgeIcon size={26} />
                        </span>
                        <div className="skynet-bot-bubble">{msg.content}</div>
                      </div>
                    ) : (
                      <div className="skynet-bot-bubble">{msg.content}</div>
                    )}
                    {msg.role === "assistant" && sessionState && (
                      <AssistantCards
                        cards={msg.cards ?? []}
                        sources={msg.sources}
                        state={sessionState}
                        busy={loading || index !== messages.length - 1}
                        onAction={(action) => void dispatchChat(undefined, action, false)}
                        onOpenOrderForm={() => void handleOpenOrderForm()}
                      />
                    )}
                    {msg.role === "assistant" && msg.actionRequired === "open_coverage_form" && index === messages.length - 1 && (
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
                    <MascotBadgeIcon size={22} animated />
                    <Loader2 size={15} className="skynet-bot-spin" aria-hidden="true" />
                    <span>{loadingLabel}</span>
                  </div>
                )}

                {error && (
                  <div className="skynet-bot-error" role="alert">
                    <span>{error.message}</span>
                    {(!creds || error.retryMessage || error.retryAction) && (
                      <button
                        type="button"
                        className="skynet-bot-mini-btn"
                        onClick={() => creds ? void dispatchChat(error.retryMessage, error.retryAction, false, error.delivery) : void initSession()}
                      >
                        Повторить
                      </button>
                    )}
                  </div>
                )}
                {degraded && !loading && <div className="skynet-bot-card-actions">
                  <button className="skynet-bot-mini-btn" onClick={() => void dispatchChat("Подобрать тариф")}>Подобрать тариф</button>
                  <button className="skynet-bot-mini-btn" onClick={() => void handleHandoff()}>Оператор</button>
                </div>}
                <div ref={listEndRef} />
              </div>

              {creds && <RouterPhoto key={creds.sessionId} onConfirm={(model) =>
                dispatchChat(model ? "Мой роутер — " + model : "Не знаю модель роутера")} />}
              <form className="skynet-bot-composer" onSubmit={handleSubmitText}>
                <input
                  ref={inputRef}
                  type="text"
                  maxLength={2000}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Адрес, тариф или роутер…"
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
