"use client";

import { useState, type FormEvent } from "react";
import { AlertTriangle, ArrowLeft, CheckCircle2, Loader2 } from "lucide-react";
import {
  ApiClientError,
  submitApplication,
  submitCoverageRequest,
  type StoredSessionCreds,
} from "./api";
import type {
  ApplicationRecord,
  ApplicationSnapshot,
  CoverageRequestRecord,
  SessionState,
} from "./types";

function newKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatRub(val: number | null | undefined): string {
  return typeof val === "number" ? `${val.toLocaleString("ru-RU")} ₽` : "не опубликовано";
}

export function OrderForm({
  mode,
  creds,
  state,
  snapshot,
  onBack,
  onSubmittedApplication,
  onSubmittedCoverage,
}: {
  mode: "application" | "coverage";
  creds: StoredSessionCreds;
  state: SessionState;
  snapshot: ApplicationSnapshot | null;
  onBack: () => void;
  onSubmittedApplication: (app: ApplicationRecord) => void;
  onSubmittedCoverage: (cov: CoverageRequestRecord) => void;
}) {
  const [idempotencyKey] = useState<string>(() => newKey());
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [addressOverride, setAddressOverride] = useState(
    state.resolvedAddress?.formattedAddress ?? ""
  );
  const [comment, setComment] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedApp, setSubmittedApp] = useState<ApplicationRecord | null>(null);
  const [submittedCov, setSubmittedCov] = useState<CoverageRequestRecord | null>(null);

  const coverageReason: "address_not_in_db" | "no_available_offers" | "unknown_coverage" =
    state.resolvedAddress?.status === "zone_only_unknown_house"
      ? "address_not_in_db"
      : "unknown_coverage";

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    if (customerName.trim().length < 2) {
      setError("Укажите ваше имя (минимум 2 символа).");
      return;
    }
    if (customerPhone.replace(/\D/g, "").length < 10) {
      setError("Введите корректный номер телефона (10–11 цифр).");
      return;
    }
    if (!confirmed) {
      setError("Подтвердите актуальность указанных условий перед отправкой.");
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "application") {
        const res = await submitApplication({
          creds,
          idempotencyKey,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          comment: comment.trim() || undefined,
        });
        setSubmittedApp(res.application);
        onSubmittedApplication(res.application);
      } else {
        const addr = addressOverride.trim();
        if (addr.length < 4) {
          setError("Укажите полный адрес для проверки технической возможности.");
          setSubmitting(false);
          return;
        }
        const res = await submitCoverageRequest({
          creds,
          idempotencyKey,
          addressId: state.resolvedAddress?.address?.id ?? null,
          addressText: addr,
          reason: coverageReason,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          comment: comment.trim() || undefined,
        });
        setSubmittedCov(res.coverageRequest);
        onSubmittedCoverage(res.coverageRequest);
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Не удалось отправить данные. Проверьте соединение и повторите."
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (submittedApp) {
    return (
      <div className="skynet-bot-form-result">
        <CheckCircle2 size={28} className="skynet-bot-ok-icon" aria-hidden="true" />
        <h3>Заявка сохранена</h3>
        <p>
          Номер обращения: <strong>{submittedApp.id}</strong> (статус:{" "}
          <code>{submittedApp.status}</code>)
        </p>
        <div className="skynet-bot-snapshot">
          <div><span>Адрес:</span> {submittedApp.address_text}</div>
          <div>
            <span>Тариф:</span> {submittedApp.snapshot.tariff.name} (до{" "}
            {submittedApp.snapshot.tariff.downloadMbps} Мбит/с)
          </div>
          {submittedApp.total_payment_rub !== null && (
            <div>
              <span>Оплата:</span> {formatRub(submittedApp.total_payment_rub)} за{" "}
              {submittedApp.period_days} дн.
            </div>
          )}
          <div><span>Контакт:</span> {submittedApp.customer_name}, {submittedApp.customer_phone}</div>
        </div>
        <button type="button" className="skynet-bot-btn skynet-bot-btn--primary" onClick={onBack}>
          Вернуться в диалог
        </button>
      </div>
    );
  }

  if (submittedCov) {
    return (
      <div className="skynet-bot-form-result">
        <CheckCircle2 size={28} className="skynet-bot-ok-icon" aria-hidden="true" />
        <h3>Запрос проверки отправлен</h3>
        <p>
          Номер обращения: <strong>{submittedCov.id}</strong> (статус:{" "}
          <code>{submittedCov.status}</code>)
        </p>
        <div className="skynet-bot-snapshot">
          <div><span>Адрес:</span> {submittedCov.address_text}</div>
          <div><span>Причина:</span> {submittedCov.reason}</div>
          <div><span>Контакт:</span> {submittedCov.customer_name}, {submittedCov.customer_phone}</div>
        </div>
        <button type="button" className="skynet-bot-btn skynet-bot-btn--primary" onClick={onBack}>
          Вернуться в диалог
        </button>
      </div>
    );
  }

  return (
    <form className="skynet-bot-form" onSubmit={handleSubmit} noValidate>
      <div className="skynet-bot-form-top">
        <button type="button" className="skynet-bot-link-btn" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          <span>Назад к чату</span>
        </button>
        <h3>
          {mode === "application"
            ? "Предзаполненная заявка на подключение"
            : "Запрос проверки технической возможности"}
        </h3>
      </div>

      {mode === "application" && snapshot ? (
        <div className="skynet-bot-snapshot" aria-label="Согласованные условия">
          <div>
            <span>Адрес:</span> {snapshot.address.text}
            {snapshot.address.technology ? ` (${snapshot.address.technology})` : ""}
          </div>
          <div>
            <span>Покрытие:</span> {snapshot.address.coverageStatus}
          </div>
          <div>
            <span>Тариф:</span> {snapshot.tariff.name} · до {snapshot.tariff.downloadMbps} Мбит/с
          </div>
          {snapshot.tariff.type === "standard" ? (
            <div>
              <span>Предоплата:</span> {formatRub(snapshot.tariff.paymentRub)} за{" "}
              {snapshot.tariff.periodDays} дн.
            </div>
          ) : (
            snapshot.tariff.promotion && (
              <div>
                <span>Акция:</span> {formatRub(snapshot.tariff.promotion.monthly_price_rub)}/мес,
                пополнение {formatRub(snapshot.tariff.promotion.activation_topup_rub)} (до{" "}
                {snapshot.tariff.promotion.connect_by})
              </div>
            )
          )}
          {snapshot.tariff.connectionFeeRub !== null && (
            <div>
              <span>Подключение дома:</span> {formatRub(snapshot.tariff.connectionFeeRub)}
            </div>
          )}
          <div>
            <span>Ваш роутер:</span>{" "}
            {snapshot.router.clientModel || "не указан"} ({snapshot.router.cableStatus})
            {snapshot.router.keepCurrentRouter ? " — оставляем текущий" : ""}
          </div>
          {snapshot.equipment.length > 0 && (
            <div>
              <span>Оборудование SkyNet:</span>{" "}
              {snapshot.equipment
                .map((e) => `${e.model} (${formatRub(e.priceRub)})`)
                .join(", ")}
            </div>
          )}
          {snapshot.tariff.unknownConditions.length > 0 && (
            <div className="skynet-bot-warning">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                Неподтверждённые условия: {snapshot.tariff.unknownConditions.join(" ")}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="skynet-bot-field">
          <label htmlFor="skynet-cov-address">Адрес для проверки</label>
          <input
            id="skynet-cov-address"
            type="text"
            value={addressOverride}
            onChange={(e) => setAddressOverride(e.target.value)}
            placeholder="Населённый пункт, улица, дом, корпус"
            required
          />
        </div>
      )}

      <div className="skynet-bot-field">
        <label htmlFor="skynet-order-name">Имя</label>
        <input
          id="skynet-order-name"
          type="text"
          value={customerName}
          onChange={(e) => setCustomerName(e.target.value)}
          placeholder="Как к вам обращаться"
          autoComplete="name"
          required
        />
      </div>

      <div className="skynet-bot-field">
        <label htmlFor="skynet-order-phone">Телефон</label>
        <input
          id="skynet-order-phone"
          type="tel"
          value={customerPhone}
          onChange={(e) => setCustomerPhone(e.target.value)}
          placeholder="+7 (921) 000-00-00"
          autoComplete="tel"
          required
        />
      </div>

      <div className="skynet-bot-field">
        <label htmlFor="skynet-order-comment">Комментарий (необязательно)</label>
        <textarea
          id="skynet-order-comment"
          rows={2}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="Удобное время звонка или уточнение по подъезду"
        />
      </div>

      <label className="skynet-bot-checkbox">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        <span>
          {mode === "application"
            ? "Подтверждаю адрес, выбранный тариф, период оплаты и решение по оборудованию"
            : "Подтверждаю адрес и согласие на проверку технической возможности"}
        </span>
      </label>

      {error && (
        <div className="skynet-bot-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="skynet-bot-btn skynet-bot-btn--primary skynet-bot-btn--full"
      >
        {submitting ? (
          <>
            <Loader2 size={15} className="skynet-bot-spin" aria-hidden="true" />
            <span>Отправляем…</span>
          </>
        ) : error ? (
          "Повторить отправку"
        ) : mode === "application" ? (
          "Подтвердить и отправить заявку"
        ) : (
          "Отправить запрос на проверку"
        )}
      </button>
    </form>
  );
}
