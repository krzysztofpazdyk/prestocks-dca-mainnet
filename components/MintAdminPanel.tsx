"use client";

import { useEffect, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { isMainnetCluster } from "@/lib/cluster";
import { useI18n } from "@/lib/i18n";
import { usePredca } from "@/lib/hooks/usePredca";
import {
  configAuthority,
  decodeRentUsdcPerSol,
  formatRentCapUsd,
  parseRentCapUsd,
  showAdminPanel,
} from "@/lib/mint-admin";
import {
  mintAcceptableForAdd,
  mintListDataLen,
  mintListPda,
  mainnetRentLamports,
  decodeMintList,
} from "@/lib/mint-list";
import {
  addMintInstruction,
  EMPTY_MINT_LIST_RENT,
  initMintListInstruction,
  MINT_ENTRY_RENT,
  retireMintInstruction,
  setRentCapInstruction,
} from "@/lib/mainnet-ix";
import { programId } from "@/lib/predca";
import { lamportsToSol } from "@/lib/rent-quote";
import { displayNameFromMetadata, parseTokenMetadata } from "@/lib/token-metadata";

type Entry = { mint: string; active: boolean; name: string };

type Pending =
  | { kind: "init" | "add" | "retire"; mint?: string }
  | { kind: "rent"; usd: string };

type RentField = {
  wallet: string | null;
  text: string;
  raw: bigint | null;
  seen: boolean;
  error: boolean;
};

function blankRent(wallet: string | null): RentField {
  return { wallet, text: "", raw: null, seen: false, error: false };
}

export function MintAdminPanel() {
  const { t } = useI18n();
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const predca = usePredca();
  const [authority, setAuthority] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [listLamports, setListLamports] = useState<number | null>(null);
  const [mintText, setMintText] = useState("");
  const [preview, setPreview] = useState<{ forMint: string; name: string | null; ok: boolean } | null>(null);
  const [pendingState, setPendingState] = useState<{ wallet: string | null; value: Pending | null }>({
    wallet: null,
    value: null,
  });
  const [rentField, setRentField] = useState<RentField>(blankRent(null));
  const rentDirtyRef = useRef(false);
  const rentExpectRef = useRef<bigint | null>(null);
  const rentWalletRef = useRef<string | null>(null);

  const wallet = publicKey?.toBase58() ?? null;
  const pending = pendingState.wallet === wallet ? pendingState.value : null;
  const rent = rentField.wallet === wallet ? rentField : blankRent(wallet);

  function setPending(value: Pending | null | ((current: Pending | null) => Pending | null)) {
    setPendingState((current) => {
      const prev = current.wallet === wallet ? current.value : null;
      const next = typeof value === "function" ? value(prev) : value;
      return { wallet, value: next };
    });
  }

  useEffect(() => {
    if (rentWalletRef.current !== wallet) {
      rentWalletRef.current = wallet;
      rentDirtyRef.current = false;
      rentExpectRef.current = null;
    }
    if (!isMainnetCluster()) return;
    let cancelled = false;
    const requestedWallet = wallet;
    void (async () => {
      try {
        const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], programId());
        const info = await connection.getAccountInfo(config);
        const data = info ? Uint8Array.from(info.data) : null;
        const next = data ? configAuthority(data) : null;
        const decoded = decodeRentUsdcPerSol(data);
        if (cancelled) return;
        setAuthority(next);
        setRentField((current) => {
          if (rentWalletRef.current !== requestedWallet) return current;
          const hold = rentExpectRef.current;
          if (hold != null && decoded !== hold) return current;
          rentExpectRef.current = null;
          const previous = current.wallet === requestedWallet ? current : null;
          const text = rentDirtyRef.current
            ? (previous?.text ?? "")
            : decoded == null
              ? ""
              : (formatRentCapUsd(decoded) ?? "");
          return {
            wallet: requestedWallet,
            text,
            raw: decoded,
            seen: true,
            error: previous?.error ?? false,
          };
        });
      } catch {
        if (cancelled) return;
        setAuthority(null);
        setRentField((current) => {
          if (rentWalletRef.current !== requestedWallet) return current;
          if (rentDirtyRef.current || rentExpectRef.current != null) return current;
          return { wallet: requestedWallet, text: "", raw: null, seen: true, error: false };
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connection, wallet, predca.okMsg]);

  useEffect(() => {
    if (!showAdminPanel(wallet, authority)) return;
    let cancelled = false;
    void (async () => {
      try {
        const info = await connection.getAccountInfo(mintListPda(programId()));
        if (!info) {
          if (!cancelled) {
            setEntries(null);
            setListLamports(null);
          }
          return;
        }
        const decoded = decodeMintList(Uint8Array.from(info.data));
        const mints = decoded?.entries.map((entry) => entry.mint) ?? [];
        const accounts = mints.length ? await connection.getMultipleAccountsInfo(mints) : [];
        const next = (decoded?.entries ?? []).map((entry, index) => {
          const meta = accounts[index] ? parseTokenMetadata(Uint8Array.from(accounts[index]!.data)) : null;
          const name = meta ? displayNameFromMetadata(meta.name) : entry.mint.toBase58();
          return { mint: entry.mint.toBase58(), active: entry.active, name };
        });
        if (!cancelled) {
          setEntries(next);
          setListLamports(info.lamports);
        }
      } catch {
        if (!cancelled) setEntries(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connection, wallet, authority, predca.okMsg]);

  let parsedMint: string | null = null;
  const trimmedMint = mintText.trim();
  if (trimmedMint) {
    try {
      parsedMint = new PublicKey(trimmedMint).toBase58();
    } catch {
      parsedMint = null;
    }
  }
  const currentPreview = preview?.forMint === parsedMint ? preview : null;
  const previewName = currentPreview?.name ?? null;
  const addOk = currentPreview?.ok === true;

  useEffect(() => {
    if (!showAdminPanel(wallet, authority) || !parsedMint) return;
    const mint = parsedMint;
    let cancelled = false;
    void (async () => {
      try {
        const info = await connection.getAccountInfo(new PublicKey(mint));
        if (cancelled) return;
        if (!info) {
          setPreview({ forMint: mint, name: null, ok: false });
          return;
        }
        const data = Uint8Array.from(info.data);
        const meta = parseTokenMetadata(data);
        setPreview({
          forMint: mint,
          name: meta ? displayNameFromMetadata(meta.name) : null,
          ok: mintAcceptableForAdd(info.owner.toBase58(), data),
        });
      } catch {
        if (!cancelled) setPreview({ forMint: mint, name: null, ok: false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connection, parsedMint, wallet, authority]);

  if (!isMainnetCluster() || !showAdminPanel(wallet, authority) || !publicKey) return null;

  const listRent =
    listLamports ??
    (entries == null ? EMPTY_MINT_LIST_RENT : mainnetRentLamports(mintListDataLen(entries.length)));

  async function sendPending() {
    if (!publicKey || !pending) return;
    const pid = programId();
    if (pending.kind === "rent") {
      const parsed = parseRentCapUsd(rent.text);
      if (!parsed.ok) {
        setRentField((current) => ({
          ...(current.wallet === wallet ? current : blankRent(wallet)),
          wallet,
          error: true,
        }));
        setPending(null);
        return;
      }
      const ix = setRentCapInstruction(pid, publicKey, parsed.raw);
      const sig = await predca.sendOwnerIxs([ix], "rent_cap");
      if (sig) {
        rentExpectRef.current = parsed.raw;
        rentDirtyRef.current = false;
        setRentField({
          wallet,
          text: parsed.usdText,
          raw: parsed.raw,
          seen: true,
          error: false,
        });
        setPending(null);
      }
      return;
    }
    const ix =
      pending.kind === "init"
        ? initMintListInstruction(pid, publicKey)
        : pending.kind === "add"
          ? addMintInstruction(pid, publicKey, new PublicKey(pending.mint ?? mintText.trim()))
          : retireMintInstruction(pid, publicKey, new PublicKey(pending.mint ?? ""));
    const sig = await predca.sendOwnerIxs([ix], "admin");
    if (sig) setPending(null);
  }

  return (
    <section className="space-y-3 rounded-lg border border-[#a78bfa44] bg-[#141820] p-5">
      <h2 className="text-[11px] uppercase tracking-[0.15em] text-[#a78bfa]">{t("settings.admin.title")}</h2>
      <div className="space-y-2 border-b border-[#1e2633] pb-3">
        <label className="block space-y-1 text-xs text-[#c5cedb]">
          <span>{t("settings.admin.rentCap")}</span>
          <input
            value={rent.text}
            inputMode="decimal"
            onChange={(event) => {
              rentDirtyRef.current = true;
              rentExpectRef.current = null;
              setRentField({
                wallet,
                text: event.target.value,
                raw: rent.raw,
                seen: rent.seen,
                error: false,
              });
              setPending((current) => (current?.kind === "rent" ? null : current));
            }}
            className="w-full rounded border border-[#1e2633] bg-[#0c0e12] px-3 py-2 text-sm outline-none"
          />
        </label>
        {rent.seen && rent.raw == null ? (
          <p className="text-xs text-[#8b95a8]">{t("settings.admin.rentCapUnknown")}</p>
        ) : null}
        {rent.error ? (
          <p className="text-xs text-[#fbbf24]">{t("settings.admin.rentCapRange")}</p>
        ) : null}
        <button
          type="button"
          disabled={predca.txPending}
          onClick={() => {
            const parsed = parseRentCapUsd(rent.text);
            if (!parsed.ok) {
              setRentField({ ...rent, wallet, error: true });
              setPending((current) => (current?.kind === "rent" ? null : current));
              return;
            }
            setRentField({ ...rent, wallet, text: parsed.usdText, error: false });
            setPending({ kind: "rent", usd: parsed.usdText });
          }}
          className="rounded border border-[#a78bfa66] px-3 py-1.5 text-[10px] uppercase tracking-wider text-[#a78bfa] disabled:opacity-40"
        >
          {t("settings.admin.rentCapSave")}
        </button>
      </div>
      <p className="text-xs text-[#8b95a8]">
        {t("settings.admin.rent")}: {lamportsToSol(listRent).toFixed(9)} SOL
      </p>
      {entries == null ? (
        <button
          type="button"
          onClick={() => setPending({ kind: "init" })}
          className="rounded border border-[#a78bfa66] px-3 py-1.5 text-[10px] uppercase tracking-wider text-[#a78bfa]"
        >
          {t("settings.admin.init")}
        </button>
      ) : (
        <ul className="space-y-2 text-xs text-[#e8eef5]">
          {entries.map((entry) => (
            <li key={entry.mint} className="border-t border-[#1e2633] pt-2">
              <p>
                {entry.name} · {entry.active ? t("settings.admin.active") : t("settings.admin.retired")}
              </p>
              <p className="break-all text-[#8b95a8]">{entry.mint}</p>
              {entry.active ? (
                <button
                  type="button"
                  onClick={() => setPending({ kind: "retire", mint: entry.mint })}
                  className="mt-1 rounded border border-[#fbbf2466] px-2 py-1 text-[10px] uppercase tracking-wider text-[#fbbf24]"
                >
                  {t("settings.admin.retire")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <label className="block space-y-1 text-xs text-[#c5cedb]">
        <span>{t("settings.admin.mint")}</span>
        <input
          value={mintText}
          onChange={(event) => setMintText(event.target.value)}
          className="w-full rounded border border-[#1e2633] bg-[#0c0e12] px-3 py-2 text-sm outline-none"
        />
      </label>
      <p className="text-xs text-[#8b95a8]">{previewName ?? "—"}</p>
      {trimmedMint && (parsedMint == null || (currentPreview != null && !currentPreview.ok)) ? (
        <p className="text-xs text-[#fbbf24]">{t("settings.admin.mintAuthority")}</p>
      ) : null}
      <button
        type="button"
        disabled={!addOk || predca.txPending}
        onClick={() => setPending({ kind: "add", mint: mintText.trim() })}
        className="rounded border border-[#2dd4bf44] px-3 py-1.5 text-[10px] uppercase tracking-wider text-[#2dd4bf] disabled:opacity-40"
      >
        {t("settings.admin.add")}
      </button>
      {pending ? (
        <div className="space-y-2 rounded border border-[#fbbf2466] p-3 text-xs text-[#fbbf24]">
          {pending.kind === "rent" ? (
            <p>{t("settings.admin.rentCapConfirm", { usd: pending.usd })}</p>
          ) : (
            <p>
              {t("settings.admin.confirm", {
                action: t(`settings.admin.${pending.kind}`),
                mint: pending.mint ?? "—",
                sol: lamportsToSol(pending.kind === "add" ? MINT_ENTRY_RENT : pending.kind === "init" ? EMPTY_MINT_LIST_RENT : 0).toFixed(9),
              })}
            </p>
          )}
          {pending.kind === "retire" ? <p>{t("settings.admin.retireWarn")}</p> : null}
          <button
            type="button"
            disabled={predca.txPending}
            onClick={() => void sendPending()}
            className="rounded border border-[#fbbf2466] px-3 py-1.5 text-[10px] uppercase tracking-wider"
          >
            {t("settings.admin.sign")}
          </button>
        </div>
      ) : null}
    </section>
  );
}
