"use client";

import { AlertTriangle, CheckCircle2, FileText, Router, ShieldAlert, Wifi } from "lucide-react";
import { officialPages } from "./official-pages";
import type {
  ChatCard,
  ChatClientAction,
  ChatSourceRef,
  PeriodDays,
  SessionState,
} from "./types";

const PERIODS: PeriodDays[] = [30, 90, 180, 365];

function formatMoney(value: number | null | undefined): string {
  if (typeof value !== "number") return "не опубликовано";
  return `${value.toLocaleString("ru-RU")} ₽`;
}

export function AssistantCards({
  cards,
  sources = [],
  state,
  busy,
  onAction,
  onOpenOrderForm,
}: {
  cards: ChatCard[];
  sources?: ChatSourceRef[];
  state: SessionState;
  busy: boolean;
  onAction: (action: ChatClientAction) => void;
  onOpenOrderForm: () => void;
}) {
  if (cards.length === 0 && sources.length === 0) {
    return null;
  }
  const pages = officialPages(cards, sources);

  return (
    <div className="skynet-bot-cards">
      {cards.map((card, index) => {
        if (card.type === "tariff") {
          const isSelected = state.selectedTariffId === card.tariffId;
          return (
            <article
              key={`tariff-${card.tariffId}-${index}`}
              className={`skynet-bot-card ${isSelected ? "skynet-bot-card--selected" : ""}`}
            >
              <div className="skynet-bot-card-head">
                <div>
                  <div className="skynet-bot-card-title-row">
                    <strong>{card.name}</strong>
                    {card.recommended && (
                      <span className="skynet-bot-badge skynet-bot-badge--green">Рекомендуем</span>
                    )}
                    {card.tariffType === "promo" && (
                      <span className="skynet-bot-badge skynet-bot-badge--amber">Акция</span>
                    )}
                  </div>
                  <div className="skynet-bot-card-sub">
                    до {card.downloadMbps} Мбит/с
                    {card.technology ? ` · ${card.technology}` : " · технология уточняется"}
                  </div>
                </div>
                <div className="skynet-bot-card-price">
                  {card.tariffType === "promo" && card.promotion ? (
                    <>
                      <strong>{formatMoney(card.promotion.monthly_price_rub)}</strong>
                      <small>/мес (промо)</small>
                    </>
                  ) : (
                    <>
                      <strong>{formatMoney(card.paymentRub)}</strong>
                      <small>за {card.periodDays} дн.</small>
                    </>
                  )}
                </div>
              </div>

              {card.tariffType === "standard" && card.status === "published" && (
                <div className="skynet-bot-periods" role="group" aria-label="Период оплаты">
                  {PERIODS.map((p) => {
                    const key = `days_${p}` as keyof typeof card.paymentsRub;
                    const price = card.paymentsRub[key];
                    if (price === null) return null;
                    const active = card.periodDays === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        disabled={busy || !card.isAvailableForAddress}
                        className={`skynet-bot-period-btn ${active ? "is-active" : ""}`}
                        onClick={() => onAction({ type: "select_tariff", tariffId: card.tariffId, periodDays: p })}
                      >
                        {p} дн · {formatMoney(price)}
                      </button>
                    );
                  })}
                </div>
              )}

              {card.advertisedFromMonthlyRub !== null && (
                <div className="skynet-bot-meta-line">
                  Витринная цена «от»: {formatMoney(card.advertisedFromMonthlyRub)}/мес (при оплате за 365 дн.)
                </div>
              )}

              {card.tariffType === "promo" && card.promotion && (
                <div className="skynet-bot-meta-line">
                  Пополнение для активации: {formatMoney(card.promotion.activation_topup_rub)} ·
                  Подключить до {card.promotion.connect_by}
                  {card.promotion.after_promo_price_rub != null && <> · После акции {formatMoney(card.promotion.after_promo_price_rub)}/мес</>}
                </div>
              )}

              {card.connectionFeeRub !== null && (
                <div className="skynet-bot-meta-line">
                  Разовое подключение частного дома: {formatMoney(card.connectionFeeRub)} (отдельно)
                </div>
              )}

              <div className="skynet-bot-tags">
                {card.tv && <span>ТВ включено</span>}
                {card.ivi && <span>Иви</span>}
                {card.externalIp && <span>Внешний IP</span>}
              </div>

              {!card.isAvailableForAddress && (
                <div className="skynet-bot-warning">
                  <ShieldAlert size={14} aria-hidden="true" />
                  <span>{card.availabilityReason}</span>
                </div>
              )}

              {card.unknownConditions.length > 0 && (
                <ul className="skynet-bot-unknown-list">
                  {card.unknownConditions.map((u) => (
                    <li key={u}>
                      <AlertTriangle size={13} aria-hidden="true" />
                      <span>{u}</span>
                    </li>
                  ))}
                </ul>
              )}

              {card.isAvailableForAddress && card.status === "published" && (
                <div className="skynet-bot-card-actions">
                  <button
                    type="button"
                    disabled={busy}
                    className="skynet-bot-btn skynet-bot-btn--primary"
                    onClick={() =>
                      onAction({
                        type: "select_tariff",
                        tariffId: card.tariffId,
                        periodDays: card.periodDays,
                      })
                    }
                  >
                    {isSelected ? "Выбрано ✓" : "Выбрать этот тариф"}
                  </button>
                </div>
              )}
            </article>
          );
        }

        if (card.type === "router_check") {
          const badgeClass =
            card.status === "compatible"
              ? "skynet-bot-badge--green"
              : card.status === "limited"
                ? "skynet-bot-badge--red"
                : "skynet-bot-badge--amber";
          const statusLabel =
            card.status === "compatible"
              ? "Подходит по портам"
              : card.status === "limited"
                ? `Ограничение ${card.cableLimitMbps ?? ""} Мбит/с`
                : "Не подтверждено";

          return (
            <article key={`router-check-${index}`} className="skynet-bot-card">
              <div className="skynet-bot-card-head">
                <div className="skynet-bot-card-title-row">
                  <Router size={16} aria-hidden="true" />
                  <strong>{card.routerModel || "Роутер не определён"}</strong>
                  {card.hardwareRevision && <small>rev. {card.hardwareRevision}</small>}
                </div>
                <span className={`skynet-bot-badge ${badgeClass}`}>{statusLabel}</span>
              </div>

              <p className="skynet-bot-card-copy">{card.explanation}</p>

              {card.comparisonRows && card.comparisonRows.length > 0 && (
                <div className="skynet-bot-compare-table" role="table" aria-label="Сравнение характеристик роутера">
                  <div className="skynet-bot-compare-head" role="row">
                    <span role="columnheader">Параметр</span>
                    <span role="columnheader">Нужно под тариф</span>
                    <span role="columnheader">Ваш роутер</span>
                  </div>
                  {card.comparisonRows.map((row) => (
                    <div key={row.label} className="skynet-bot-compare-row" role="row">
                      <span role="cell">{row.label}</span>
                      <span role="cell">{row.required}</span>
                      <span
                        role="cell"
                        className={`skynet-bot-compare-val skynet-bot-compare-val--${row.match}`}
                      >
                        {row.current}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {card.requiredSpecs && (
                <div className="skynet-bot-meta-line">{card.requiredSpecs.notes}</div>
              )}

              <div className="skynet-bot-tags">
                <span>
                  Кабель:{" "}
                  {card.cableStatus === "ok"
                    ? "OK"
                    : card.cableStatus === "limited"
                      ? `до ${card.cableLimitMbps} Мбит/с`
                      : "не подтверждено"}
                </span>
                <span>
                  <Wifi size={12} aria-hidden="true" />{" "}
                  {card.wifiStandard ? `${card.wifiStandard} (зависит от условий)` : "Wi-Fi не подтверждён"}
                </span>
              </div>

              <div className="skynet-bot-card-actions">
                <button
                  type="button"
                  disabled={busy || !state.selectedTariffId}
                  className={`skynet-bot-btn ${
                    state.keepCurrentRouter ? "skynet-bot-btn--primary" : "skynet-bot-btn--secondary"
                  }`}
                  onClick={() => onAction({ type: state.clientRouter?.no_router ? "provide_router_later" : "keep_current_router" })}
                >
                  {state.clientRouter?.no_router
                    ? state.clientRouter.skipped ? "Подключу свой позже ✓" : "Подключу свой позже"
                    : state.keepCurrentRouter
                    ? "Выбран текущий роутер ✓"
                    : "Оставить мой текущий роутер"}
                </button>
              </div>

              {card.requiresOnt && (
                <div className="skynet-bot-ont-box">
                  <div className="skynet-bot-meta-line">
                    Для линии PON нужен оптический терминал ONT (Eltex NTU-1L: 1800 ₽ покупка или 100 ₽/мес):
                  </div>
                  <div className="skynet-bot-periods">
                    <button
                      type="button"
                      disabled={busy || !state.selectedTariffId}
                      className={`skynet-bot-period-btn ${state.ontMode === "buy" ? "is-active" : ""}`}
                      onClick={() => onAction({ type: "set_ont_mode", ontMode: "buy" })}
                    >
                      Купить ONT · 1800 ₽
                    </button>
                    <button
                      type="button"
                      disabled={busy || !state.selectedTariffId}
                      className={`skynet-bot-period-btn ${state.ontMode === "rent" ? "is-active" : ""}`}
                      onClick={() => onAction({ type: "set_ont_mode", ontMode: "rent" })}
                    >
                      Аренда · 100 ₽/мес
                    </button>
                    <button
                      type="button"
                      disabled={busy || !state.selectedTariffId}
                      className={`skynet-bot-period-btn ${state.ontMode === "client_has_ont" ? "is-active" : ""}`}
                      onClick={() => onAction({ type: "set_ont_mode", ontMode: "client_has_ont" })}
                    >
                      ONT уже есть
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        }

        if (card.type === "router_offer") {
          const added = state.selectedEquipmentIds.includes(card.routerId);
          return (
            <article
              key={`router-offer-${card.routerId}-${index}`}
              className={`skynet-bot-card ${added ? "skynet-bot-card--selected" : ""}`}
            >
              <div className="skynet-bot-card-head">
                <div>
                  <strong>{card.model}</strong>
                  <div className="skynet-bot-card-sub">
                    WAN {card.wanPortMbps ?? "?"} / LAN {card.maxLanPortMbps ?? "?"} Мбит/с
                    {card.wifiStandard ? ` · ${card.wifiStandard}` : ""}
                  </div>
                </div>
                <div className="skynet-bot-card-price">
                  <strong>{formatMoney(card.offer?.price_rub)}</strong>
                </div>
              </div>
              <div className="skynet-bot-card-actions">
                <button
                  type="button"
                  disabled={busy || !state.selectedTariffId}
                  className="skynet-bot-btn skynet-bot-btn--secondary"
                  onClick={() =>
                    onAction({ type: "toggle_equipment", equipmentId: card.routerId, selected: !added })
                  }
                >
                  {!state.selectedTariffId ? "Сначала выберите тариф" : added ? "Убрать из комплекта ✓" : "Добавить роутер к заявке"}
                </button>
              </div>
            </article>
          );
        }

        if (card.type === "application_summary") {
          return (
            <article key={`summary-${index}`} className="skynet-bot-card skynet-bot-card--summary">
              <div className="skynet-bot-card-head">
                <div className="skynet-bot-card-title-row">
                  <CheckCircle2 size={16} aria-hidden="true" />
                  <strong>Сводка условий для заявки</strong>
                </div>
              </div>
              {card.snapshot && (
                <div className="skynet-bot-summary-grid">
                  <div>
                    <span>Адрес:</span> {card.snapshot.address.text}
                  </div>
                  <div>
                    <span>Тариф:</span> {card.snapshot.tariff.name} (до{" "}
                    {card.snapshot.tariff.downloadMbps} Мбит/с)
                  </div>
                  {card.snapshot.tariff.paymentRub !== null && (
                    <div>
                      <span>Оплата:</span> {formatMoney(card.snapshot.tariff.paymentRub)} за{" "}
                      {card.snapshot.tariff.periodDays} дн.
                    </div>
                  )}
                  <div><strong>{card.snapshot.tariff.connectionFeeRub == null ? "Сумма выбранных услуг" : "К оплате при подключении"} · {formatMoney(card.snapshot.totalDueNowRub)}</strong></div>
                  {card.snapshot.equipment.length > 0 && (
                    <div>
                      <span>Оборудование:</span>{" "}
                      {card.snapshot.equipment.map((e) => e.model).join(", ")}
                    </div>
                  )}
                </div>
              )}
              {card.warnings.length > 0 && (
                <ul className="skynet-bot-unknown-list">
                  {card.warnings.map((w) => (
                    <li key={w}>
                      <AlertTriangle size={13} aria-hidden="true" />
                      <span>{w}</span>
                    </li>
                  ))}
                </ul>
              )}
              {card.ready && (
                <div className="skynet-bot-card-actions">
                  <button
                    type="button"
                    className="skynet-bot-btn skynet-bot-btn--primary"
                    disabled={busy}
                    onClick={onOpenOrderForm}
                  >
                    Открыть форму заявки
                  </button>
                </div>
              )}
            </article>
          );
        }

        return null;
      })}

      {(pages.length > 0 || sources.length > 0) && (
        <details className="skynet-bot-sources">
          <summary>
            <FileText size={13} aria-hidden="true" />
            <span>Источники</span>
          </summary>
          <ul>
            {pages.map(page => (
              <li key={page.path}>
                <a href={`https://skynet.ru${page.path}`} target="_blank" rel="noreferrer">
                  {page.label} на сайте SkyNet
                </a>
              </li>
            ))}
            {sources.map((src) => (
              <li key={src.id}>
                {src.headings.join(" → ")} · <code>{src.path}</code> ·{" "}
                {src.line_start === src.line_end ? `строка ${src.line_start}` : `строки ${src.line_start}–${src.line_end}`}
                {" "}· срез {src.snapshot_date}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
