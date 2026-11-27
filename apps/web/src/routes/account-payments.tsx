import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createIdempotencyKey, isPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";
import { formatCredits } from "@tutti/shared/utils";
import {
  createPayment,
  readPayment,
  readPayments,
  type PaymentOrder,
  type PaymentAmount,
  type PaymentCreate,
} from "@tutti/api-client";
import {
  ActionFailureNotice,
  useUiText,
  type CreditTopUpOrder,
  type CreditTopUpProps,
} from "@tutti/ui";
import { nativeDesktop, openDesktopBrowser } from "../desktop.js";
import { apiOptions } from "./shared.js";
import { accountManagementKeys } from "./account-management.js";
import { actionFailureDetails } from "../action-errors.js";

export const accountPaymentKey = ["account-payments"] as const;
const transport = { baseUrl: apiOptions.relayBaseUrl, credentials: "include" as const };
function returnedOrder() {
  const values = new URLSearchParams(window.location.search).getAll("order");
  return values.length === 1 && isPrefixedId(values[0]!, ID_PREFIXES.paymentOrder)
    ? values[0]
    : null;
}
export function useAccountPayments(
  account: string | null,
  open: boolean,
): CreditTopUpProps & { refresh: () => void } {
  const t = useUiText(),
    client = useQueryClient();
  const [selection, setSelection] = useState<{ account: string | null; ref: string | null }>(
    () => ({ account, ref: returnedOrder() }),
  );
  const selectedRef = selection.account === account ? selection.ref : null;
  const [pending, setPending] = useState(false),
    [failure, setFailure] = useState<{ account: string; error: unknown } | null>(null);
  const [openedPayment, setOpenedPayment] = useState<{ account: string; ref: string } | null>(null),
    [checkingPayment, setCheckingPayment] = useState(false);
  const command = useRef<{ account: string; body: PaymentCreate } | null>(null),
    busy = useRef(false),
    opening = useRef(false),
    checking = useRef(false),
    currentAccount = useRef(account);
  currentAccount.current = account;
  // A return URL never creates or confirms a payment; it only selects an authenticated read.
  useEffect(() => {
    if (account && selection.account === null && selection.ref)
      setSelection({ account, ref: selection.ref });
  }, [account, selection]);
  const list = useQuery({
    queryKey: [...accountPaymentKey, account],
    queryFn: ({ signal }) => readPayments(transport, signal),
    enabled: !!account && open,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: 5000,
  });
  const selected = useQuery({
    queryKey: [...accountPaymentKey, account, selectedRef],
    queryFn: ({ signal }) => readPayment(transport, selectedRef!, signal),
    enabled: !!account && open && !!selectedRef,
    refetchOnWindowFocus: true,
    retry: false,
    refetchInterval: (q) => {
      const row = q.state.data;
      if (!row || !["creating", "pending", "crediting"].includes(row.status)) return false;
      const age = Date.now() - Date.parse(row.created_at);
      return age < 5 * 60_000 ? 5000 : age < 25 * 60_000 ? 15000 : 60000;
    },
    refetchIntervalInBackground: false,
  });
  const lastConfirmed = useRef<string | null>(null);
  useEffect(() => {
    if (
      !account ||
      !open ||
      selectedRef ||
      (selection.account === account && selection.ref !== null)
    )
      return;
    const pendingOrder = list.data?.orders.find((row) =>
      ["creating", "pending", "crediting"].includes(row.status),
    );
    if (pendingOrder) setSelection({ account, ref: pendingOrder.order_ref });
  }, [account, open, selectedRef, selection, list.data]);
  useEffect(() => {
    const row = selected.data;
    if (
      !open ||
      !account ||
      !row ||
      !["credited", "expired"].includes(row.status) ||
      lastConfirmed.current === `${account}/${row.order_ref}/${row.status}`
    )
      return;
    lastConfirmed.current = `${account}/${row.order_ref}/${row.status}`;
    if (row.status === "credited")
      void client.invalidateQueries({ queryKey: [...accountManagementKeys.usage, account] });
    void list.refetch();
  }, [account, open, selected.data, client, list.refetch]);
  async function choose(amount: PaymentAmount, retry = false) {
    if (!account || busy.current) return;
    busy.current = true;
    setPending(true);
    setFailure(null);
    if (
      !retry ||
      command.current?.account !== account ||
      command.current.body.amount_fen !== amount
    )
      command.current = {
        account,
        body: { request_ref: createIdempotencyKey(), amount_fen: amount },
      };
    const body = command.current.body;
    try {
      const row = await createPayment(transport, body);
      if (currentAccount.current !== account) return;
      client.setQueryData([...accountPaymentKey, account, row.order_ref], row);
      setSelection({ account, ref: row.order_ref });
      command.current = null;
      await list.refetch();
    } catch (error) {
      if (currentAccount.current === account) setFailure({ account, error });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  function map(row: PaymentOrder): CreditTopUpOrder {
    let url: string | null = null;
    if (row.payment_url) {
      try {
        const u = new URL(row.payment_url);
        if (
          u.origin === "https://openapi.alipay.com" &&
          u.pathname === "/gateway.do" &&
          !u.username &&
          !u.password &&
          !u.hash
        )
          url = row.payment_url;
      } catch {
        /* Never navigate to a malformed remote URL. */
      }
    }
    return {
      ref: row.order_ref,
      amount: `¥${row.amount_fen === 10 ? "0.10" : row.amount_fen / 100}`,
      credits: formatCredits(row.microcredits, t.locale),
      status: row.status,
      date: new Date(row.created_at).toLocaleString(t.locale, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
      expiresAt: Date.parse(row.expires_at),
      paymentUrl: url,
    };
  }
  const error = failure?.account === account ? failure.error : (selected.error ?? list.error);
  const retryBody = command.current?.account === account ? command.current.body : null;
  function markPaymentOpened() {
    if (account && selectedRef) {
      setOpenedPayment({ account, ref: selectedRef });
      setFailure(null);
    }
  }
  return {
    refresh: () => {
      void list.refetch();
      if (selectedRef) void selected.refetch();
    },
    enabled: list.data?.enabled ?? false,
    loading: list.isLoading,
    pending,
    paymentOpened: openedPayment?.account === account && openedPayment?.ref === selectedRef,
    checkingPayment,
    onPaymentOpened: markPaymentOpened,
    onCheckPayment: () => {
      if (!account || !selectedRef || checking.current) return;
      checking.current = true;
      setCheckingPayment(true);
      // This is only a read. The server receipt remains the payment authority.
      void selected.refetch().finally(() => {
        checking.current = false;
        setCheckingPayment(false);
      });
    },
    offers: (list.data?.offers ?? []).map((o) => ({
      amountFen: o.amount_fen,
      amount: `¥${o.amount_fen === 10 ? "0.10" : o.amount_fen / 100}`,
      credits: formatCredits(o.microcredits, t.locale),
    })),
    orders: list.error ? [] : (list.data?.orders ?? []).map(map),
    selected:
      selected.error || (failure?.account === account && retryBody)
        ? null
        : selected.data
          ? map(selected.data)
          : null,
    more: list.data?.has_more ?? false,
    clockOffset: list.data ? Date.parse(list.data.server_time) - list.dataUpdatedAt : 0,
    error: error ? <ActionFailureNotice {...actionFailureDetails(error, "payment")} /> : undefined,
    onChoose: (amount) => void choose(amount as PaymentAmount),
    onSelect: (ref) => {
      setSelection({ account, ref });
      setFailure(null);
    },
    // Existing macOS bridges cap messages at 8 KiB; longer signed links use the
    // trusted target=_blank handoff already owned by WKWebView's UI delegate.
    ...(nativeDesktop() &&
    new TextEncoder().encode(selected.data?.payment_url ?? "").byteLength <= 8192
      ? {
          onOpenPayment: (url: string) => {
            if (opening.current) return;
            opening.current = true;
            markPaymentOpened();
            void openDesktopBrowser(url)
              .catch((error) => {
                if (account && currentAccount.current === account) {
                  setFailure({ account, error });
                  setOpenedPayment((value) =>
                    value?.account === account && value.ref === selectedRef ? null : value,
                  );
                }
              })
              .finally(() => {
                opening.current = false;
              });
          },
        }
      : {}),
    ...(failure && retryBody ? { onRetry: () => void choose(retryBody.amount_fen, true) } : {}),
  };
}
