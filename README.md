# PreDCA

Automated weekly dollar-cost averaging (DCA) into tokenized pre-IPO stocks on **Solana Mainnet**.

**Live app:** [predca.app](https://predca.app)

## Overview

PreDCA lets Solana users fund a personal on-chain USDC vault and run automated or manual purchases of tokenized pre-IPO equities (PreStocks). Users stay in control of their wallet and vault, with direct-route swaps priced through Jupiter and full one-transaction USDC withdrawal.

## Key Features

- **Per-user on-chain USDC vault** powered by the `predca` Anchor program on Solana Mainnet (`4caznuKiqbm345Hoax6KjhReJqNMhv148enYhiSHFEbF`)
- **Automated & manual DCA buys** with AI-assisted / metric-based asset ranking and optional BYOK keys (TypeSafe / xAI Grok) stored locally in the browser
- **Jupiter pricing & direct-route swaps** using Jupiter `/price/v3` and one `/swap/v2/build` request signed directly by the user's wallet
- **One-transaction full withdrawal** (`withdraw_usdc` with optional `close_user`) returning vault USDC directly to the owner's ATA
- **Multi-wallet support:** Phantom, Solflare, and Privy (email / Google embedded Solana wallets)
- **On-chain beta guard:** `ProgramConfig` PDA flag controls beta limits and cadence directly from RPC

## Built with Grok

Built and maintained by [Krzysztof Pazdyk](https://x.com/pazdykkrzysztof) (solo product founder, [Superteam Poland](https://x.com/SuperteamPOL/status/2125863273429864701) member) using **Grok Build** and a multi-agent **Grok Bot** engineering workflow.

## Tech Stack

- **Frontend:** Next.js 16 (static export), React 19, TypeScript, Tailwind CSS 4, Recharts
- **Solana:** `@coral-xyz/anchor`, `@solana/web3.js`, `@solana/kit`, `@solana/spl-token`
- **Wallets:** Solana Wallet Adapter (Phantom, Solflare) + `@privy-io/react-auth`

## Local Development

```bash
npm ci
cp .env.example .env.local
npm run dev
```

### Build, Lint & Test

```bash
npm run lint
npm test
npm run build
```

## Mainnet Configuration & Deployment

Production builds require `NEXT_PUBLIC_CLUSTER=mainnet`, `NEXT_PUBLIC_PREDCA_PROGRAM_ID`, `NEXT_PUBLIC_USDC_MINT`, an HTTPS Helius RPC endpoint (`NEXT_PUBLIC_RPC_URL`, then `NEXT_PUBLIC_SOLANA_RPC`), and runtime API/keeper URLs (`NEXT_PUBLIC_DCA_API_URL`, `NEXT_PUBLIC_KEEPER_URL`).

Production mainnet uses only a dedicated frontend Helius key restricted to the Allowed Domain `predca.app`. That key must differ from the keeper's `HELIUS_RPC_URL`. Inject `NEXT_PUBLIC_RPC_URL` and `NEXT_PUBLIC_SOLANA_RPC` only at build time, and never commit either value. The frontend does not read `HELIUS_RPC_URL`. Domain restriction is set in the Helius dashboard and cannot be read from this repository.

Deployment runs manually via GitHub Actions (**Actions → Deploy GitHub Pages → Run workflow** on `main` using `.github/workflows/pages.yml`); merging to `main` does not publish automatically.
