"use client";

import { ArrowDown, Clock, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type CSSProperties } from "react";
import { toast } from "sonner";
import { getQuote, sendMoney } from "@/app/actions";
import { Avatar } from "@/components/person";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { CORRIDORS, type CorridorId } from "@/lib/corridors";
import { formatAmount, parseAmount, toDecimal } from "@/lib/money";
import { countdown, formatRate, isExpired, secondsLeft } from "@/lib/quote";

export interface RecipientOption {
  id: string;
  name: string;
  corridor: CorridorId;
  summary: string;
}
export interface AccountOption {
  id: string;
  name: string;
  currency: string;
  availableMinor: number;
}
interface Quote {
  id: string;
  rate: number;
  amountFrom: number;
  amountTo: number;
  from: string;
  to: string;
  expiresAt: number;
}

/** Wait this long after the last keystroke before asking for a price. */
const TYPING_PAUSE = 600;
const CHIPS = [25, 50, 100, 250];
const eyebrow = "text-[0.72rem] font-bold tracking-[0.12em] uppercase";

export function SendForm({ recipients, accounts, initial }: { recipients: RecipientOption[]; accounts: AccountOption[]; initial?: { recipientId?: string; amount?: string } }) {
  const router = useRouter();
  const [sending, start] = useTransition();
  const [recipientId, setRecipientId] = useState(initial?.recipientId ?? recipients[0]?.id ?? "");
  const recipient = recipients.find((r) => r.id === recipientId);
  const corridor = recipient ? CORRIDORS[recipient.corridor] : undefined;
  const to = corridor?.currency ?? "";
  // An account in the recipient's own currency can't fund a conversion, so it isn't offered.
  const usable = accounts.filter((a) => a.currency !== to);
  const [fromId, setFromId] = useState("");
  const from = usable.find((a) => a.id === fromId) ?? usable.find((a) => a.availableMinor > 0) ?? usable[0];
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const minor = parseAmount(amount);

  // A price belongs to exactly one set of inputs. Anything fetched for other inputs is ignored.
  const [round, setRound] = useState(0);
  const key = minor && from ? `${recipientId}|${from.id}|${minor}|${round}` : "";
  const [result, setResult] = useState<{ key: string; quote?: Quote; error?: string }>({ key: "" });
  const quote = result.key === key ? result.quote : undefined;
  const quoteError = result.key === key ? result.error : undefined;
  const loading = Boolean(key) && !quote && !quoteError;

  useEffect(() => {
    if (!key) return;
    let current = true;
    const [rid, aid, units] = key.split("|");
    const timer = setTimeout(async () => {
      // The call itself throws when the connection drops or the app was updated under an open tab.
      const r = await getQuote({ recipientId: rid, fromId: aid, amount: toDecimal(Number(units)) }).catch(() => ({ ok: false as const, error: "Couldn't get a price. Reload the page if this keeps happening." }));
      if (current) setResult(r.ok ? { key, quote: r.quote } : { key, error: r.error });
    }, TYPING_PAUSE);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);

  const [now, setNow] = useState(() => Date.now());
  const [heldFor, setHeldFor] = useState(1);
  useEffect(() => {
    if (!quote) return;
    const first = Date.now();
    const tick = () => setNow(Date.now());
    const kick = setTimeout(() => {
      setHeldFor(Math.max(1, secondsLeft(quote.expiresAt, first)));
      tick();
    });
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(kick);
      clearInterval(timer);
    };
  }, [quote]);

  if (!recipient || !corridor) return null;
  if (!from) return <p className="text-sm text-muted-foreground">You need a fiat account that isn&apos;t in {to} to send from. Create one in your sandbox dashboard.</p>;

  const firstName = recipient.name.split(" ")[0];
  const left = quote ? secondsLeft(quote.expiresAt, now) : 0;
  const expired = quote !== undefined && isExpired(quote.expiresAt, now);
  const short = minor !== null && minor > from.availableMinor;
  const invalid = amount !== "" && !minor;
  const canSend = Boolean(quote) && !expired && !short;
  const funded = usable.filter((a) => a.availableMinor > 0);
  const empty = usable.filter((a) => a.availableMinor <= 0);
  const option = (a: AccountOption) => <option key={a.id} value={a.id}>{a.name} · {formatAmount(a.availableMinor, a.currency)}</option>;

  return (
    <form
      style={{ "--c": corridor.color } as CSSProperties}
      className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start"
      onSubmit={(e) => {
        e.preventDefault();
        if (expired) return setRound((n) => n + 1);
        if (!canSend || !quote) return;
        start(async () => {
          // A failed send keeps this price on screen: the transfer reference comes from it, so pressing again can't pay twice.
          const r = await sendMoney({ quoteId: quote.id, recipientId, fromId: from.id }).catch(() => null);
          if (!r) return void toast.error("We couldn't confirm that. Check Activity, then press send again: the same price can't pay twice.");
          if (!r.ok) {
            toast.error(r.error);
            if (r.code?.startsWith("error_fx_quote_")) setRound((n) => n + 1);
            return;
          }
          router.push(`/activity/${r.transferId}`);
        });
      }}
    >
      <fieldset disabled={sending} className="min-w-0 space-y-6">
        <fieldset className="min-w-0">
          <legend className={`mb-3 text-muted-foreground ${eyebrow}`}>Send to</legend>
          <div className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pt-1 pb-2">
            {recipients.map((r) => {
              const c = CORRIDORS[r.corridor];
              return (
                <label
                  key={r.id}
                  style={{ "--c": c.color } as CSSProperties}
                  className="flex w-60 shrink-0 cursor-pointer snap-start items-center gap-3 rounded-2xl border bg-card p-3 transition-colors has-[:checked]:border-c has-[:checked]:bg-c/10 has-[:checked]:ring-2 has-[:checked]:ring-c/30 has-[:focus-visible]:ring-3"
                >
                  <input type="radio" name="recipient" className="sr-only" value={r.id} checked={r.id === recipientId} onChange={() => setRecipientId(r.id)} />
                  <Avatar name={r.name} corridor={r.corridor} />
                  <span className="min-w-0">
                    <span className="block truncate font-bold">{r.name}</span>
                    <span className="block truncate text-sm text-muted-foreground">{c.country} · {c.currency}</span>
                  </span>
                </label>
              );
            })}
            <Link href="/recipients" className="flex w-28 shrink-0 snap-start flex-col items-center justify-center gap-1 rounded-2xl border border-dashed p-3 text-sm font-semibold text-muted-foreground hover:bg-muted">
              <Plus className="size-5" aria-hidden /> New
            </Link>
          </div>
        </fieldset>

        <section className="rounded-[28px] bg-linear-to-br from-band from-55% to-c p-3 text-band-foreground shadow-card sm:p-6" aria-label="Amount">
          <div className="rounded-3xl bg-black/25 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="amount" className={`shrink-0 text-sand-fixed ${eyebrow}`}>You send</Label>
              <select aria-label="Pay from" value={from.id} onChange={(e) => setFromId(e.target.value)} className="h-11 min-w-0 max-w-[65%] truncate rounded-full border border-white/20 bg-black/30 px-3 text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-white/50 [&_option]:bg-card [&_option]:text-card-foreground">
                {funded.length > 0 && empty.length > 0 ? (
                  <>
                    <optgroup label="Pay from: with money">{funded.map(option)}</optgroup>
                    <optgroup label="Pay from: empty">{empty.map(option)}</optgroup>
                  </>
                ) : usable.map(option)}
              </select>
            </div>
            <div className="mt-2 flex items-center gap-3 border-b-2 border-white/20 focus-within:border-white has-[[aria-invalid=true]]:border-sand-fixed">
              <input
                id="amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/,/g, ""))}
                onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} // sending is always a deliberate press of the button
                aria-invalid={invalid || short}
                aria-describedby="amount-help"
                className="w-full min-w-0 bg-transparent py-1 text-[clamp(2.25rem,9vw,3.5rem)] leading-tight font-extrabold tracking-tight tabular-nums outline-none placeholder:text-band-foreground/35"
              />
              <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-extrabold">{from.currency}</span>
            </div>
            <p id="amount-help" className="text-sm text-sand-fixed not-empty:mt-2" aria-live="polite">
              {invalid ? "Use numbers, with at most 2 decimals." : short ? `${from.name} has ${formatAmount(from.availableMinor, from.currency)}. You can see the price, but not send it.` : ""}
            </p>
            {["USD", "GBP", "EUR", "CAD"].includes(from.currency) && (
              <div className="mt-3 grid grid-cols-4 gap-2 sm:max-w-sm">
                {CHIPS.map((n) => (
                  <button key={n} type="button" onClick={() => setAmount(String(n))} aria-pressed={minor === n * 100} className="min-h-11 rounded-full bg-white/10 text-sm font-bold tabular-nums outline-none hover:bg-white/20 focus-visible:ring-3 focus-visible:ring-white/50 aria-pressed:bg-sand-fixed aria-pressed:text-band">
                    {n}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 px-2 py-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-white text-band" aria-hidden><ArrowDown className="size-5" /></span>
            <div className="min-w-0 flex-1 text-sm">
              {quote ? (
                <>
                  <p className="flex flex-wrap items-center justify-between gap-x-3">
                    <span className="font-bold tabular-nums">1 {quote.from} = {formatRate(quote.rate)} {quote.to}</span>
                    <span className="flex items-center gap-1 text-sand-fixed tabular-nums"><Clock className="size-3.5" aria-hidden />{expired ? "Price expired" : `Held for ${countdown(left)}`}</span>
                  </p>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/20" aria-hidden>
                    <div className="h-full rounded-full bg-sand-fixed transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${Math.min(100, (left / heldFor) * 100)}%` }} />
                  </div>
                </>
              ) : (
                <p className="text-band-foreground/75">{loading ? "Getting a live price…" : "The rate shows here"}</p>
              )}
            </div>
          </div>

          <div className="rounded-3xl bg-white/10 p-4 sm:p-5" aria-live="polite" aria-busy={loading}>
            <div className="flex items-center justify-between gap-3">
              <p className={`text-sand-fixed ${eyebrow}`}>{firstName} gets</p>
              <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-extrabold">{to}</span>
            </div>
            <div className="mt-2 flex min-h-[clamp(3rem,10vw,4.5rem)] items-center">
              {quote ? (
                <p key={quote.id} className="text-[clamp(2rem,8vw,3.25rem)] leading-tight font-extrabold tracking-tight break-all tabular-nums motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2">
                  {formatAmount(quote.amountTo, quote.to)}
                </p>
              ) : loading ? (
                <span className="h-10 w-48 max-w-full rounded-xl bg-white/20 motion-safe:animate-pulse" />
              ) : quoteError ? (
                <p className="text-sm font-semibold">
                  {quoteError}{" "}
                  <button type="button" onClick={() => setRound((n) => n + 1)} className="underline underline-offset-4">Try again</button>
                </p>
              ) : (
                <p className="text-band-foreground/60">Type an amount to see it.</p>
              )}
            </div>
            <p className="mt-1 text-sm text-band-foreground/75">{corridor.rail} · {recipient.summary}</p>
          </div>
        </section>
      </fieldset>

      <aside className="space-y-4 rounded-3xl border bg-card p-5 shadow-card lg:sticky lg:top-20">
        <h2 className={`text-muted-foreground ${eyebrow}`}>Summary</h2>
        <dl className="divide-y text-sm [&>div]:flex [&>div]:items-baseline [&>div]:justify-between [&>div]:gap-4 [&>div]:py-2.5 [&_dd]:text-right [&_dd]:font-semibold [&_dd]:tabular-nums [&_dt]:text-muted-foreground">
          <div><dt>To</dt><dd>{recipient.name}</dd></div>
          <div><dt>Arrives by</dt><dd>{corridor.rail}</dd></div>
          <div><dt>You send</dt><dd>{minor ? formatAmount(minor, from.currency) : "—"}</dd></div>
          <div><dt>Rate</dt><dd>{quote ? `1 ${quote.from} = ${formatRate(quote.rate)} ${quote.to}` : "—"}</dd></div>
          <div><dt>They get</dt><dd className="text-base">{quote ? formatAmount(quote.amountTo, quote.to) : "—"}</dd></div>
        </dl>
        <p className="rounded-2xl bg-secondary p-3 text-sm text-secondary-foreground">A fee is added on top of what you send. Nuvion prices it at sending, so it shows on your receipt.</p>
        <Button type="submit" size="lg" className="h-13 w-full rounded-full text-base font-bold disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100" disabled={sending || !(canSend || expired)}>
          {sending ? "Sending…" : expired ? "Refresh the price" : minor && quote ? `Send ${formatAmount(quote.amountFrom, quote.from)} to ${firstName}` : loading ? "Getting a price…" : "Enter an amount"}
        </Button>
        {short && (
          <p className="text-sm text-muted-foreground">
            Not enough money in this account. Pick another one, or <Link href="/settings" className="font-semibold text-c-text underline underline-offset-4">switch to a funded entity</Link>.
          </p>
        )}
      </aside>
    </form>
  );
}
