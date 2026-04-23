export type PaymentNetwork = 'ethereum' | 'bsc' | 'solana' | 'tron';
export type PaymentQuote = {
  id: string;
  amountUsdt: number;
  network: PaymentNetwork;
  recipient: string;
  expiresAt: string;
  memo?: string;
};

export type SettlementStatus = 'pending' | 'awaiting_confirmation' | 'paid' | 'failed';

export function createPaymentQuote(params: {
  id: string;
  amountUsdt: number;
  network: PaymentNetwork;
  recipient: string;
  ttlMinutes?: number;
  memo?: string;
}): PaymentQuote {
  const ttl = params.ttlMinutes ?? 30;
  return {
    id: params.id,
    amountUsdt: Number(params.amountUsdt.toFixed(2)),
    network: params.network,
    recipient: params.recipient,
    expiresAt: new Date(Date.now() + ttl * 60_000).toISOString(),
    memo: params.memo,
  };
}

export function classifySettlement(quote: PaymentQuote, txHash?: string, confirmedAmount?: number): SettlementStatus {
  if (new Date(quote.expiresAt).getTime() < Date.now() && !txHash) return 'failed';
  if (!txHash) return 'pending';
  if (typeof confirmedAmount !== 'number') return 'awaiting_confirmation';
  return Math.abs(confirmedAmount - quote.amountUsdt) <= 0.01 ? 'paid' : 'awaiting_confirmation';
}
