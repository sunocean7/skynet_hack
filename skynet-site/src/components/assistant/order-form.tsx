"use client";

import { normalizePhone } from "../../../../shared/contact-phone";
import { checkoutKey } from "../../../../shared/checkout-key";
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
  CoverageStatus,
  CoverageRequestRecord,
  SessionState,
} from "./types";

const coverageLabel: Record<CoverageStatus, string> = {
  demo_confirmed: "Подключение доступно",
  unknown: "Требуется проверка",
  unavailable: "Подключение недоступно",
};

function formatRub(val: number | null | undefined): string {
  return typeof val === "number" ? `${val.toLocaleString("ru-RU")} ₽` : "не опубликовано";
}

export type OrderFormDraft = { customerName: string; customerPhone: string; addressOverride: string };

export function OrderForm({
  mode,
  creds,
  state,
  coverageAddress,
  draft,
  snapshot,
  quoteVersion,
  refreshQuote,
  onBack,
  onSubmittedApplication,
  onSubmittedCoverage,
}: {
  mode: "application" | "coverage";
  creds: StoredSessionCreds;
  state: SessionState;
  coverageAddress?: string;
  draft?: OrderFormDraft;
  snapshot: ApplicationSnapshot | null;
  quoteVersion: string | null;
  refreshQuote: () => Promise<boolean>;
  onBack: (draft?: OrderFormDraft) => void;
  onSubmittedApplication: (app: ApplicationRecord) => void;
  onSubmittedCoverage: (cov: CoverageRequestRecord) => void;
}) {
  const [customerName, setCustomerName] = useState(draft?.customerName ?? "");
  const [customerPhone, setCustomerPhone] = useState(draft?.customerPhone ?? "");
  const [addressOverride, setAddressOverride] = useState(
    draft?.addressOverride ?? coverageAddress ?? state.resolvedAddress?.formattedAddress ?? ""
  );
  const [stale, setStale] = useState(false);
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
    const normalizedPhone = normalizePhone(customerPhone);
    if (!normalizedPhone) {
      setError("Проверьте номер телефона. Например, +7 (000) 123-45-67.");
      return;
    }
    if (!confirmed) {
      setError("Подтвердите актуальность указанных условий перед отправкой.");
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "application") {
        if (!quoteVersion) throw new Error("Расчёт устарел");
        const res = await submitApplication({
          quoteVersion,
          creds,
          idempotencyKey: await checkoutKey(creds.sessionToken, mode, quoteVersion, customerName, normalizedPhone),
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          consent: confirmed,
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
          idempotencyKey: await checkoutKey(creds.sessionToken, mode, addr, customerName, normalizedPhone),
          addressId: state.resolvedAddress?.address?.id ?? null,
          addressText: addr,
          originalAddressText: coverageAddress ?? state.resolvedAddress?.formattedAddress,
          reason: coverageReason,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          consent: confirmed,
        });
        setSubmittedCov(res.coverageRequest);
        onSubmittedCoverage(res.coverageRequest);
      }
      setCustomerName("");
      setCustomerPhone("");
      setAddressOverride("");
      setConfirmed(false);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "quote_changed" && mode === "application") {
        setStale(true);
        setConfirmed(false);
      }
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Не удалось отправить данные. Проверьте соединение и повторите."
      );
    } finally {
      setSubmitting(false);
    }
  }

  const receipt = submittedApp ?? submittedCov;
  if (receipt) {
    return (
      <div className="skynet-bot-form-result" role="status">
        <CheckCircle2 size={28} className="skynet-bot-ok-icon" aria-hidden="true" />
        <h3>{submittedApp ? "Заявка сохранена" : "Запрос проверки сохранён"}</h3>
        <p>Номер обращения <strong>{receipt.id}</strong></p>
        <button type="button" className="skynet-bot-btn skynet-bot-btn--primary" onClick={() => onBack()}>
          Вернуться в диалог
        </button>
      </div>
    );
  }

  return (
    <form className="skynet-bot-form" onSubmit={handleSubmit} noValidate>
      <div className="skynet-bot-form-top">
        <button type="button" className="skynet-bot-link-btn" disabled={submitting}
          onClick={() => onBack({ customerName, customerPhone, addressOverride })}>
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
            <span>Покрытие:</span> {coverageLabel[snapshot.address.coverageStatus]}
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
            {snapshot.router.customerProvidesLater ? "подключу свой позже" : snapshot.router.clientModel || "не указан"}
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
          <div><strong>{snapshot.tariff.connectionFeeRub == null ? "Сумма выбранных услуг" : "К оплате при подключении"} · {formatRub(snapshot.totalDueNowRub)}</strong></div>
          {snapshot.tariff.connectionFeeRub == null && <div>Отдельная стоимость подключения в справочнике не указана.</div>}
          {snapshot.totalEquipmentMonthlyRub > 0 && <div>Аренда оборудования · {formatRub(snapshot.totalEquipmentMonthlyRub)}/мес</div>}
          {snapshot.tariff.promotion?.after_promo_price_rub != null && (
            <div>После акции · {formatRub(snapshot.tariff.promotion.after_promo_price_rub)}/мес</div>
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
            disabled={submitting}
            onChange={(e) => {
              setAddressOverride(e.target.value);
              setConfirmed(false);
            }}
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
          disabled={submitting}
          onChange={(e) => setCustomerName(e.target.value)}
          placeholder="Как к вам обращаться"
          autoComplete="off" maxLength={80}
          required
        />
      </div>

      <div className="skynet-bot-field">
        <label htmlFor="skynet-order-phone">Телефон</label>
        <input
          id="skynet-order-phone"
          type="tel"
          value={customerPhone}
          disabled={submitting}
          onChange={(e) => setCustomerPhone(e.target.value)}
          placeholder="+7 (000) 123-45-67"
          autoComplete="off" maxLength={24}
          required
        />
      </div>

      <label className="skynet-bot-checkbox">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={submitting}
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

      {stale && (
        <button type="button" className="skynet-bot-btn" onClick={async () => {
          if (await refreshQuote()) {
            setStale(false);
            setConfirmed(false);
            setError(null);
          }
        }}>Посмотреть актуальные условия</button>
      )}
      <button
        type="submit"
        disabled={submitting || stale || !confirmed}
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
