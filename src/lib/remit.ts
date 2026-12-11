import "server-only";
import { CORRIDORS, isCorridor, paymentDetailFields, summarise, type CorridorId } from "@/lib/corridors";
import { getConfig } from "@/lib/config";
import { isStablecoin } from "@/lib/money";
import { nuvion, type ApiAccount, type ApiTransfer, type PaymentDetail } from "@/lib/nuvion";
import { NuvionApiError, type Counterparty } from "@umohpyro/nuvion";

/** The visitor's entity. Every Nuvion call acts for it. */
const entityId = async () => (await getConfig()).entityId;

/** Every transfer this app creates has a `unique_reference` that starts with this, so Activity can tell them from other transfers on the entity. */
export const REFERENCE_PREFIX = "remit-";

/** Accounts the sender can pay from: fiat accounts of the entity. Stablecoin accounts are left out. */
export async function loadSourceAccounts(): Promise<ApiAccount[]> {
  const all = await (await nuvion()).accounts.list({ entity_id: await entityId(), limit: 100 });
  return (all.data as ApiAccount[]).filter((a) => !isStablecoin(a.currency));
}

export async function loadTransfers(limit = 50): Promise<ApiTransfer[]> {
  const r = await (await nuvion()).transfers.list({ entity_id: await entityId(), type: "outflow", limit });
  return (r.data as ApiTransfer[]).filter((t) => t.unique_reference.startsWith(REFERENCE_PREFIX));
}

/** A transfer with its quote and recipient, or null when Nuvion has no such transfer. Nuvion is the source of truth, so this reads all three on every call. */
export async function loadTransfer(id: string) {
  const entity = await entityId();
  const sdk = await nuvion();
  let t: ApiTransfer;
  try {
    t = (await sdk.transfers.get(id, { entity_id: entity })) as ApiTransfer;
  } catch (e) {
    if (e instanceof NuvionApiError && e.status === 404) return null;
    throw e;
  }
  const quoteId = t.meta?.fx_quote_id;
  const [quote, recipient] = await Promise.all([
    quoteId ? sdk.fxQuotes.get(quoteId, { entity_id: entity }).catch(() => null) : null,
    t.counterparty_id ? getRecipient(t.counterparty_id).catch(() => null) : null,
  ]);
  return { t, quote, recipient };
}

/* ---------------- Recipients: individual counterparties tagged in their `meta` ---------------- */

export interface Recipient {
  id: string;
  name: string;
  corridor: CorridorId;
  /** A short, masked label such as "M-Pesa ••••0001". */
  summary: string;
}

const NICKNAME_PREFIX = "Recipient: ";

const toRecipient = (c: Counterparty): Recipient[] => {
  const m = c.meta as { kind?: string; corridor?: string; summary?: string } | undefined;
  return m?.kind === "remit" && m.corridor && isCorridor(m.corridor) && c.nickname?.startsWith(NICKNAME_PREFIX)
    ? [{ id: c.id, name: c.nickname.slice(NICKNAME_PREFIX.length), corridor: m.corridor, summary: m.summary ?? "" }]
    : [];
};

/** A recipient is a counterparty whose `meta` marks it. Nuvion stores it, so this app needs no database. */
export async function listRecipients(): Promise<Recipient[]> {
  const r = await (await nuvion()).counterparties.list({ entity_id: await entityId(), search: NICKNAME_PREFIX.trim(), status: "active", limit: 100 });
  return r.data.flatMap(toRecipient);
}

export async function getRecipient(id: string): Promise<Recipient | null> {
  const c = await (await nuvion()).counterparties.get(id, { entity_id: await entityId() });
  return c.status === "inactive" ? null : (toRecipient(c)[0] ?? null);
}

export interface NewRecipient {
  firstName: string;
  lastName: string;
  corridor: CorridorId;
  details: Record<string, string>;
  street: string;
  city: string;
  postcode: string;
}

/**
 * Creates the counterparty, then the payment detail the money will be paid to. If the second call fails, the
 * counterparty is deactivated so a half-saved recipient never shows up in the list (counterparties can't be deleted).
 */
export async function createRecipient(r: NewRecipient): Promise<Recipient> {
  const entity = await entityId();
  const corridor = CORRIDORS[r.corridor];
  const name = `${r.firstName} ${r.lastName}`;
  const summary = summarise(r.corridor, r.details);
  const sdk = await nuvion();
  const cp = await sdk.counterparties.create({
    type: "individual",
    entity_id: entity,
    nickname: `${NICKNAME_PREFIX}${name}`,
    meta: { kind: "remit", corridor: r.corridor, summary },
    profile: {
      first_name: r.firstName,
      last_name: r.lastName,
      relationship: "vendor", // the API accepts any string; none of the recommended values fits a family member
      email: "recipient@example.com", // required by the API; this example doesn't collect the recipient's email
      address: { line1: r.street, city: r.city, state_or_province: r.city, postal_code: r.postcode, country: corridor.fixed.country },
    },
  });
  try {
    await sdk.paymentDetails.create({
      ...paymentDetailFields(r.corridor, r.details),
      account_holder_name: name,
      entity_id: entity,
      counterparty_id: cp.id,
    });
  } catch (e) {
    await sdk.request("POST", `/counterparties/${cp.id}/deactivate`, { body: { entity_id: entity } }).catch(() => {});
    throw e;
  }
  return { id: cp.id, name, corridor: r.corridor, summary };
}

/** The payment detail to pay a recipient: the one on their counterparty in the corridor's currency. */
export async function paymentDetailId(recipient: Recipient): Promise<string | null> {
  const corridor = CORRIDORS[recipient.corridor];
  const list = await (await nuvion()).list<PaymentDetail>(`/counterparties/${recipient.id}/payment-details`, { entity_id: await entityId(), limit: 100 });
  return list.data.find((p) => p.currency === corridor.currency && p.payment_method === corridor.method)?.id ?? null;
}
