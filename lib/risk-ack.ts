/**
 * One flag per wallet: the risks were read.
 * The value is exactly "1". No prices, mints, or quotes.
 */

export const RISK_ACK_PREFIX = "noir.mainnet.riskAck.v1.";

export type RiskAckStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export function riskAckKey(owner: string): string {
  return `${RISK_ACK_PREFIX}${owner}`;
}

export function readRiskAck(storage: RiskAckStore | null, owner: string): boolean {
  if (!storage || !owner) return false;
  try {
    return storage.getItem(riskAckKey(owner)) === "1";
  } catch {
    return false;
  }
}

const listeners = new Set<() => void>();
let revision = 0;

export function subscribeRiskAck(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export function riskAckRevision(): number {
  return revision;
}

export function writeRiskAck(storage: RiskAckStore, owner: string): void {
  storage.setItem(riskAckKey(owner), "1");
  revision += 1;
  for (const listener of listeners) listener();
}
