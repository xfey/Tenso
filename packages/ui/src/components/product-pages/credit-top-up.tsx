import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, LoaderCircle } from "lucide-react";
import { useUiText } from "../failure-notice.js";
import { ActionButton, QuietButton, TextButton } from "../button.js";
import { ProductDisclosure } from "./index.js";

export type CreditTopUpOrder = {
  ref: string;
  amount: string;
  credits: string;
  status: "creating" | "pending" | "expired" | "crediting" | "credited" | "review" | "unavailable";
  date: string;
  expiresAt: number;
  paymentUrl: string | null;
};
export type CreditTopUpProps = {
  showHistory?: boolean;
  enabled: boolean;
  loading: boolean;
  pending: boolean;
  paymentOpened: boolean;
  checkingPayment: boolean;
  offers: readonly { amountFen: number; amount: string; credits: string }[];
  orders: readonly CreditTopUpOrder[];
  selected: CreditTopUpOrder | null;
  more: boolean;
  error?: ReactNode;
  clockOffset: number;
  onChoose: (amountFen: number) => void;
  onSelect: (ref: string) => void;
  onPaymentOpened: () => void;
  onCheckPayment: () => void;
  onOpenPayment?: (url: string) => void;
  onRetry?: () => void;
};
export function CreditTopUp(props: CreditTopUpProps) {
  const t = useUiText(),
    [clock, setClock] = useState(Date.now());
  const order = props.pending ? null : props.selected;
  useEffect(() => {
    if (order?.status !== "pending") return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [order?.ref, order?.status]);
  const seconds = order
    ? Math.max(0, Math.min(1200, Math.ceil((order.expiresAt - clock - props.clockOffset) / 1000)))
    : 0;
  const status = order?.status === "pending" && seconds === 0 ? "expired" : order?.status;
  const label = (state: CreditTopUpOrder["status"]) =>
    t(
      {
        creating: "Preparing payment…",
        pending: "Awaiting payment",
        expired: "Payment link expired",
        crediting: "Paid · Adding Credits",
        credited: "Credits added",
        review: "Payment needs review",
        unavailable: "Top-up unavailable",
      }[state],
    );
  return (
    <section className="credit-top-up" aria-label={t("Top up")}>
      {props.enabled ? (
        <div className="credit-top-up-options" aria-label={t("Top-up amount")}>
          {props.offers.map((offer) => (
            <button
              className="credit-top-up-option"
              key={offer.amountFen}
              type="button"
              disabled={props.pending}
              aria-pressed={!!order && order.status !== "credited" && order.amount === offer.amount}
              onClick={() => props.onChoose(offer.amountFen)}
            >
              <span>{offer.amount}</span>
              <small>{offer.credits} Credits</small>
            </button>
          ))}
        </div>
      ) : props.loading ? (
        <span className="credit-top-up-muted">{t("Loading…")}</span>
      ) : (
        <span className="credit-top-up-muted">{t("Top-ups will be available soon")}</span>
      )}
      {props.error}
      {props.pending ? (
        <div className="credit-top-up-status-line" role="status">
          <LoaderCircle className="credit-top-up-spinner" aria-hidden="true" />
          {t("Preparing payment…")}
        </div>
      ) : null}
      {props.onRetry ? (
        <QuietButton type="button" disabled={props.pending} onClick={props.onRetry}>
          {t("Try again")}
        </QuietButton>
      ) : null}
      {order && status ? (
        <div className="credit-top-up-status" role="status">
          <div className="credit-top-up-status-line">
            {status === "creating" || status === "crediting" ? (
              <LoaderCircle className="credit-top-up-spinner" aria-hidden="true" />
            ) : status === "credited" ? (
              <Check aria-hidden="true" />
            ) : null}
            <span>{label(status)}</span>
            <span className="credit-top-up-muted">
              {status === "pending"
                ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
                : order.amount}
            </span>
          </div>
          {status === "pending" && order.paymentUrl ? (
            <div className="credit-top-up-actions">
              {props.paymentOpened ? (
                <ActionButton
                  className="credit-top-up-pay"
                  type="button"
                  disabled={props.checkingPayment}
                  onClick={props.onCheckPayment}
                >
                  {props.checkingPayment ? (
                    <LoaderCircle className="credit-top-up-spinner" aria-hidden="true" />
                  ) : null}
                  {t(props.checkingPayment ? "Checking payment…" : "I've paid")}
                </ActionButton>
              ) : null}
              {props.onOpenPayment ? (
                props.paymentOpened ? (
                  <TextButton onClick={() => props.onOpenPayment?.(order.paymentUrl!)}>
                    {t("Reopen payment page")}
                  </TextButton>
                ) : (
                  <ActionButton
                    className="credit-top-up-pay"
                    type="button"
                    onClick={() => props.onOpenPayment?.(order.paymentUrl!)}
                  >
                    {t("Pay with Alipay")}
                    <ArrowUpRight aria-hidden="true" />
                  </ActionButton>
                )
              ) : props.paymentOpened ? (
                <TextButton asChild>
                  <a
                    href={order.paymentUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={props.onPaymentOpened}
                  >
                    {t("Reopen payment page")}
                  </a>
                </TextButton>
              ) : (
                <a
                  className="credit-top-up-pay"
                  href={order.paymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={props.onPaymentOpened}
                >
                  {t("Pay with Alipay")}
                  <ArrowUpRight aria-hidden="true" />
                </a>
              )}
            </div>
          ) : null}
          {status === "crediting" ? (
            <small>{t("Your payment was received. No need to pay again.")}</small>
          ) : null}
          {status === "review" ? (
            <small>{t("We are checking this order. If you paid, do not pay again.")}</small>
          ) : null}
          {status === "unavailable" ? (
            <small>{t("This account cannot be topped up yet. Contact support.")}</small>
          ) : null}
        </div>
      ) : null}
      {props.showHistory !== false && props.orders.length ? (
        <ProductDisclosure title={t("Top-up history")}>
          <div className="credit-top-up-history">
            {props.orders.map((row) => (
              <button
                type="button"
                key={row.ref}
                onClick={() => props.onSelect(row.ref)}
                className="credit-top-up-history-row"
                aria-pressed={row.ref === order?.ref}
              >
                <span>
                  {row.amount}
                  <small>{row.date}</small>
                </span>
                <span>
                  {label(row.status)}
                  <small>{row.credits} Credits</small>
                </span>
              </button>
            ))}
          </div>
          {props.more ? <small>{t("Latest 50 orders")}</small> : null}
        </ProductDisclosure>
      ) : null}
    </section>
  );
}
