export type PaymentNetwork = 'ethereum' | 'bsc' | 'solana' | 'tron';
export type SettlementStatus = 'pending' | 'awaiting_confirmation' | 'paid' | 'underpaid' | 'overpaid' | 'expired' | 'failed';

export type RecipientConfig = {
  network: PaymentNetwork;
  recipient: string;
  tokenSymbol: 'USDT';
  tokenDecimals: number;
  tokenAddress?: string;
  chainId?: number;
};

export type PaymentQuote = {
  id: string;
  orderId: string;
  amountUsdt: number;
  network: PaymentNetwork;
  recipient: string;
  tokenSymbol: 'USDT';
  tokenDecimals: number;
  tokenAddress?: string;
  chainId?: number;
  expiresAt: string;
  memo?: string;
};

export type IncomingTransfer = {
  network: PaymentNetwork;
  txHash: string;
  from: string;
  to: string;
  amountUsdt: number;
  observedAt: string;
  blockNumber?: number;
};

export type SettlementMatch = {
  quoteId: string;
  status: SettlementStatus;
  txHash?: string;
  deltaUsdt: number;
  confidence: 'tx_hash' | 'amount_recipient' | 'recipient_only' | 'none';
  reason: string;
};

const erc20TransferSelector = 'a9059cbb';
const hexAddress = /^0x[a-fA-F0-9]{40}$/;
const evmTx = /^0x[a-fA-F0-9]{64}$/;
const solanaAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const tronAddress = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

function assertPositiveAmount(amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Payment amount must be greater than zero.');
}

export function validateAddress(network: PaymentNetwork, address: string): boolean {
  if (network === 'ethereum' || network === 'bsc') return hexAddress.test(address);
  if (network === 'solana') return solanaAddress.test(address);
  return tronAddress.test(address);
}

export function normalizeAddress(network: PaymentNetwork, address: string): string {
  return network === 'ethereum' || network === 'bsc' ? address.toLowerCase() : address.trim();
}

export function createPaymentQuote(params: {
  id: string;
  orderId: string;
  amountUsdt: number;
  recipient: RecipientConfig;
  ttlMinutes?: number;
  memo?: string;
  now?: Date;
}): PaymentQuote {
  assertPositiveAmount(params.amountUsdt);
  if (!validateAddress(params.recipient.network, params.recipient.recipient)) {
    throw new Error(`Invalid ${params.recipient.network} recipient address.`);
  }
  const ttl = params.ttlMinutes ?? 30;
  const now = params.now || new Date();
  return {
    id: params.id,
    orderId: params.orderId,
    amountUsdt: Number(params.amountUsdt.toFixed(2)),
    network: params.recipient.network,
    recipient: params.recipient.recipient,
    tokenSymbol: params.recipient.tokenSymbol,
    tokenDecimals: params.recipient.tokenDecimals,
    tokenAddress: params.recipient.tokenAddress,
    chainId: params.recipient.chainId,
    expiresAt: new Date(now.getTime() + ttl * 60_000).toISOString(),
    memo: params.memo,
  };
}

export function usdtToBaseUnits(amountUsdt: number, decimals = 6): bigint {
  assertPositiveAmount(amountUsdt);
  const fixed = amountUsdt.toFixed(decimals);
  const [whole, fraction = ''] = fixed.split('.');
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0').slice(0, decimals));
}

export function baseUnitsToUsdt(amount: bigint | string | number, decimals = 6): number {
  const raw = typeof amount === 'bigint' ? amount : BigInt(amount);
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const fraction = raw % scale;
  return Number(`${whole}.${fraction.toString().padStart(decimals, '0')}`);
}

export function encodeErc20Transfer(recipient: string, amountUsdt: number, decimals = 6): string {
  if (!hexAddress.test(recipient)) throw new Error('ERC20 recipient must be a valid EVM address.');
  const addressWord = recipient.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const amountWord = usdtToBaseUnits(amountUsdt, decimals).toString(16).padStart(64, '0');
  return `0x${erc20TransferSelector}${addressWord}${amountWord}`;
}

export function buildWalletPaymentRequest(quote: PaymentQuote): {
  network: PaymentNetwork;
  to: string;
  value: string;
  data?: string;
  chainId?: number;
  tokenAddress?: string;
} {
  if ((quote.network === 'ethereum' || quote.network === 'bsc') && quote.tokenAddress) {
    return {
      network: quote.network,
      to: quote.tokenAddress,
      value: '0x0',
      data: encodeErc20Transfer(quote.recipient, quote.amountUsdt, quote.tokenDecimals),
      chainId: quote.chainId,
      tokenAddress: quote.tokenAddress,
    };
  }
  return {
    network: quote.network,
    to: quote.recipient,
    value: quote.amountUsdt.toFixed(quote.tokenDecimals),
    chainId: quote.chainId,
    tokenAddress: quote.tokenAddress,
  };
}

export function validateTxHash(network: PaymentNetwork, txHash: string): boolean {
  if (network === 'ethereum' || network === 'bsc') return evmTx.test(txHash);
  if (network === 'solana') return solanaAddress.test(txHash) || txHash.length >= 64;
  return /^[a-fA-F0-9]{64}$/.test(txHash);
}

export function matchIncomingTransfer(
  quote: PaymentQuote,
  transfer: IncomingTransfer | undefined,
  options: { toleranceUsdt?: number; now?: Date } = {},
): SettlementMatch {
  const tolerance = options.toleranceUsdt ?? 0.01;
  const expired = new Date(quote.expiresAt).getTime() < (options.now || new Date()).getTime();
  if (!transfer) {
    return {
      quoteId: quote.id,
      status: expired ? 'expired' : 'pending',
      deltaUsdt: 0,
      confidence: 'none',
      reason: expired ? 'Quote expired before an incoming transfer was provided.' : 'Waiting for incoming transfer.',
    };
  }
  if (transfer.network !== quote.network) {
    return { quoteId: quote.id, status: 'failed', txHash: transfer.txHash, deltaUsdt: 0, confidence: 'none', reason: 'Transfer network does not match quote network.' };
  }
  const recipientMatches = normalizeAddress(quote.network, transfer.to) === normalizeAddress(quote.network, quote.recipient);
  const deltaUsdt = Number((transfer.amountUsdt - quote.amountUsdt).toFixed(6));
  const amountMatches = Math.abs(deltaUsdt) <= tolerance;
  if (!recipientMatches) return { quoteId: quote.id, status: 'failed', txHash: transfer.txHash, deltaUsdt, confidence: 'none', reason: 'Transfer recipient does not match quote recipient.' };
  if (amountMatches) return { quoteId: quote.id, status: 'paid', txHash: transfer.txHash, deltaUsdt, confidence: 'amount_recipient', reason: 'Recipient and amount match quote.' };
  return {
    quoteId: quote.id,
    status: deltaUsdt < 0 ? 'underpaid' : 'overpaid',
    txHash: transfer.txHash,
    deltaUsdt,
    confidence: 'recipient_only',
    reason: deltaUsdt < 0 ? 'Incoming amount is below quote amount.' : 'Incoming amount is above quote amount.',
  };
}

export function reconcileTransfers(quotes: PaymentQuote[], transfers: IncomingTransfer[]): SettlementMatch[] {
  return quotes.map((quote) => {
    const transfer = transfers.find(
      (candidate) =>
        candidate.network === quote.network &&
        normalizeAddress(candidate.network, candidate.to) === normalizeAddress(quote.network, quote.recipient) &&
        Math.abs(candidate.amountUsdt - quote.amountUsdt) <= 0.01,
    );
    return matchIncomingTransfer(quote, transfer);
  });
}
