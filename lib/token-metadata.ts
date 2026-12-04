/**
 * Token-2022 tokenMetadata extension (type 19).
 * Name, symbol, and uri. No prices.
 */

import { PublicKey } from "@solana/web3.js";

const MINT_ACCOUNT_SIZE = 165;
const ACCOUNT_TYPE_MINT = 1;
const TOKEN_METADATA_EXT = 19;
const NAME_SUFFIX = " PreStocks";

export type TokenMetaStrings = {
  name: string;
  symbol: string;
  uri: string;
};

function readBorshString(data: Uint8Array, off: number): { text: string; next: number } | null {
  if (off + 4 > data.length) return null;
  const len = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(off, true);
  const start = off + 4;
  if (len > 200 || start + len > data.length) return null;
  const text = new TextDecoder().decode(data.subarray(start, start + len));
  return { text, next: start + len };
}

/** Strip the official suffix. The rest of the name is the display name. */
export function displayNameFromMetadata(name: string): string {
  const trimmed = name.trim();
  return trimmed.endsWith(NAME_SUFFIX) ? trimmed.slice(0, -NAME_SUFFIX.length).trim() : trimmed;
}

export function symbolFromName(name: string): string {
  const compact = name.replace(/\s+/g, "");
  return compact ? compact.toUpperCase() : "";
}

/**
 * Walk TLV after the 165-byte mint. A missing extension is null.
 * A mint whose account-type byte is not 1 is null.
 */
export function parseTokenMetadata(data: Uint8Array): TokenMetaStrings | null {
  if (data.length < MINT_ACCOUNT_SIZE + 1) return null;
  if (data[MINT_ACCOUNT_SIZE] !== ACCOUNT_TYPE_MINT) return null;
  let off = MINT_ACCOUNT_SIZE + 1;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  while (off + 4 <= data.length) {
    const type = view.getUint16(off, true);
    const len = view.getUint16(off + 2, true);
    const start = off + 4;
    if (start + len > data.length) return null;
    if (type === TOKEN_METADATA_EXT) {
      const body = data.subarray(start, start + len);
      if (body.length < 64) return null;
      const name = readBorshString(body, 64);
      if (!name) return null;
      const symbol = readBorshString(body, name.next);
      if (!symbol) return null;
      const uri = readBorshString(body, symbol.next);
      if (!uri) return null;
      return { name: name.text, symbol: symbol.text, uri: uri.text };
    }
    off = start + len;
  }
  return null;
}

function writeBorshString(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  const out = Buffer.alloc(4 + bytes.length);
  out.writeUInt32LE(bytes.length, 0);
  bytes.copy(out, 4);
  return out;
}

/** Test helper. A Token-2022 mint account with a tokenMetadata extension. */
export function packTokenMetadataMint(args: {
  name: string;
  symbol: string;
  uri: string;
  mintAuthority?: PublicKey;
  decimals?: number;
}): Uint8Array {
  const name = writeBorshString(args.name);
  const symbol = writeBorshString(args.symbol);
  const uri = writeBorshString(args.uri);
  const body = Buffer.concat([Buffer.alloc(64), name, symbol, uri]);
  const tlv = Buffer.alloc(4 + body.length);
  tlv.writeUInt16LE(TOKEN_METADATA_EXT, 0);
  tlv.writeUInt16LE(body.length, 2);
  body.copy(tlv, 4);
  const account = Buffer.alloc(MINT_ACCOUNT_SIZE + 1 + tlv.length);
  account.writeUInt32LE(args.mintAuthority ? 1 : 0, 0);
  if (args.mintAuthority) {
    Buffer.from(args.mintAuthority.toBytes()).copy(account, 4);
  }
  account[44] = args.decimals ?? 9;
  account[45] = 1;
  account[MINT_ACCOUNT_SIZE] = ACCOUNT_TYPE_MINT;
  tlv.copy(account, MINT_ACCOUNT_SIZE + 1);
  return account;
}
