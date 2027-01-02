"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  getLocaleServerSnapshot,
  getLocaleSnapshot,
  subscribeLocale,
  writeStoredLocale,
  type Locale,
} from "@/lib/locale-store";
import {
  NUMBER_LOCALE_FALLBACK,
  formatGrouped,
  readBrowserNumberLocale,
  subscribeNumberLocale,
  syncNumberLocale,
} from "@/lib/number-format";

export type { Locale };
export { DEFAULT_LOCALE, LOCALE_STORAGE_KEY };

type Dict = Record<string, string>;

const pl: Dict = {
  "nav.brand": "PreStocks·DCA",
  "nav.overview": "Overview",
  "nav.settings": "Ustawienia",
  "nav.history": "Historia",
  "nav.selectWallet": "Zaloguj",
  "connect.title": "Połącz portfel",
  "connect.close": "Zamknij",
  "connect.privy": "Privy",
  "connect.privyHint": "E-mail / Google · osobny adres",
  "connect.disconnect": "Rozłącz",
  "connect.change": "Zmień portfel",
  "connect.busy": "Łączenie…",
  "connect.detected": "Wykryty",
  "connect.notDetected": "Nie wykryto",
  "connect.notReady": "Ten portfel nie jest wykryty w tej przeglądarce.",
  "connect.failed": "Nie udało się połączyć.",
  "connect.timeout": "Połączenie trwało zbyt długo. Spróbuj ponownie.",
  "privy.login": "Zaloguj e-mail / Google (Privy)",
  "privy.connect": "Połącz portfel Privy",
  "privy.connected": "Privy {address}",
  "privy.busy": "Privy…",
  "privy.signWait":
    "Zatwierdź i zamknij okno Privy, żeby wysłać transakcję",
  "privy.signSuccessHeader": "Podpisano. Kliknij Close, aby wysłać.",
  "privy.signSuccessDescription":
    "To jeszcze nie jest wysłanie. Środki nie zostały ruszone.",
  "privy.blockhashExpired":
    "Transakcja nie została wysłana. Środki nie zostały ruszone. Spróbuj ponownie i szybciej zamknij okno Privy.",

  "overview.title": "Overview",
  "overview.maxDepositHint": "Maks. wpłata: {amount} (saldo portfela)",
  "overview.maxWithdrawHint": "Maks. wypłata: {amount} (saldo vaulta)",
  "overview.disconnectedHint":
    "Portfel odłączony — podłącz wallet, by zobaczyć salda on-chain.",
  "overview.noMintHint":
    "Ustaw NEXT_PUBLIC_USDC_MINT na lokalny mock mint.",
  "overview.rpcStale": "ostatni odczyt",
  "overview.clusterNotDevnet":
    "Uwaga: nieoczekiwana sieć, genesis RPC = {genesis}. Sprawdź sieć / RPC.",

  "faucet.button": "Weź 1000 USDC + 0.1 SOL (demo)",
  "faucet.busy": "Wysyłam USDC + SOL…",
  "faucet.confirming": "Czekam na potwierdzenie…",
  "faucet.arrived": "Środki dotarły.",
  "faucet.unconfirmed": "Nie potwierdzono w czasie — sprawdź saldo za chwilę, nie klikaj ponownie.",
  "faucet.success": "Wysłano 1000 USDC + 0.1 SOL do portfela (demo) · sig {sig}.",
  "faucet.nextSteps": "Następnie: Wpłać do vaulta (≥ budżet dzienny) + Wygeneruj rekomendacje — wtedy Dokonaj zakupu się odblokuje.",
  "faucet.error": "Faucet: {error}",
  "faucet.needWallet": "Podłącz portfel, by wziąć demo USDC + SOL.",

  "predca.title": "Twoje konto DCA",
  "predca.refresh": "Odśwież",
  "predca.loading": "Ładowanie…",
  "predca.budget": "Budżet dzienny",
  "predca.budgetOnChain": "on-chain {amount}",
  "predca.vault": "Vault",
  "predca.depositTitle": "Wpłata",
  "predca.withdrawTitle": "Wypłata",
  "predca.deposit": "Wpłać",
  "deposit.sending": "Wysyłam wpłatę…",
  "deposit.interrupted":
    "Odświeżenie przerwało oczekiwanie na wpłatę. Sprawdź saldo vaulta.",
  "deposit.feeHint":
    "Automatyczny zakup: 0,1% kupowanej kwoty + koszt sieci Solana (maks. 0,10 USD).",
  "predca.withdraw": "Wypłać",
  "withdraw.sending": "Wysyłam…",
  "predca.withdrawAll": "Wypłać wszystko",
  "predca.withdrawAllClose": "Wypłać i zamknij konto",
  "predca.withdrawAllPreview": "≈ {amount} USDC",
  "predca.withdrawSolNeed":
    "Do podpisu potrzeba ok. {need} SOL (opłata sieciowa ≈ {fee} SOL + ≈ {ata} SOL na konto USDC, jeśli go nie masz)",
  "predca.withdrawSolLow":
    "Za mało SOL: potrzeba {need} SOL, masz {have} SOL (≈ {fee} SOL opłaty + ≈ {ata} SOL na założenie konta USDC, jeśli go nie masz)",
  "predca.withdrawPrestocksNote":
    "Tokeny PreStocks są już w Twoim portfelu — nie ma ich w vault. Wypłata dotyczy tylko USDC.",
  "predca.withdrawEmptyHint": "Vault jest pusty",
  "predca.withdrawBalanceChanged":
    "Saldo vaulta zmieniło się w trakcie — wczytałem je ponownie i próbuję jeszcze raz; potwierdź w portfelu",
  "predca.withdrawBalanceRace":
    "Saldo zmienia się zbyt szybko — spróbuj ponownie za chwilę",
  "predca.withdrawRunInProgress": "Trwa zakup — spróbuj za chwilę",
  "predca.rpcActionHint": "Nieaktywne — brak połączenia z RPC. Kliknij Odśwież.",
  "predca.hintNoAta":
    "Brak USDC w portfelu — pobierz je z faucetu przed wpłatą.",
  "predca.hintZeroUsdc":
    "Saldo USDC wynosi 0 — pobierz je z faucetu przed wpłatą.",
  "predca.initBudget": "Budżet dzienny (USDC)",
  "predca.initialize": "Initialize",
  "predca.waiting": "Czekam…",
  "predca.initHint":
    "Pierwsza wpłata = initialize_user + deposit w jednej tx. Budżet dzienny bierze się z Ustawień (ta sama kwota). Zmień go w Ustawieniach, potem wpłać USDC z portfela.",
  "predca.rentHint":
    "Hint: init tworzy UserConfig i konto vaulta — potrzebujesz ~0.002–0.003 SOL na rent (opłata konta).",
  "predca.ataReserveHint":
    "Każdy kolejny ticker wymaga jednorazowej rezerwy ok. 0.083 USDC na ATA, zwracanej przy zamknięciu tego ATA.",
  "predca.depositUnavailable":
    "Wpłata niedostępna ({reason}). Podłącz portfel z mintem USDC, by wpłacić.",
  "predca.status.loading": "ładowanie…",
  "predca.status.no_mint": "brak mint",
  "predca.status.disconnected": "brak portfela",
  "predca.status.error": "błąd",
  "predca.lastRun": "Ostatni zakup",
  "predca.runMintAddress": "Adres mintu: {mint}",

  "tile.sol": "SOL",
  "tile.usdcWallet": "USDC (portfel)",
  "tile.portfolioPreStock": "Wartość portfela PreStock",

  "holdings.titleOnChain": "Alokacja",
  "holdings.titleOffline": "Alokacja holdings (offline)",
  "holdings.titleDisconnected": "Alokacja holdings",
  "holdings.emptyConnected":
    "Brak niezerowych sald PreStock — wykonaj zakup lub czekaj na mint.",
  "holdings.empty": "Brak holdings.",
  "holdings.emptyDisconnected": "Podłącz portfel, by zobaczyć holdings on-chain.",
  "holdings.allocation": "alokacja",
  "holdings.share": "udział",

  "top3.title": "Top-3 · rekomendacje",
  "top3.titleLive": "Top-3 · ranking (live)",
  "top3.restored": "z {time}",
  "btn.generate": "Wygeneruj rekomendacje",
  "btn.generating": "Generuję…",
  "btn.purchase": "Dokonaj zakupu",
  "btn.confirm": "Potwierdź",
  "btn.cancel": "Anuluj",
  "btn.buying": "Kupuję…",
  "btn.waiting": "Czekam na potwierdzenie…",
  "btn.txPending": "Transakcja…",
  "empty.generateTips": "Kliknij Wygeneruj rekomendacje.",
  "empty.connectWallet": "Podłącz portfel, potem wygeneruj rekomendacje.",

  "msg.noTop3Proxy": "Proxy /rank nie zwróciło top3.",
  "msg.noTypesafeKey": "Brak TYPESAFE_API_KEY w Ustawieniach",
  "msg.tooFewProducts": "Za mało produktów PreStocks do rankingu (<3).",
  "purchase.disabled.tx": "Transakcja w toku…",
  "purchase.disabled.noRecs": "Zakup nieaktywny — najpierw kliknij Wygeneruj rekomendacje (top-3).",
  "purchase.disabled.notReady": "Zakup nieaktywny — najpierw wpłać USDC na Overview (konto powstaje z wpłatą).",
  "purchase.disabled.rpcError": "Zakup nieaktywny — brak połączenia z RPC. Kliknij Odśwież.",
  "purchase.confirmBudget": "Zmienię budżet on-chain z {from} na {to} i kupię. Potwierdzić?",
  "beta.manualAmount": "Kwota ręcznego zakupu",
  "beta.manualSplit": "Łącznie {total} USD na bieg, {each} USD na akcję.",
  "beta.manualZero": "Podaj kwotę ręcznego zakupu większą od zera.",
  "beta.autoOver": "automat nie kupi: budżet powyżej {max} USD; obniż go albo wyłącz automat",
  "beta.clamped": "Budżet automatu obcięty do {max} USD.",
  "beta.enableSet": "Ustaw {max} USD i włącz automat",
  "beta.enableKeep": "Zostaw budżet, nie włączaj automatu",
  "purchase.disabled.vaultLow": "Zakup nieaktywny — vault ma {have}, potrzeba ≥ {need}. Wpłać z portfela (faucet zasila portfel, nie vault).",
  "purchase.disabled.generic": "Zakup nieaktywny — sprawdź vault, ranking i status Predca.",
  "tx.recheck": "Sprawdź ponownie",
  "tx.rechecking": "Sprawdzam…",
  "dup.warn": "Poprzednia {action} ({amount}) jest jeszcze niepotwierdzona i może wejść. Wysłać drugą?",
  "dup.sendAnyway": "Wyślij mimo to",
  "dup.action.deposit": "wpłata",
  "dup.action.withdraw": "wypłata",
  "dup.action.buy": "zakup",
  "dup.prevConfirmed": "Poprzednia {action} weszła. Kliknij ponownie, aby wysłać nową.",
  "msg.noRecs": "Brak rekomendacji do zakupu.",
  "msg.vaultLowOnChain":
    "Za mało USDC w vault (on-chain): {have} < {need}.",
  "msg.purchaseOk":
    "Zakup on-chain OK · sig {sig}… · ${amount} z vault → {tokens}",
  "buy.preview": "≈ {legs}",
  "buy.previewLeg": "{tokens} {name} po {price}",
  "buy.stepAta": "Krok 1/2: tworzę konta tokenów (podpis)",
  "buy.stepBuy": "Krok 2/2: zakup (podpis)",
  "buy.ataCreatedNoVault":
    "Konta tokenów zostały utworzone, ale zakup nie przeszedł. Środki z vaulta nie zostały ruszone.",
  "buy.ataUnconfirmedNoBuy":
    "Konta tokenów nie zostały potwierdzone. Zakup nie został wysłany. Środki z vaulta nie zostały ruszone.",
  "tx.ok.initDeposit": "Zainicjalizowano Predca + wpłacono ${amount} do vault.",
  "tx.ok.deposit": "Wpłacono ${amount} do vault.",
  "tx.ok.withdraw": "Wypłacono ${amount} z vault.",
  "tx.ok.budget": "Zapisano budżet dzienny on-chain.",
  "tx.ok.deposits": "Zwrócono kaucje.",
  "tx.ok.exclusions": "Zapisano wykluczenia on-chain.",
  "tx.ok.admin": "Zapisano zmianę listy tokenów on-chain.",
  "tx.ok.rent_cap": "Zapisano limit rentu on-chain.",
  "tx.ok.buyConfirmed": "Zakup on-chain potwierdzony: ${amount} z vault.",
  "tx.ok.buyConfirmedShort": "Zakup on-chain potwierdzony.",
  "tx.ok.simulateBuy":
    "Zakup on-chain: ${amount} z vault → ⅓ na {names}.{preview}",
  "tx.buyPreviewLeg": "≈ {tokens} {name} po ${price}",
  "tx.err.noBuyIx": "Brak instrukcji zakupu.",
  "tx.err.rejected": "Transakcja odrzucona. {signature}",
  "tx.err.rejectedShort": "Transakcja odrzucona.",
  "msg.purchaseFail":
    "Zakup nieudany — szczegóły w sekcji Predca powyżej (czerwony komunikat).",
  "msg.purchasePending":
    "Zakup wysłany, sieć jeszcze nie potwierdziła · {sig} {url}. Nie wysyłaj drugi raz.",
  "msg.updatingBudget": "Aktualizuję budżet on-chain…",
  "msg.budgetSyncFail":
    "Nie udało się zaktualizować budżetu on-chain przed zakupem.",
  "msg.predcaNotReady":
    "Predca nie jest gotowe — wpłać USDC na Overview (konto powstaje z wpłatą), potem zakup on-chain.",
  "msg.vaultLowMock":
    "Za mało USDC w vault (mock): {have} < {need}.",
  "msg.purchaseOffline":
    "Zakup zapisany (offline mock): ${amount} z vault → ⅓ na {tokens}",
  "msg.connectForPurchase":
    "Podłącz portfel i wpłać USDC na Overview, by kupować on-chain.",
  "msg.purchaseError": "Nie udało się wykonać zakupu.",
  "msg.autoNoRecs": "Auto-zakup: ranking nie zwrócił top-3.",

  "auto.status.off": "Auto-zakup wyłączony — włącz w Ustawieniach.",
  "auto.status.next": "Następny automatyczny zakup z vaulta: {when}",
  "auto.status.due":
    "Auto-zakup zaległy — ranking i zakup z vaulta odpalą się same.",
  "auto.status.ranking": "Auto-zakup: generuję ranking (Grok→Jev)…",
  "auto.status.buying":
    "Auto-zakup: pierwszy zakup — podpisz transakcję w portfelu.",
  "auto.status.buyingKeeper":
    "Auto-zakup: system zakupów kupuje z vaulta (bez podpisu portfela).",
  "auto.status.keeperDown":
    "Automat zakupów niedostępny (tunel lub usługa). UI nie kupuje sam — spróbuj później lub sprawdź połączenie.",
  "auto.status.ok":
    "Automatyczny zakup OK · ${amount} z vault → {tokens}",
  "auto.status.okWithNext":
    "Automatyczny zakup OK · ${amount} z vault → {tokens} · następny zakup: {nextBuy}",
  "auto.status.vaultLow":
    "Za mało środków w vaulcie (potrzeba {need} USDC).",
  "auto.status.vaultLowFee":
    "Za mało środków w vaulcie (potrzeba {need} USDC, w tym opłata {fee} USD).",
  "auto.status.queued":
    "Zakup automatyczny czeka na warunki startu.",
  "auto.status.needWallet":
    "Podłącz portfel, żeby włączyć automat zakupów (wystarczy pubkey — zakup zrobi bot).",
  "auto.status.notReady":
    "Najpierw wpłać USDC na Overview — konto Predca powstaje razem z pierwszą wpłatą.",
  "auto.status.stillLoading":
    "Predca jeszcze się ładuje — spróbuj włączyć auto-zakup za chwilę.",
  "auto.status.needVault":
    "Najpierw wpłać USDC do vaulta na Overview. Auto-zakup startuje, gdy vault ma środki.",
  "auto.status.error": "Auto-zakup nieudany: {reason}",
  "auto.error.fallback": "Auto-zakup nieudany. Spróbuj ponownie później.",
  "auto.error.insufficient": "Za mało środków na auto-zakup.",
  "auto.error.queued": "Zakup automatyczny czeka na warunki startu.",
  "auto.error.rejected": "Odrzucono prośbę w portfelu.",
  "auto.error.slippage": "Cena się zmieniła. Spróbuj ponownie później.",
  "auto.error.network": "Problem z siecią. Spróbuj ponownie później.",
  "auto.error.simulation": "Symulacja transakcji nie powiodła się.",
  "auto.error.jevNoKey":
    "Brak klucza Jev (TypeSafe). Wklej go w Ustawieniach i włącz auto-zakup ponownie.",
  "auto.error.jevKeyRejected":
    "Jev odrzucił klucz TypeSafe. Sprawdź klucz w Ustawieniach.",
  "auto.error.jevUnavailable":
    "Jev niedostępny, zakup nie został wysłany. Spróbuj później.",
  "auto.error.spendLimit":
    "Budżet dzienny przekracza limit wydatków automatu zakupów.",
  "auto.error.predca.6000": "Brak uprawnień (Unauthorized).",
  "auto.error.predca.6001": "Kwota musi być większa od zera.",
  "auto.error.predca.6002": "Niewystarczające saldo w vault.",
  "auto.error.predca.6003": "Nieprawidłowy budżet dzienny (musi być > 0).",
  "auto.error.predca.6004": "Ten numer zakupu jest zajęty. Spróbuj ponownie.",
  "auto.error.predca.6005": "Mint authority musi być PDA mint_auth programu.",
  "auto.error.predca.6006": "Mint nie zgadza się z kontem w instrukcji.",
  "auto.error.predca.6007": "Duplikaty mintów w top-3.",
  "auto.error.predca.6008": "Za wcześnie na kolejny zakup (TooSoon).",
  "auto.error.predca.6009": "Brak ceny dla tokena — automat zakupów jeszcze jej nie ustawił.",
  "auto.error.predca.6010":
    "Cena tokena jest nieaktualna. Automat zakupów odświeża ceny co kilka minut — spróbuj za chwilę.",
  "auto.error.predca.6011": "Nieprawidłowa cena tokena.",
  "auto.error.predca.6012": "Nieprawidłowe parametry ceny.",
  "auto.error.predca.6013": "Zmiana ceny jest zbyt duża.",
  "auto.error.predca.6014": "Przepełnienie obliczeń ceny.",
  "auto.error.predca.6015":
    "Kwota tokena zaokrągliła się do zera — cena jest zbyt wysoka względem budżetu.",
  "auto.error.predca.6016": "Spadek USDC w vaultcie nie zgadza się z kwotą nogi.",
  "auto.error.predca.6017": "Zakup został zastąpiony innym zakupem. Odśwież kartę.",
  "auto.error.predca.6018": "Ta noga jest już kupiona.",
  "auto.error.predca.6019": "Numer nogi musi być 0, 1 albo 2.",
  "auto.error.predca.6020": "Ten zakup nie pasuje do otwartego. Odśwież kartę.",
  "auto.error.predca.6021": "Najpierw wstrzymaj zakupy, potem zamknij konfigurację.",
  "auto.error.predca.6022": "Ten token nie jest na liście PreStocks.",
  "auto.error.predca.6023": "Zakup został zastąpiony innym zakupem. Odśwież kartę.",
  "auto.status.enablePending":
    "Automat zakupów jeszcze kończy włączanie. Zaczekaj — nie wysyłaj drugiego włączenia.",
  "auto.status.enableUnknown":
    "Nie wiadomo, czy automat zakupów skończył włączanie. Sprawdź status auto-zakupu.",
  "auto.status.backoff":
    "Zakup automatyczny czeka na warunki startu.",
  "auto.banner.ranking": "Zakup z vaulta: ranking…",
  "auto.banner.buying":
    "Zakup z vaulta: automat zakupów (bez podpisu w karcie).",
  "auto.banner.confirming":
    "Zakup z vaulta: czekam na potwierdzenie transakcji.",

  "settings.title": "Ustawienia",
  "settings.weeklyAmount": "Budżet dzienny (USDC)",
  "settings.weeklyInvalid": "Podaj kwotę ≥ 1 USDC, max 2 miejsca po przecinku.",
  "settings.weeklyAtEnable":
    "Zapis lokalny od razu (bez portfela — do pierwszego połączenia). Bez konta Predca kwota on-chain powstaje przy wpłacie na Overview.",
  "settings.budgetNeedsDeposit":
    "Budżet lokalny jest zapisany. Kwota on-chain pojawi się po wpłacie USDC na Overview.",
  "settings.autoWeekly": "Automatyczne zakupy z vaulta",
  "settings.autoWeeklyHint":
    "Domyślnie wyłączone. Włączenie bierze kwotę z pola powyżej i od razu kupuje 3 PreStock. Harmonogram automatu: w becie co 1 h, po becie raz dziennie. Późniejszych zakupów nie musisz już potwierdzać.",
  "settings.serviceFee": "Automatyczny zakup: 0,1% kupowanej kwoty + koszt sieci Solana (maks. 0,10 USD).",
  "settings.autoWeeklyFeeTerms":
    "Automatyczny zakup: 0,1% kupowanej kwoty + koszt sieci Solana (maks. 0,10 USD).",
  "settings.autoWeeklyConfirmTitle": "Włączyć automatyczne zakupy z vaulta?",
  "settings.autoWeeklyConfirmBody":
    "Kontynuacja podzieli ${amount} z vaulta po równo na 3 spółki PreStock. Dostaniesz różną liczbę akcji, zależnie od ceny każdej. Ta transakcja uruchamia harmonogram automatu. Późniejszych zakupów nie musisz już potwierdzać.",
  "settings.autoWeeklyConfirmOk": "Kontynuuj",
  "settings.autoWeeklyConfirmCancel": "Anuluj",
  "settings.autoBuyKeeperUnreachable":
    "Auto-zakup: system zakupów nieosiągalny, stan nieznany",
  "settings.keeperLogin": "Zaloguj portfelem",
  "settings.prefsKeeperChanged":
    "Ustawienia w systemie zakupów zmieniły się – wczytano je, sprawdź i zapisz ponownie",
  "settings.jevKeySaved": "Klucz zapisany w systemie zakupów",
  "settings.keeperModeLive": "Tryb: Live (prawdziwe zakupy)",
  "settings.keeperModeDryRun": "Tryb: Dry-run (bez transakcji)",
  "settings.keeperModeUnknown": "Tryb automatu zakupów: nieznany",
  "settings.weeklySplit":
    "Po równo na 3 spółki z top-3 (~${amount} na każdą; liczba akcji zależy od ceny)",
  "settings.onChainBudget": "· on-chain:",
  "settings.saveLocal": "Zapisz lokalnie",
  "settings.savedLocal": "Zapisano lokalnie (brak portfela)",
  "settings.noMint": "Brak NEXT_PUBLIC_USDC_MINT",
  "settings.saveOnChain": "Zapisz budżet on-chain",
  "settings.savingOnChain": "Zapis on-chain…",
  "settings.connectForBudget":
    "Podłącz portfel. Budżet lokalny zapisuje się od razu; on-chain dopiero po wpłacie na Overview.",
  "settings.saved": "· zapisano ✓",
  "settings.cleared": "· wyczyszczono ✓",
  "settings.exclusions": "Wykluczenia",
  "settings.purchaseFilters": "Filtry zakupu",
  "settings.buyDespiteIpo": "Kup PreStock mimo odbytego IPO",
  "settings.deadlineInvalid": "Dopuszczaj tokeny z terminem ważności",
  "settings.deadlineInvalidHint": "Po upływie terminu program ich już nie kupi.",
  "settings.ipoPremium": "Premia IPO ma znaczenie (uwzględniaj różnicę wyceny tokenu względem rynku, np. −20% / +34%).",
  "settings.noData": "brak danych",
  "settings.noDataTooltip": "PreStocks API nie podaje jeszcze tych danych — przełącznik nic nie zmienia.",
  "settings.dataKnown": "Dane: {list}",
  "settings.dataUnknown": "Brak danych: {names} — te spółki nie są filtrowane.",
  "settings.dataStale": "Nieaktualne (> 7 dni): {names}.",
  "settings.ipoListed": "notowana {date}",
  "settings.ipoAnnounced": "IPO planowane {date}",
  "settings.deadlineOn": "termin {date}",
  "settings.checkedOn": "sprawdzono {date}",
  "settings.prefsDirtyHint":
    "Zmieniono ustawienia. Aby zapisać je w systemie zakupów, trzeba podpisać wiadomość w portfelu.",
  "settings.prefsSignSave": "Podpisz i zapisz",
  "settings.prefsSignSaving": "Podpisywanie…",
  "settings.prefsConnectWallet": "Podłącz portfel, aby podpisać i zapisać",
  "settings.prefsSignNeedWallet": "Podłącz portfel z signMessage, aby zapisać",
  "settings.prefsSignFailed": "Nie udało się zapisać (podpis lub system zakupów).",
  "settings.prefsSignOk": "Zapisano w systemie zakupów ✓",
  "settings.prefsLoading": "Wczytywanie ustawień systemu zakupów…",
  "settings.byokTitle": "BYOK — własne klucze API (Bring Your Own)",
  "settings.byokIntro":
    "Klucz demo Jev jest wpisany. Wklej własny, żeby go zastąpić.",
  "settings.byokIntroEmpty": "Wklej klucz TypeSafe (Jev).",
  "settings.typesafeLabel":
    "(Jev) — klucz demo jest wpisany; wklej własny, żeby go zastąpić",
  "settings.typesafeLabelEmpty": "(Jev) — wklej klucz TypeSafe",
  "settings.xaiLabel":
    "/ Grok — opcjonalny klucz klienta do analizy Grok (wysyłany do API rankingu); pusty = sam Jev. Jev bierze klucz TypeSafe z pola powyżej.",
  "settings.show": "Pokaż",
  "settings.hide": "Ukryj",
  "settings.saveKeys": "Zapisz klucze w localStorage",
  "settings.keysSaved": "Zapisano w localStorage ✓",
  "settings.byokSaveFailed": "Nie udało się zapisać kluczy w tej przeglądarce.",

  "history.title": "Historia",
  "history.connectHint":
    "Podłącz portfel, aby zobaczyć historię zakupów.",
  "history.noRuns":
    "Brak historii zakupów — wykonaj pierwszy zakup.",
  "history.notReady":
    "Predca nie jest gotowe — wpłać USDC na Overview, potem pojawią się przebiegi.",
  "history.fetchError": "Nie udało się pobrać historii",
  "history.staleRuns": "Ostatni odczyt — RPC niedostępne, dane mogą być nieaktualne.",
  "history.loading": "Ładowanie historii on-chain…",
  "history.runMeta": "Run #{index} · budżet ~{budget} · slot {slot}",
  "history.runMetaUnknown": "Run #{index} · budżet {unknown} · slot {slot}",
  "history.origin.auto": "auto",
  "history.origin.manual": "ręczny",
  "history.buyPrice": "po {price} · {units} szt.",
  "history.legPnl": "teraz {value} · {pnl}",
  "history.runPnl": "PnL: {pnl}",
  "history.fee": "opłata {fee} USD",
  "history.showOlder": "Pokaż starsze",
  "history.previousAccount": "poprzednie konto",
  "account.updating":
    "Aktualizujemy Twoje konto. Wpłaty, wypłaty i zakupy wrócą za chwilę. Środki są bezpieczne.",
  "tx.err.runIndexMoved":
    "Inny zakup właśnie się zakończył. Odśwież i spróbuj ponownie.",
  "tx.err.vaultNotEmpty": "W vaultcie zostały środki. Odśwież i spróbuj ponownie.",
  "settings.closeTitle": "Zamknij konto",
  "settings.closeBody":
    "Wszystkie USDC z vaultu wrócą do portfela. Konto i vault zostaną zamknięte, a opłata za ich utworzenie wróci do portfela.",
  "settings.closeRefund": "zwrot opłaty za konto: {amount} SOL",
  "settings.closeTokensStay": "Tokeny zostają w Twoim portfelu.",
  "settings.closeConfirm": "Zamknij konto",
  "settings.closeCancel": "Anuluj",
  "settings.closeAfterUpdate": "Dostępne po aktualizacji konta",

  "positions.title": "Pozycje",
  "positions.col.asset": "Aktywo",
  "positions.col.units": "Jednostki",
  "positions.col.price": "Cena teraz",
  "positions.col.value": "Wartość",
  "positions.col.avgBuy": "Śr. cena zakupu",
  "positions.col.pnl": "Zysk/strata",
  "positions.noData": "brak danych",
  "positions.atCost": "po koszcie (zakup 1:1 sprzed v2)",
  "positions.legacyHint":
    "Wcześniejsze zakupy mintowały tokeny 1:1 do USDC — wyceniamy je po koszcie.",
  "positions.mismatch": "Saldo tokenów różni się od historii zakupów.",
  "positions.outsideApp": "spoza aplikacji",
  "positions.outsideAppCount": "w tym {units} spoza aplikacji",
  "runPrice.loading": "dane o cenie zakupu się ładują",
  "runPrice.unknown": "—",
  "balances.warning":
    "Salda tokenów chwilowo niedostępne — pokazuję poprzednie. Odśwież za chwilę.",
  "portfolio.staleHint":
    "Wartość portfela może być nieaktualna do czasu odczytu sald.",
  "rpc.timeoutWarning":
    "RPC odpowiada zbyt wolno — pokazuję poprzednie dane. Spróbuję ponownie automatycznie.",

  "prices.stale": "ceny: ostatni odczyt · {time}",
  "prices.unavailable": "Ceny chwilowo niedostępne — wartości po koszcie.",
  "prices.suspect": "niepewna cena",
  "prices.lowLiquidity": "niska płynność",
  "prices.multiplier": "zmiana mnożnika tokena",
  "prices.panelTitle": "Ceny tokenów vs wycena spółek",
  "prices.col.company": "Spółka",
  "prices.col.price": "Cena (USD)",
  "prices.col.premium": "Token vs wycena spółki",
  "prices.col.status": "Status",
  "prices.loading": "Ładowanie cen…",
  "prices.lastRead": "ostatni odczyt · {time}",
  "prices.refresh": "Odśwież ceny",

  "pnl.title": "Profit and loss",
  "pnl.total": "Łącznie",
  "pnl.atCostValue": "Wartość po koszcie: {value}",
  "pnl.legacyNote": "PnL dostępny dla zakupów po cenie rynkowej (wkrótce).",
  "pnl.partialNote": "PnL tylko dla zakupów po cenie rynkowej; część pozycji po koszcie.",
  "pnl.noPriceNote": "Część zakupów po cenie rynkowej nie ma teraz ceny — PnL pominięty.",
  "pnl.details": "Dodatkowe informacje",
  "pnl.hideDetails": "Ukryj dodatkowe informacje",

  "premium.label": "Token vs wycena spółki",
  "premium.noData": "Token vs wycena: brak danych",
  "premium.above": "{pct} drożej niż wycena",
  "premium.below": "{pct} taniej niż wycena",
  "premium.atValuation": "{pct} — tyle, ile wycena",
  "premium.tooltip": "Różnica między ceną tokena a wyceną spółki z PreStocks",
  "premium.spacex.label": "zniżka vs SPCXx",
  "premium.spacex.value": "zniżka vs SPCXx {pct}",
  "premium.spacex.premiumLabel": "premia vs SPCXx",
  "premium.spacex.premium": "premia vs SPCXx {pct}",
  "premium.spacex.noData": "brak danych",
  "premium.spacex.tooltip":
    "Wartość dodatnia to premia vs SPCXx, ujemna to zniżka vs SPCXx. Różnica obejmuje 6-miesięczny lockup akcji bazowych (do ok. 12.12.2026) i opłatę konwersji ok. 1%, więc nie jest czystą premią IPO. Token PreStocks SPACEX wygasa 12.03.2027 23:59 UTC.",
  "premium.estimate": "szacunek",

  "tx.priorSession": "Transakcja z poprzedniej sesji weszła: {kind} {tail}",
  "tx.kind.budget": "zmiana budżetu",
  "tx.kind.deposits": "odzysk kaucji",
  "tx.kind.exclusions": "zmiana wykluczeń",
  "tx.kind.admin": "zmiana listy tokenów",
  "tx.kind.rent_cap": "zmiana limitu rentu",
  "tx.sessionCheck": "Sprawdzam transakcję z poprzedniej sesji…",
  "tx.err.connectWallet": "Podłącz portfel.",
  "tx.err.noUsdcMint": "Brak NEXT_PUBLIC_USDC_MINT. Ustaw mock mint ({mint}).",
  "tx.err.depositPositive": "Kwota depozytu musi być > 0.",
  "tx.err.firstDepositBudget": "Przy pierwszej wpłacie ustaw budżet dzienny > 0 (init + deposit w jednej tx).",
  "tx.err.predcaNotInit": "Predca nie jest zainicjalizowane. Zrób pierwszą wpłatę (Wpłać) — init + deposit w jednej tx.",
  "tx.err.withdrawPositive": "Kwota wypłaty musi być > 0.",
  "tx.err.budgetPositive": "Budżet dzienny musi być > 0.",
  "tx.err.missingMints": "Brak mapowania mint dla: {names}.",
  "tx.err.needThreeMints": "Potrzebne dokładnie 3 tokeny top-3 z mapowaniem mint.",
  "tx.err.noFreeRunIndex": "Brak wolnego numeru zakupu (limit skanu). Odśwież i spróbuj ponownie.",
  "tx.err.buyInFlight": "Zakup już w toku.",
  "tx.err.invalidAmount": "Nieprawidłowa kwota",
  "tx.err.unknown": "Nieznany błąd",
  "tx.err.walletRejected": "Transakcja odrzucona w portfelu.",
  "tx.err.rpcDown": "Brak połączenia z RPC (sprawdź NEXT_PUBLIC_RPC_URL).{detail}",
  "tx.err.insufficientMock": "Brak USDC na wpłatę — pobierz je z faucetu i spróbuj ponownie.",
  "tx.err.missingAta": "Brak USDC w portfelu — pobierz je z faucetu przed wpłatą.",
  "tx.err.lowWalletUsdc": "Saldo USDC w portfelu nie wystarcza — pobierz je z faucetu przed wpłatą.",
  "tx.vaultLag": "Potwierdzono on-chain; saldo odświeża się. Odśwież Overview albo sprawdź transakcję w explorerze.",
  "tx.sigUnconfirmed": "Nie potwierdzono podpisu transakcji. Sprawdź explorer.",
  "tx.unconfirmedTimeout": "Transakcja wysłana. Sieć jeszcze nie potwierdziła — nie wysyłaj jej drugi raz. Sprawdź podpis w explorerze.",
  "tx.confirmStillPending": "Brak potwierdzenia transakcji.",
  "tx.failedExpired": "Transakcja nie dotarła do sieci (blockhash wygasł) — możesz spróbować ponownie.",
  "tx.unresolved": "Transakcja niepotwierdzona — sprawdź w explorerze. Nie wysyłaj tej samej operacji, dopóki status się nie wyjaśni.",
  "predca.rpcReadError": "Brak połączenia z RPC — nie udało się odczytać konta. Dane mogą być nieaktualne. Kliknij Odśwież.",
  "msg.vaultLow": "Za mało USDC w vault: {have} < {need}.",
  "privy.missingWallet": "Brak portfela Privy.",
  "privy.noSignedTx": "Privy nie zwrócił podpisanej transakcji.",
  "privy.noSignatureBytes": "Privy nie zwrócił bajtów podpisu.",
  "privy.notReadyToSign": "Portfel Privy nie jest gotowy do podpisu.",
  "privy.signNotReady": "Portfel Privy jest wybrany, ale podpis jeszcze nie jest gotowy. Spróbuj ponownie.",
  "privy.boundary.title": "Privy przerwało ładowanie",
  "privy.boundary.body": "Strona została na miejscu. Sesja logowania mogła się zapisać — po ponowieniu wybierz Privy jeszcze raz, bez nowego kodu, jeśli e-mail jest już zalogowany.",
  "privy.boundary.retry": "Spróbuj ponownie",
  "auto.signRejected": "Podpis odrzucony: {error}",
  "auto.needSignMessage": "Portfel musi obsługiwać signMessage (włącz auto-buy wymaga podpisu).",
  "auto.weeklySaveFailed": "Nie udało się zapisać kwoty dziennej.",
  "rank.source.grokJev": "Źródło: PreStocks + AI (Grok+Jev)",
  "rank.source.jev": "Źródło: PreStocks + AI (Jev)",
  "rank.source.waiting": "Źródło: PreStocks + AI — czekam na ranking",
  "rank.source.noByok": "Źródło: PreStocks — brak klucza TypeSafe (wymagany do Jev)",
  "rank.err.hostedUnreachable": "Hosted Jev ({host}) nieosiągalny",
  "rank.err.noDryApi": "Adres API nie jest skonfigurowany — nie można wywołać API /run/dry.",
  "rank.err.noRankProxy": "Adres API nie jest skonfigurowany — nie można użyć proxy /rank.",
  "rank.err.noFaucet": "Adres API nie jest skonfigurowany — nie można użyć faucet /faucet/usdc.",
  "rank.err.faucetNotJson": "API /faucet/usdc HTTP {status} (nie-JSON)",
  "rank.err.hostedDown": "Hosted Jev niedostępny ({error}).",
  "rank.err.noApiNoProxy": "Adres API nie jest skonfigurowany i brak same-origin /api/jev — Jev nie może wystartować.",
  "rank.err.byokRequired": "Do rankingu Jeva potrzebny jest Twój klucz TypeSafe (w Ustawieniach).",
  "rank.err.jevUnavailable": "Ranking Jeva jest teraz niedostępny",
  "jev.proxyHint": "Jev niedostępny przez lokalny proxy /api/jev — uruchom npm run dev i sprawdź TYPESAFE_API_KEY.",
  "jev.proxyDown": "Jev proxy niedostępny ({error}). Uruchom aplikację przez npm run dev.",
  "jev.noProxy": "Brak proxy Jev (static Pages). Uruchom npm run dev, żeby Jev działał.",
  "jev.badKey": "Nieprawidłowy TYPESAFE_API_KEY (Jev 401).",
  "jev.noTypesafeKey": "Brak TYPESAFE_API_KEY — Jev nie może wybrać top-3.",
  "jev.unavailable": "Jev niedostępny ({error}).",
  "prestocks.skippedDirect": "pominięto bezpośrednie prestocks.com",
  "prestocks.corsProxy": "CORS zablokował prestocks.com w przeglądarce — użyto proxy API.",
  "prestocks.sessionFallback": "Nie udało się pobrać live PreStocks (CORS/sieć). Pokazuję ostatni udany fetch z tej sesji.",
  "prestocks.snapshotError": "Błąd PreStocks: {detail}. Brak danych.",

  "mainnet.feeDisclosure":
    "Tokeny PreStocks pobierają 1% opłaty przy każdym transferze, także przy zakupie (już uwzględnione w liczbie tokenów) i przy późniejszej sprzedaży lub przelewie.",
  "mainnet.risksTitle": "Ryzyka",
  "mainnet.risksBody":
    "Emitent PreStocks może wstrzymać transfery tokenów (pause) oraz ma stałego delegata (permanent delegate), który może przenieść lub spalić tokeny z każdego konta. Opłatę transferową emitent może zmienić.",
  "mainnet.risksAck": "Rozumiem",
  "mainnet.risksNeedAck": "Zaznacz „Rozumiem” przy ryzykach, zanim kupisz.",
  "mainnet.rentTitle": "Koszt założenia konta (zwrotny)",
  "mainnet.rentNote": "wraca w całości przy zamknięciu konta",
  "mainnet.activate": "Aktywuj token",
  "mainnet.activateHint": "{sol} SOL/token, wraca przy zamknięciu pustego konta tokena",
  "mainnet.closeEmpty": "Zamknij puste konta tokenów",
  "mainnet.closeBlocked":
    "Konto tokena ma saldo — zamknięcie jest niedostępne, aż saldo spadnie do zera.",
  "mainnet.priceUnavailable": "Cena niedostępna",
  "mainnet.slippage": "Cena zmieniła się bardziej niż dopuszczalne — spróbuj ponownie",
  "mainnet.paused": "Zakupy są chwilowo wstrzymane",
  "mainnet.partial": "Zakup częściowy",
  "mainnet.progress": "{done}/3 tokenów kupione",
  "mainnet.retry": "Ponów brakujące",
  "mainnet.previewTitle": "Podgląd zakupu",
  "mainnet.sign": "Podpisz",
  "mainnet.networkFee": "Opłata sieciowa",
  "mainnet.ataRent": "Kaucja konta tokena",
  "mainnet.feeIncluded": "zawiera 1% opłaty transferowej PreStocks",
  "mainnet.noDirectRoute":
    "Brak bezpośredniej trasy Jupitera dla tego tokena — zakup pominięty, spróbuj później.",
  "mainnet.jupiterSlippage":
    "Cena zmieniła się podczas zakupu i przekroczyła dozwolony poślizg (0,5%). Nic nie zostało kupione — spróbuj ponownie.",
  "mainnet.jupiterRoute":
    "Trasa Jupitera nie powiodła się (giełda zgłosiła błąd). Nic nie zostało kupione — spróbuj ponownie za chwilę.",
  "mainnet.purchaseUnknown": "Zakup nie powiódł się. Sprawdź historię i spróbuj ponownie.",
  "mainnet.buy.6000": "Brak uprawnień do tego zakupu.",
  "mainnet.buy.6001": "Kwota zakupu musi być większa od zera. Nic nie zostało kupione.",
  "mainnet.buy.6002": "Za mało USDC w vaultcie.",
  "mainnet.buy.6003": "Budżet dzienny jest nieprawidłowy.",
  "mainnet.buy.6004": "Tokeny w tym zakupie nie mogą się powtarzać.",
  "mainnet.buy.6005": "Za wcześnie na kolejny automatyczny zakup. Odczekaj wymagany odstęp od ostatniego biegu automatu.",
  "mainnet.buy.6006": "Obliczenie zakupu się nie powiodło. Spróbuj ponownie.",
  "mainnet.buy.6007": "Opłata przekracza ustalony limit.",
  "mainnet.buy.6008": "Portfel opłaty jest nieprawidłowy.",
  "mainnet.buy.6009": "Mint nie zgadza się z oczekiwanym USDC.",
  "mainnet.buy.6010": "W vaultcie zostały tokeny. Odśwież i spróbuj ponownie.",
  "mainnet.buy.6011": "Ten zakup został zastąpiony nowszym. Odśwież kartę i spróbuj ponownie.",
  "mainnet.buy.6012": "Zakupy są chwilowo wstrzymane",
  "mainnet.buy.6013": "Trasa swapu została odrzucona.",
  "mainnet.buy.6014":
    "Minimalna liczba tokenów jest poniżej limitu poślizgu. Nic nie zostało kupione — spróbuj ponownie.",
  "mainnet.buy.6015": "Cena zmieniła się bardziej niż dopuszczalne — spróbuj ponownie",
  "mainnet.buy.6016": "Spadek USDC w vaultcie nie zgadza się z kwotą nogi.",
  "mainnet.buy.6017": "Zakup został zastąpiony innym zakupem. Odśwież kartę.",
  "mainnet.buy.6018": "Ta noga jest już kupiona.",
  "mainnet.buy.6019": "Numer nogi musi być 0, 1 albo 2.",
  "mainnet.buy.6020": "Ten zakup nie pasuje do otwartego. Odśwież kartę.",
  "mainnet.buy.6021": "Najpierw wstrzymaj zakupy, potem zamknij konfigurację.",
  "mainnet.buy.6022": "Ten token nie jest na liście PreStocks.",
  "mainnet.buy.6023": "Zakup został zastąpiony innym zakupem. Odśwież kartę.",
  "mainnet.buy.6025": "Tryb beta już się zakończył.",
  "mainnet.buy.6026": "Automat nie kupi: budżet jest powyżej limitu bety. Obniż go albo wyłącz automat.",
  "mainnet.autoPartial": "Zakup automatyczny: kupiono {done} z 3 tokenów",
  "mainnet.autoNone": "Zakup automatyczny: nic nie kupiono ({reason}). Następna próba: {when}.",
  "mainnet.autoVaultLeft": "Niewydane USDC zostało w vaulcie. Możesz kupić ręcznie.",
  "mainnet.manualFresh":
    "Zakup ręczny to nowy zakup 3 tokenów (w tym tych, które kupiono automatycznie).",
  "mainnet.supersedes": "Poprzedni niedokończony zakup zostanie zamknięty.",
  "mainnet.rentLine":
    "Założenie konta tokena {token}: {amount} USDC (zwrotne przy zamknięciu konta)",
  "mainnet.autoSkipped": "{token} — {reason}",
  "mainnet.tokenFallback": "token",
  "mainnet.skip.no_direct_route": "brak bezpośredniej trasy Jupitera",
  "mainnet.skip.slippage": "cena zmieniła się ponad dozwolony poślizg",
  "mainnet.skip.quote_deviation": "cena odbiegała od rynkowej",
  "mainnet.skip.jupiter_route_failed": "błąd trasy Jupitera",
  "mainnet.skip.owner_ata_missing": "nie udało się założyć konta tokena",
  "mainnet.skip.vault_low": "za mało USDC w vaulcie",
  "mainnet.skip.tx_too_large": "transakcja zbyt duża",
  "mainnet.skip.mint_not_allowed": "token spoza listy PreStocks",
  "mainnet.skip.unconfirmed": "nie udało się potwierdzić transakcji",
  "mainnet.skip.rpc_error": "błąd sieci",
  "mainnet.skip.superseded": "zakup został zastąpiony",
  "mainnet.skip.unknown": "zakup się nie udał",
  "tx.ok.saved": "Zapisano.",
  "mainnet.skip.price_limit": "cena wzrosła ponad limit od poprzedniego zakupu (+55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu), zakup wstrzymany",
  "mainnet.buy.6029": "Cena przekroczyła limit od poprzedniego zakupu tego tokenu (+55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu).",
  "mainnet.buy.6030": "Ten token jest już na liście.",
  "mainnet.buy.6031": "Wystawca tokenu nie jest wydawcą PreStocks.",
  "mainnet.buy.6032": "To nie jest mint Token-2022.",
  "mainnet.buy.6033": "Konto ceny odniesienia nie pasuje do właściciela i tokenu.",
  "mainnet.buy.6034": "Lista tokenów jest pełna (128).",
  "mainnet.buy.inactive": "Ten token jest wycofany i nie da się go kupić.",
  "mainnet.priceRefRent": "Kaucja ceny odniesienia",
  "auto.error.predca.6029": "Cena przekroczyła limit od poprzedniego zakupu tego tokenu (+55%, rośnie o kolejne 55% za każdy pełny dzień bez zakupu).",
  "auto.error.predca.6030": "Ten token jest już na liście.",
  "auto.error.predca.6031": "Wystawca tokenu nie jest wydawcą PreStocks.",
  "auto.error.predca.6032": "To nie jest mint Token-2022.",
  "auto.error.predca.6033": "Konto ceny odniesienia nie pasuje do właściciela i tokenu.",
  "auto.error.predca.6034": "Lista tokenów jest pełna (128).",
  "settings.deposits.title": "Kaucje",
  "settings.deposits.note": "Kaucja za zapamiętaną cenę tokenu, zwracana w całości po zamknięciu.",
  "settings.deposits.empty": "Brak kaucji.",
  "settings.deposits.sum": "Suma",
  "settings.deposits.recover": "Odzyskaj kaucje",
  "settings.deposits.reset": "Przy kolejnym zakupie tego tokenu konto założy się od nowa, a ten zakup nie będzie miał limitu ceny.",
  "settings.deposits.active": "aktywny",
  "settings.deposits.retired": "wycofany",
  "settings.deposits.offList": "spoza listy",
  "settings.deposits.excluded": "wykluczony",
  "settings.deposits.stale": "bez zakupu od 30 dni",
  "settings.exclusionsSave": "Zapisz wykluczenia",
  "settings.admin.title": "Lista tokenów",
  "settings.admin.add": "Dodaj",
  "settings.admin.retire": "Wycofaj",
  "settings.admin.init": "Załóż listę",
  "settings.admin.retireWarn": "Wpisu nie da się usunąć, tylko wycofać.",
  "settings.admin.confirm": "{action}: {mint}. Koszt renty: {sol} SOL.",
  "settings.admin.active": "aktywny",
  "settings.admin.retired": "wycofany",
  "settings.admin.rent": "Renta listy",
  "settings.admin.mint": "Adres mintu",
  "settings.admin.sign": "Podpisz",
  "settings.admin.mintAuthority": "Mint authority nie jest wydawcą PreStocks.",
  "settings.admin.rentCap": "Limit rentu (USD za SOL)",
  "settings.admin.rentCapSave": "Zapisz",
  "settings.admin.rentCapConfirm": "Ustawić limit rentu na {usd} USD za SOL? Potwierdź podpisem.",
  "settings.admin.rentCapRange": "Limit musi być od 100 do 1000 USD za SOL.",
  "settings.admin.rentCapUnknown": "Bieżący limit rentu jest niedostępny. Nic nie zostało przyjęte.",
  "tokens.listUnavailable": "Lista tokenów niedostępna",
  "budget.betaHour": "W becie ta kwota schodzi co godzinę.",
};

const en: Dict = {
  "nav.brand": "PreStocks·DCA",
  "nav.overview": "Overview",
  "nav.settings": "Settings",
  "nav.history": "History",
  "nav.selectWallet": "Select Wallet",
  "connect.title": "Connect Wallet",
  "connect.close": "Close",
  "connect.privy": "Privy",
  "connect.privyHint": "Email / Google · separate address",
  "connect.disconnect": "Disconnect",
  "connect.change": "Change wallet",
  "connect.busy": "Connecting…",
  "connect.detected": "Detected",
  "connect.notDetected": "Not detected",
  "connect.notReady": "This wallet is not detected in this browser.",
  "connect.failed": "Could not connect.",
  "connect.timeout": "Connection timed out. Try again.",
  "privy.login": "Login with email / Google (Privy)",
  "privy.connect": "Connect Privy wallet",
  "privy.connected": "Privy {address}",
  "privy.busy": "Privy…",
  "privy.signWait":
    "Approve and close the Privy window to send the transaction",
  "privy.signSuccessHeader": "Signed. Click Close to send.",
  "privy.signSuccessDescription":
    "This has not been sent yet. No funds have moved.",
  "privy.blockhashExpired":
    "The transaction was not sent. No funds moved. Try again and close the Privy window sooner.",

  "overview.title": "Overview",
  "overview.maxDepositHint": "Max deposit: {amount} (wallet balance)",
  "overview.maxWithdrawHint": "Max withdraw: {amount} (vault balance)",
  "overview.disconnectedHint":
    "Wallet disconnected — connect to see on-chain balances.",
  "overview.noMintHint":
    "Set NEXT_PUBLIC_USDC_MINT to a local mock mint.",
  "overview.rpcStale": "last read",
  "overview.clusterNotDevnet":
    "Warning: unexpected network, RPC genesis = {genesis}. Check network / RPC.",

  "faucet.button": "Get 1000 USDC + 0.1 SOL (demo)",
  "faucet.busy": "Sending USDC + SOL…",
  "faucet.confirming": "Waiting for confirmation…",
  "faucet.arrived": "Funds arrived.",
  "faucet.unconfirmed": "Not confirmed in time — check the balance in a moment, do not click again.",
  "faucet.success": "Sent 1000 USDC + 0.1 SOL to wallet (demo) · sig {sig}.",
  "faucet.nextSteps": "Next: Deposit into vault (≥ daily budget) + Generate recommendations — then Purchase unlocks.",
  "faucet.error": "Faucet: {error}",
  "faucet.needWallet": "Connect a wallet to claim demo USDC + SOL.",

  "predca.title": "Your DCA account",
  "predca.refresh": "Refresh",
  "predca.loading": "Loading…",
  "predca.budget": "Daily budget",
  "predca.budgetOnChain": "on-chain {amount}",
  "predca.vault": "Vault",
  "predca.depositTitle": "Deposit",
  "predca.withdrawTitle": "Withdraw",
  "predca.deposit": "Deposit",
  "deposit.sending": "Sending deposit…",
  "deposit.interrupted":
    "Reload interrupted the deposit wait. Check the vault balance.",
  "deposit.feeHint":
    "Automatic purchase: 0.1% of the amount bought + Solana network cost (max. 0.10 USD).",
  "predca.withdraw": "Withdraw",
  "withdraw.sending": "Sending...",
  "predca.withdrawAll": "Withdraw all",
  "predca.withdrawAllClose": "Withdraw and close account",
  "predca.withdrawAllPreview": "≈ {amount} USDC",
  "predca.withdrawSolNeed":
    "Signing needs about {need} SOL (network fee ≈ {fee} SOL + ≈ {ata} SOL for a USDC account, if you do not have one)",
  "predca.withdrawSolLow":
    "Not enough SOL: need {need} SOL, you have {have} SOL (≈ {fee} SOL fee + ≈ {ata} SOL to create a USDC account, if you do not have one)",
  "predca.withdrawPrestocksNote":
    "PreStocks tokens are already in your wallet — they are not in the vault. Withdrawal is USDC only.",
  "predca.withdrawEmptyHint": "The vault is empty",
  "predca.withdrawBalanceChanged":
    "The vault balance changed while this was in flight — I re-read it and am trying once more; confirm in the wallet",
  "predca.withdrawBalanceRace":
    "The balance is changing too quickly — try again in a moment",
  "predca.withdrawRunInProgress": "A purchase is in progress — try again in a moment",
  "predca.rpcActionHint": "Inactive — no RPC connection. Click Refresh.",
  "predca.hintNoAta":
    "No USDC in the wallet — get some from the faucet before you deposit.",
  "predca.hintZeroUsdc":
    "USDC balance is 0 — get some from the faucet before you deposit.",
  "predca.initBudget": "Daily budget (USDC)",
  "predca.initialize": "Initialize",
  "predca.waiting": "Waiting…",
  "predca.initHint":
    "First deposit = initialize_user + deposit in one tx. Daily budget comes from Settings (same amount). Change it in Settings, then deposit USDC from the wallet.",
  "predca.rentHint":
    "Hint: init creates UserConfig and the vault account — you need ~0.002–0.003 SOL for rent (account fee).",
  "predca.ataReserveHint":
    "Each new token needs a one-time reserve of about 0.083 USDC for its account (ATA), returned when that account is closed.",
  "predca.depositUnavailable":
    "Deposit unavailable ({reason}). Connect a wallet with the USDC mint configured to deposit.",
  "predca.status.loading": "loading…",
  "predca.status.no_mint": "no mint",
  "predca.status.disconnected": "no wallet",
  "predca.status.error": "error",
  "predca.lastRun": "Last purchase",
  "predca.runMintAddress": "Mint address: {mint}",

  "tile.sol": "SOL",
  "tile.usdcWallet": "USDC (wallet)",
  "tile.portfolioPreStock": "PreStock portfolio value",

  "holdings.titleOnChain": "Allocation",
  "holdings.titleOffline": "Holdings allocation (offline)",
  "holdings.titleDisconnected": "Holdings allocation",
  "holdings.emptyConnected":
    "No non-zero PreStock balances — run a buy or wait for the mint.",
  "holdings.empty": "No holdings.",
  "holdings.emptyDisconnected": "Connect wallet to see on-chain holdings.",
  "holdings.allocation": "allocation",
  "holdings.share": "share",

  "top3.title": "Top-3 · recommendations",
  "top3.titleLive": "Top-3 · ranking (live)",
  "top3.restored": "from {time}",
  "btn.generate": "Generate recommendations",
  "btn.generating": "Generating…",
  "btn.purchase": "Purchase",
  "btn.confirm": "Confirm",
  "btn.cancel": "Cancel",
  "btn.buying": "Buying…",
  "btn.waiting": "Waiting for confirmation…",
  "btn.txPending": "Transaction…",
  "empty.generateTips": "Click Generate recommendations.",
  "empty.connectWallet": "Connect wallet, then generate recommendations.",

  "msg.noTop3Proxy": "Proxy /rank returned no top3.",
  "msg.noTypesafeKey": "Missing TYPESAFE_API_KEY in Settings",
  "msg.tooFewProducts": "Too few PreStocks products for ranking (<3).",
  "purchase.disabled.tx": "Transaction in progress…",
  "purchase.disabled.noRecs": "Purchase disabled — click Generate recommendations first (top-3).",
  "purchase.disabled.notReady": "Purchase disabled — deposit USDC on Overview first (the account is created with that deposit).",
  "purchase.disabled.rpcError": "Purchase disabled — no RPC connection. Click Refresh.",
  "purchase.confirmBudget": "I'll change the on-chain budget from {from} to {to} and buy. Confirm?",
  "beta.manualAmount": "Manual purchase amount",
  "beta.manualSplit": "{total} USD for the run, {each} USD per stock.",
  "beta.manualZero": "Enter a manual purchase amount greater than zero.",
  "beta.autoOver": "the automaton will not buy: budget above {max} USD; lower it or turn the automaton off",
  "beta.clamped": "Automaton budget cut to {max} USD.",
  "beta.enableSet": "Set {max} USD and turn the automaton on",
  "beta.enableKeep": "Keep the budget, do not turn the automaton on",
  "purchase.disabled.vaultLow": "Purchase disabled — vault has {have}, need ≥ {need}. Deposit from wallet (faucet fills wallet, not vault).",
  "purchase.disabled.generic": "Purchase disabled — check vault, ranking, and Predca status.",
  "tx.recheck": "Check again",
  "tx.rechecking": "Checking…",
  "dup.warn": "The previous {action} ({amount}) is still unconfirmed and may land. Send another?",
  "dup.sendAnyway": "Send anyway",
  "dup.action.deposit": "deposit",
  "dup.action.withdraw": "withdrawal",
  "dup.action.buy": "purchase",
  "dup.prevConfirmed": "Your previous {action} went through. Click again to send a new one.",
  "msg.noRecs": "No recommendations to purchase.",
  "msg.vaultLowOnChain":
    "Not enough USDC in vault (on-chain): {have} < {need}.",
  "msg.purchaseOk":
    "On-chain purchase OK · sig {sig}… · ${amount} from vault → {tokens}",
  "buy.preview": "≈ {legs}",
  "buy.previewLeg": "{tokens} {name} at {price}",
  "buy.stepAta": "Step 1/2: creating token accounts (signature)",
  "buy.stepBuy": "Step 2/2: purchase (signature)",
  "buy.ataCreatedNoVault":
    "Token accounts were created, but the purchase did not go through. Vault funds were not touched.",
  "buy.ataUnconfirmedNoBuy":
    "Token accounts were not confirmed. The purchase was not sent. Vault funds were not touched.",
  "tx.ok.initDeposit": "Initialized Predca and deposited ${amount} into the vault.",
  "tx.ok.deposit": "Deposited ${amount} into the vault.",
  "tx.ok.withdraw": "Withdrew ${amount} from the vault.",
  "tx.ok.budget": "Saved the daily budget on-chain.",
  "tx.ok.deposits": "Deposits recovered.",
  "tx.ok.exclusions": "Saved exclusions on-chain.",
  "tx.ok.admin": "Saved the token list change on-chain.",
  "tx.ok.rent_cap": "Saved the rent cap on-chain.",
  "tx.ok.buyConfirmed": "On-chain purchase confirmed: ${amount} from the vault.",
  "tx.ok.buyConfirmedShort": "On-chain purchase confirmed.",
  "tx.ok.simulateBuy":
    "On-chain purchase: ${amount} from the vault → ⅓ across {names}.{preview}",
  "tx.buyPreviewLeg": "≈ {tokens} {name} at ${price}",
  "tx.err.noBuyIx": "No purchase instruction.",
  "tx.err.rejected": "Transaction rejected. {signature}",
  "tx.err.rejectedShort": "Transaction rejected.",
  "msg.purchaseFail":
    "Purchase failed — see details in the Predca section above (red message).",
  "msg.purchasePending":
    "Purchase sent, the network has not confirmed yet · {sig} {url}. Don't send it again.",
  "msg.updatingBudget": "Updating budget on-chain…",
  "msg.budgetSyncFail":
    "Could not update on-chain budget before purchase.",
  "msg.predcaNotReady":
    "Predca is not ready — deposit USDC on Overview (the account is created with that deposit), then buy on-chain.",
  "msg.vaultLowMock":
    "Not enough USDC in vault (mock): {have} < {need}.",
  "msg.purchaseOffline":
    "Purchase saved (offline mock): ${amount} from vault → ⅓ to {tokens}",
  "msg.connectForPurchase":
    "Connect a wallet and deposit USDC on Overview to buy on-chain.",
  "msg.purchaseError": "Purchase could not be completed.",
  "msg.autoNoRecs": "Auto-buy: ranking did not return a top-3.",

  "auto.status.off": "Auto-buy is off — enable it in Settings.",
  "auto.status.next": "Next automatic vault purchase: {when}",
  "auto.status.due":
    "Auto-buy is due — ranking and vault purchase will run on their own.",
  "auto.status.ranking": "Auto-buy: generating ranking (Grok→Jev)…",
  "auto.status.buying":
    "Auto-buy: first purchase — sign the transaction in your wallet.",
  "auto.status.buyingKeeper":
    "Auto-buy: the purchase service is buying from the vault (no wallet signature).",
  "auto.status.keeperDown":
    "The purchase service is unavailable (tunnel or service). This tab does not buy on its own — try again later or check the connection.",
  "auto.status.ok":
    "Auto-buy OK · ${amount} from vault → {tokens}",
  "auto.status.okWithNext":
    "Auto-buy OK · ${amount} from vault → {tokens} · next buy: {nextBuy}",
  "auto.status.vaultLow":
    "Not enough funds in the vault (need {need} USDC).",
  "auto.status.vaultLowFee":
    "Not enough funds in the vault (need {need} USDC, including a {fee} USD fee).",
  "auto.status.queued":
    "The automatic purchase is waiting for the start conditions.",
  "auto.status.needWallet":
    "Connect a wallet to start the auto-buy service (pubkey only — the bot performs the buy).",
  "auto.status.notReady":
    "Deposit USDC on Overview first — the Predca account is created with the first deposit.",
  "auto.status.stillLoading":
    "Predca is still loading — try enabling auto-buy again in a moment.",
  "auto.status.needVault":
    "Deposit USDC into the vault on Overview first. Auto-buy starts once the vault holds funds.",
  "auto.status.error": "Auto-buy failed: {reason}",
  "auto.error.fallback": "Auto-buy failed. Try again later.",
  "auto.error.insufficient": "Not enough funds for the auto-buy.",
  "auto.error.queued": "The automatic purchase is waiting for the start conditions.",
  "auto.error.rejected": "The wallet rejected the request.",
  "auto.error.slippage": "The price moved. Try again later.",
  "auto.error.network": "Network problem. Try again later.",
  "auto.error.simulation": "The transaction simulation failed.",
  "auto.error.jevNoKey":
    "Missing Jev (TypeSafe) key. Paste it in Settings and turn auto-buy on again.",
  "auto.error.jevKeyRejected":
    "Jev rejected the TypeSafe key. Check the key in Settings.",
  "auto.error.jevUnavailable":
    "Jev is unavailable, no purchase was sent. Try again later.",
  "auto.error.spendLimit":
    "The daily budget is above the auto-buy service spending limit.",
  "auto.error.predca.6000": "Missing permission.",
  "auto.error.predca.6001": "The amount must be greater than zero.",
  "auto.error.predca.6002": "Not enough balance in the vault.",
  "auto.error.predca.6003": "Invalid daily budget (must be > 0).",
  "auto.error.predca.6004": "That purchase number is taken. Try again.",
  "auto.error.predca.6005": "The mint authority is invalid.",
  "auto.error.predca.6006": "The mint does not match the account.",
  "auto.error.predca.6007": "The top 3 contains duplicate mints.",
  "auto.error.predca.6008": "Too soon since the last purchase (TooSoon).",
  "auto.error.predca.6009": "No price for this token yet — the purchase service has not set it.",
  "auto.error.predca.6010":
    "The token price is stale. The purchase service refreshes prices every few minutes — try again shortly.",
  "auto.error.predca.6011": "The token price is invalid.",
  "auto.error.predca.6012": "The price parameters are invalid.",
  "auto.error.predca.6013": "The price jump is too large.",
  "auto.error.predca.6014": "The price math overflowed.",
  "auto.error.predca.6015":
    "The token amount rounded to zero. The price is too high for this budget.",
  "auto.error.predca.6016": "The vault USDC decrease does not match the leg amount.",
  "auto.error.predca.6017": "This purchase was replaced by another purchase. Refresh the card.",
  "auto.error.predca.6018": "This leg is already bought.",
  "auto.error.predca.6019": "The leg index must be 0, 1, or 2.",
  "auto.error.predca.6020": "This purchase does not match the open one. Refresh the card.",
  "auto.error.predca.6021": "Pause purchases before closing the configuration.",
  "auto.error.predca.6022": "This token is not on the PreStocks list.",
  "auto.error.predca.6023": "This purchase was replaced by another purchase. Refresh the card.",
  "auto.status.enablePending":
    "The purchase service is still finishing enable. Wait — don't send a second enable.",
  "auto.status.enableUnknown":
    "It is unknown whether the purchase service finished enabling. Check the auto-buy status.",
  "auto.status.backoff":
    "The automatic purchase is waiting for the start conditions.",
  "auto.banner.ranking": "Vault purchase: ranking…",
  "auto.banner.buying":
    "Vault purchase: the purchase service (no in-tab signature).",
  "auto.banner.confirming":
    "Vault purchase: waiting for the transaction to confirm.",

  "settings.title": "Settings",
  "settings.weeklyAmount": "Daily budget (USDC)",
  "settings.weeklyInvalid": "Enter an amount ≥ 1 USDC, at most 2 decimals.",
  "settings.weeklyAtEnable":
    "Saved locally right away (without a wallet — until the first connection). Until a Predca account exists, the on-chain amount is set by the deposit on Overview.",
  "settings.budgetNeedsDeposit":
    "The local budget is saved. The on-chain amount appears after you deposit USDC on Overview.",
  "settings.autoWeekly": "Automatic purchases from the vault",
  "settings.autoWeeklyHint":
    "Off by default. Enabling takes the amount above and immediately buys 3 PreStocks. Auto-buy schedule: every hour in beta, once a day after beta. You will not need to confirm later purchases.",
  "settings.serviceFee": "Automatic purchase: 0.1% of the amount bought + Solana network cost (max. 0.10 USD).",
  "settings.autoWeeklyFeeTerms":
    "Automatic purchase: 0.1% of the amount bought + Solana network cost (max. 0.10 USD).",
  "settings.autoWeeklyConfirmTitle": "Enable automatic vault purchases?",
  "settings.autoWeeklyConfirmBody":
    "Continuing will split ${amount} from the vault equally across 3 PreStock companies. You will receive a different number of shares depending on each price. This transaction starts the auto-buy schedule. You will not need to confirm later purchases.",
  "settings.autoWeeklyConfirmOk": "Continue",
  "settings.autoWeeklyConfirmCancel": "Cancel",
  "settings.autoBuyKeeperUnreachable":
    "Auto-buy: the purchase service is unreachable, status unknown",
  "settings.keeperLogin": "Sign in with wallet",
  "settings.prefsKeeperChanged":
    "Purchase service settings changed – reloaded, review and save again",
  "settings.jevKeySaved": "Key saved in the purchase service",
  "settings.keeperModeLive": "Mode: Live (real buys)",
  "settings.keeperModeDryRun": "Mode: Dry-run (no transactions)",
  "settings.keeperModeUnknown": "Auto-buy service mode: unknown",
  "settings.weeklySplit":
    "Split equally across 3 top-3 companies (~${amount} each; share count depends on price)",
  "settings.onChainBudget": "· on-chain:",
  "settings.saveLocal": "Save locally",
  "settings.savedLocal": "Saved locally (no wallet)",
  "settings.noMint": "Missing NEXT_PUBLIC_USDC_MINT",
  "settings.saveOnChain": "Save budget on-chain",
  "settings.savingOnChain": "Saving on-chain…",
  "settings.connectForBudget":
    "Connect a wallet. The local budget saves immediately; the on-chain amount follows a deposit on Overview.",
  "settings.saved": "· saved ✓",
  "settings.cleared": "· cleared ✓",
  "settings.exclusions": "Exclusions",
  "settings.purchaseFilters": "Purchase filters",
  "settings.buyDespiteIpo": "Buy PreStock even after IPO",
  "settings.deadlineInvalid": "Allow tokens with an expiry date",
  "settings.deadlineInvalidHint": "Once the expiry date passes, the program will no longer buy them.",
  "settings.ipoPremium": "IPO premium matters (factor in token vs market pricing gap, e.g. −20% / +34%).",
  "settings.noData": "no data",
  "settings.noDataTooltip": "The PreStocks API doesn't provide this data yet — the toggle has no effect.",
  "settings.dataKnown": "Data: {list}",
  "settings.dataUnknown": "No data: {names} — these names are not filtered.",
  "settings.dataStale": "Stale (> 7 days): {names}.",
  "settings.ipoListed": "listed {date}",
  "settings.ipoAnnounced": "IPO planned {date}",
  "settings.deadlineOn": "deadline {date}",
  "settings.checkedOn": "checked {date}",
  "settings.prefsDirtyHint":
    "Settings changed. Sign a wallet message to save them to the purchase service.",
  "settings.prefsSignSave": "Sign & save",
  "settings.prefsSignSaving": "Signing…",
  "settings.prefsConnectWallet": "Connect wallet to sign and save",
  "settings.prefsSignNeedWallet": "Connect a wallet with signMessage to save",
  "settings.prefsSignFailed": "Could not save (signature or the purchase service).",
  "settings.prefsSignOk": "Saved to the purchase service ✓",
  "settings.prefsLoading": "Loading purchase service settings…",
  "settings.byokTitle": "BYOK — Bring Your Own API Keys",
  "settings.byokIntro":
    "The Jev demo key is filled in. Paste your own to override.",
  "settings.byokIntroEmpty": "Paste your TypeSafe (Jev) key.",
  "settings.typesafeLabel":
    "(Jev) — demo key is filled in; paste your own to override",
  "settings.typesafeLabelEmpty": "(Jev) — paste your TypeSafe key",
  "settings.xaiLabel":
    "/ Grok — optional client key for Grok analysis (sent to the ranking API); empty = Jev alone. Jev uses the TypeSafe key from the field above.",
  "settings.show": "Show",
  "settings.hide": "Hide",
  "settings.saveKeys": "Save keys to localStorage",
  "settings.keysSaved": "Saved to localStorage ✓",
  "settings.byokSaveFailed": "Could not save the keys in this browser.",

  "history.title": "History",
  "history.connectHint":
    "Connect your wallet to see purchase history.",
  "history.noRuns":
    "No purchase history yet — make a first purchase.",
  "history.notReady":
    "Predca is not ready — deposit USDC on Overview, then runs will appear.",
  "history.fetchError": "Couldn't load history",
  "history.staleRuns": "Last read — RPC unavailable, data may be stale.",
  "history.loading": "Loading on-chain history…",
  "history.runMeta": "Run #{index} · budget ~{budget} · slot {slot}",
  "history.runMetaUnknown": "Run #{index} · budget {unknown} · slot {slot}",
  "history.origin.auto": "auto",
  "history.origin.manual": "manual",
  "history.buyPrice": "at {price} · {units} units",
  "history.legPnl": "now {value} · {pnl}",
  "history.runPnl": "P/L: {pnl}",
  "history.fee": "fee {fee} USD",
  "history.showOlder": "Show older",
  "history.previousAccount": "previous account",
  "account.updating":
    "We are updating your account. Deposits, withdrawals and buys will be back shortly. Your funds are safe.",
  "tx.err.runIndexMoved":
    "Another purchase just finished. Refresh and try again.",
  "tx.err.vaultNotEmpty": "The vault still holds funds. Refresh and try again.",
  "settings.closeTitle": "Close account",
  "settings.closeBody":
    "All USDC from the vault returns to your wallet. The account and the vault will be closed, and the fee paid to create them returns to your wallet.",
  "settings.closeRefund": "account fee refund: {amount} SOL",
  "settings.closeTokensStay": "Tokens stay in your wallet.",
  "settings.closeConfirm": "Close account",
  "settings.closeCancel": "Cancel",
  "settings.closeAfterUpdate": "Available after the account update",

  "positions.title": "Positions",
  "positions.col.asset": "Asset",
  "positions.col.units": "Units",
  "positions.col.price": "Price now",
  "positions.col.value": "Value",
  "positions.col.avgBuy": "Avg buy price",
  "positions.col.pnl": "P/L",
  "positions.noData": "no data",
  "positions.atCost": "at cost (1:1 buy before v2)",
  "positions.legacyHint":
    "Earlier buys minted tokens 1:1 to USDC — they are valued at cost.",
  "positions.mismatch": "Token balance differs from purchase history.",
  "positions.outsideApp": "outside the app",
  "positions.outsideAppCount": "incl. {units} outside the app",
  "runPrice.loading": "purchase price is loading",
  "runPrice.unknown": "—",
  "balances.warning":
    "Token balances are temporarily unavailable — showing the previous ones. Refresh in a moment.",
  "portfolio.staleHint":
    "Portfolio value may be out of date until balances load.",
  "rpc.timeoutWarning":
    "RPC is responding slowly — showing the previous data. Retrying automatically.",

  "prices.stale": "prices: last read · {time}",
  "prices.unavailable": "Prices unavailable — values at cost.",
  "prices.suspect": "uncertain price",
  "prices.lowLiquidity": "low liquidity",
  "prices.multiplier": "token multiplier change",
  "prices.panelTitle": "Token prices vs company valuation",
  "prices.col.company": "Company",
  "prices.col.price": "Price (USD)",
  "prices.col.premium": "Token vs valuation",
  "prices.col.status": "Status",
  "prices.loading": "Loading prices…",
  "prices.lastRead": "last read · {time}",
  "prices.refresh": "Refresh prices",

  "pnl.title": "Profit and loss",
  "pnl.total": "Total",
  "pnl.atCostValue": "Value at cost: {value}",
  "pnl.legacyNote": "PnL available for purchases at market price (coming soon).",
  "pnl.partialNote": "PnL only for market-price purchases; some positions are at cost.",
  "pnl.noPriceNote": "Some market-price purchases have no current price — P/L skipped.",
  "pnl.details": "Additional Info",
  "pnl.hideDetails": "Hide additional info",

  "premium.label": "Token vs valuation",
  "premium.noData": "Token vs valuation: no data",
  "premium.above": "{pct} above valuation",
  "premium.below": "{pct} below valuation",
  "premium.atValuation": "{pct} — at valuation",
  "premium.tooltip": "Difference between the token price and the company valuation from PreStocks",
  "premium.spacex.label": "discount vs SPCXx",
  "premium.spacex.value": "discount vs SPCXx {pct}",
  "premium.spacex.premiumLabel": "premium vs SPCXx",
  "premium.spacex.premium": "premium vs SPCXx {pct}",
  "premium.spacex.noData": "no data",
  "premium.spacex.tooltip":
    "A positive value is a premium vs SPCXx; a negative value is a discount vs SPCXx. The difference includes a 6-month lockup of the underlying shares (until about 12 Dec 2026) and a conversion fee of about 1%, so it is not a pure IPO premium. The PreStocks SPACEX token expires 12 Mar 2027 23:59 UTC.",
  "premium.estimate": "estimate",

  "tx.priorSession": "Transaction from the previous session landed: {kind} {tail}",
  "tx.kind.budget": "budget change",
  "tx.kind.deposits": "deposit recovery",
  "tx.kind.exclusions": "exclusion change",
  "tx.kind.admin": "token list change",
  "tx.kind.rent_cap": "rent cap change",
  "tx.sessionCheck": "Checking the transaction from the previous session…",
  "tx.err.connectWallet": "Connect a wallet.",
  "tx.err.noUsdcMint": "Missing NEXT_PUBLIC_USDC_MINT. Set the mock mint ({mint}).",
  "tx.err.depositPositive": "Deposit amount must be > 0.",
  "tx.err.firstDepositBudget": "On the first deposit, set a daily budget > 0 (init + deposit in one tx).",
  "tx.err.predcaNotInit": "Predca is not initialized. Make the first deposit (Deposit) — init + deposit in one tx.",
  "tx.err.withdrawPositive": "Withdrawal amount must be > 0.",
  "tx.err.budgetPositive": "Daily budget must be > 0.",
  "tx.err.missingMints": "No mint mapping for: {names}.",
  "tx.err.needThreeMints": "Exactly 3 top-3 tokens with a mint mapping are required.",
  "tx.err.noFreeRunIndex": "No free purchase number (scan limit). Refresh and try again.",
  "tx.err.buyInFlight": "A purchase is already in progress.",
  "tx.err.invalidAmount": "Invalid amount",
  "tx.err.unknown": "Unknown error",
  "tx.err.walletRejected": "Transaction rejected in the wallet.",
  "tx.err.rpcDown": "No RPC connection (check NEXT_PUBLIC_RPC_URL).{detail}",
  "tx.err.insufficientMock": "The wallet does not hold enough USDC for this deposit — get some from the faucet and try again.",
  "tx.err.missingAta": "No USDC in the wallet — get some from the faucet before you deposit.",
  "tx.err.lowWalletUsdc": "The wallet USDC balance is too low — get some from the faucet before you deposit.",
  "tx.vaultLag": "Confirmed on-chain; the balance is refreshing. Refresh Overview or check the transaction in the explorer.",
  "tx.sigUnconfirmed": "The transaction signature was not confirmed. Check the explorer.",
  "tx.unconfirmedTimeout": "Transaction sent. The network has not confirmed it yet — do not send it a second time. Check the signature in the explorer.",
  "tx.confirmStillPending": "No transaction confirmation.",
  "tx.failedExpired": "The transaction did not reach the network (blockhash expired) — you can try again.",
  "tx.unresolved": "Transaction unconfirmed — check the explorer. Do not send the same operation until the status is clear.",
  "predca.rpcReadError": "No RPC connection — could not read the account. Data may be out of date. Click Refresh.",
  "msg.vaultLow": "Not enough USDC in the vault: {have} < {need}.",
  "privy.missingWallet": "No Privy wallet.",
  "privy.noSignedTx": "Privy did not return a signed transaction.",
  "privy.noSignatureBytes": "Privy did not return signature bytes.",
  "privy.notReadyToSign": "The Privy wallet is not ready to sign.",
  "privy.signNotReady": "The Privy wallet is selected, but signing is not ready yet. Try again.",
  "privy.boundary.title": "Privy stopped loading",
  "privy.boundary.body": "The page stayed in place. The login session may have been saved — after retrying, choose Privy again, without a new code, if the email is already logged in.",
  "privy.boundary.retry": "Try again",
  "auto.signRejected": "Signature rejected: {error}",
  "auto.needSignMessage": "The wallet must support signMessage (enabling auto-buy requires a signature).",
  "auto.weeklySaveFailed": "Could not save the daily amount.",
  "rank.source.grokJev": "Source: PreStocks + AI (Grok+Jev)",
  "rank.source.jev": "Source: PreStocks + AI (Jev)",
  "rank.source.waiting": "Source: PreStocks + AI — waiting for the ranking",
  "rank.source.noByok": "Source: PreStocks — no TypeSafe key (required for Jev)",
  "rank.err.hostedUnreachable": "Hosted Jev ({host}) unreachable",
  "rank.err.noDryApi": "API address is not configured — cannot call API /run/dry.",
  "rank.err.noRankProxy": "API address is not configured — cannot use the /rank proxy.",
  "rank.err.noFaucet": "API address is not configured — cannot use faucet /faucet/usdc.",
  "rank.err.faucetNotJson": "API /faucet/usdc HTTP {status} (not JSON)",
  "rank.err.hostedDown": "Hosted Jev unavailable ({error}).",
  "rank.err.noApiNoProxy": "API address is not configured and there is no same-origin /api/jev — Jev cannot start.",
  "rank.err.byokRequired": "Jev ranking needs your TypeSafe key (in Settings).",
  "rank.err.jevUnavailable": "Jev ranking is unavailable right now",
  "jev.proxyHint": "Jev is unavailable through the local proxy /api/jev — run npm run dev and check TYPESAFE_API_KEY.",
  "jev.proxyDown": "Jev proxy unavailable ({error}). Run the app with npm run dev.",
  "jev.noProxy": "No Jev proxy (static Pages). Run npm run dev so Jev works.",
  "jev.badKey": "Invalid TYPESAFE_API_KEY (Jev 401).",
  "jev.noTypesafeKey": "Missing TYPESAFE_API_KEY — Jev cannot pick a top-3.",
  "jev.unavailable": "Jev unavailable ({error}).",
  "prestocks.skippedDirect": "skipped direct prestocks.com",
  "prestocks.corsProxy": "CORS blocked prestocks.com in the browser — used the API proxy.",
  "prestocks.sessionFallback": "Could not fetch live PreStocks (CORS/network). Showing the last successful fetch from this session.",
  "prestocks.snapshotError": "PreStocks error: {detail}. No data.",

  "mainnet.feeDisclosure":
    "PreStocks tokens charge a 1% fee on every transfer, including the purchase (already included in the token amount) and any later sale or transfer.",
  "mainnet.risksTitle": "Risks",
  "mainnet.risksBody":
    "The PreStocks issuer can pause token transfers and has a permanent delegate that can move or burn tokens from any account. The issuer can change the transfer fee.",
  "mainnet.risksAck": "I understand",
  "mainnet.risksNeedAck": "Tick “I understand” on the risks before you buy.",
  "mainnet.rentTitle": "Account setup cost (refundable)",
  "mainnet.rentNote": "comes back in full when the account is closed",
  "mainnet.activate": "Activate token",
  "mainnet.activateHint": "{sol} SOL/token, returned when the empty token account is closed",
  "mainnet.closeEmpty": "Close empty token accounts",
  "mainnet.closeBlocked":
    "The token account has a balance — closing stays unavailable until the balance is zero.",
  "mainnet.priceUnavailable": "Price unavailable",
  "mainnet.slippage": "The price moved more than allowed — try again",
  "mainnet.paused": "Purchases are paused for now",
  "mainnet.partial": "Partial purchase",
  "mainnet.progress": "{done}/3 tokens bought",
  "mainnet.retry": "Retry missing",
  "mainnet.previewTitle": "Buy preview",
  "mainnet.sign": "Sign",
  "mainnet.networkFee": "Network fee",
  "mainnet.ataRent": "Token account deposit",
  "mainnet.feeIncluded": "includes the 1% PreStocks transfer fee",
  "mainnet.noDirectRoute":
    "Jupiter has no direct route for this token — the purchase was skipped, try again later.",
  "mainnet.jupiterSlippage":
    "The price moved during the purchase and exceeded the allowed slippage (0.5%). Nothing was bought — try again.",
  "mainnet.jupiterRoute":
    "The Jupiter route failed (the exchange reported an error). Nothing was bought — try again in a moment.",
  "mainnet.purchaseUnknown": "The purchase failed. Check the history and try again.",
  "mainnet.buy.6000": "You do not have permission for this purchase.",
  "mainnet.buy.6001": "The purchase amount must be greater than zero. Nothing was bought.",
  "mainnet.buy.6002": "Not enough USDC in the vault.",
  "mainnet.buy.6003": "The daily budget is invalid.",
  "mainnet.buy.6004": "The tokens in this purchase must be different.",
  "mainnet.buy.6005": "Too soon for the next automatic purchase. Wait the required gap since the last automatic run.",
  "mainnet.buy.6006": "The purchase math failed. Try again.",
  "mainnet.buy.6007": "The fee is above the limit.",
  "mainnet.buy.6008": "The fee wallet is invalid.",
  "mainnet.buy.6009": "The mint does not match the expected USDC.",
  "mainnet.buy.6010": "The vault still holds tokens. Refresh and try again.",
  "mainnet.buy.6011": "This purchase was replaced by a newer one. Refresh the card and try again.",
  "mainnet.buy.6012": "Purchases are paused for now",
  "mainnet.buy.6013": "The swap route was rejected.",
  "mainnet.buy.6014":
    "The minimum token amount is below the slippage limit. Nothing was bought — try again.",
  "mainnet.buy.6015": "The price moved more than allowed — try again",
  "mainnet.buy.6016": "The vault USDC decrease does not match the leg amount.",
  "mainnet.buy.6017": "This purchase was replaced by another purchase. Refresh the card.",
  "mainnet.buy.6018": "This leg is already bought.",
  "mainnet.buy.6019": "The leg index must be 0, 1, or 2.",
  "mainnet.buy.6020": "This purchase does not match the open one. Refresh the card.",
  "mainnet.buy.6021": "Pause purchases before closing the configuration.",
  "mainnet.buy.6022": "This token is not on the PreStocks list.",
  "mainnet.buy.6023": "This purchase was replaced by another purchase. Refresh the card.",
  "mainnet.buy.6025": "Beta mode has already ended.",
  "mainnet.buy.6026": "The automaton will not buy: the budget is above the beta limit. Lower it or turn the automaton off.",
  "mainnet.autoPartial": "Automatic purchase: bought {done} of 3 tokens",
  "mainnet.autoNone": "Automatic purchase: nothing was bought ({reason}). Next attempt: {when}.",
  "mainnet.autoVaultLeft": "Unspent USDC stayed in the vault. You can buy manually.",
  "mainnet.manualFresh":
    "A manual purchase is a new purchase of 3 tokens (including tokens bought automatically).",
  "mainnet.supersedes": "The previous unfinished purchase will be closed.",
  "mainnet.rentLine":
    "Token account setup for {token}: {amount} USDC (refundable when the account is closed)",
  "mainnet.autoSkipped": "{token} — {reason}",
  "mainnet.tokenFallback": "token",
  "mainnet.skip.no_direct_route": "no direct Jupiter route",
  "mainnet.skip.slippage": "the price moved beyond the allowed slippage",
  "mainnet.skip.quote_deviation": "the price was away from the market",
  "mainnet.skip.jupiter_route_failed": "the Jupiter route failed",
  "mainnet.skip.owner_ata_missing": "the token account could not be created",
  "mainnet.skip.vault_low": "not enough USDC in the vault",
  "mainnet.skip.tx_too_large": "the transaction is too large",
  "mainnet.skip.mint_not_allowed": "the token is not on the PreStocks list",
  "mainnet.skip.unconfirmed": "the transaction could not be confirmed",
  "mainnet.skip.rpc_error": "network error",
  "mainnet.skip.superseded": "the purchase was replaced",
  "mainnet.skip.unknown": "the purchase did not go through",
  "tx.ok.saved": "Saved.",
  "mainnet.skip.price_limit": "the price rose above the limit since the previous buy (+55%, growing by another 55% for each full day without a buy), purchase paused",
  "mainnet.buy.6029": "Price exceeded the limit since the previous buy of this token (+55%, growing by another 55% for each full day without a buy).",
  "mainnet.buy.6030": "Mint is already on the list.",
  "mainnet.buy.6031": "Mint authority is not the PreStocks issuer.",
  "mainnet.buy.6032": "Not a Token-2022 mint.",
  "mainnet.buy.6033": "Price reference account does not match owner and mint.",
  "mainnet.buy.6034": "Mint list is full (128).",
  "mainnet.buy.inactive": "This token is retired and cannot be bought.",
  "mainnet.priceRefRent": "Reference price deposit",
  "auto.error.predca.6029": "Price exceeded the limit since the previous buy of this token (+55%, growing by another 55% for each full day without a buy).",
  "auto.error.predca.6030": "Mint is already on the list.",
  "auto.error.predca.6031": "Mint authority is not the PreStocks issuer.",
  "auto.error.predca.6032": "Not a Token-2022 mint.",
  "auto.error.predca.6033": "Price reference account does not match owner and mint.",
  "auto.error.predca.6034": "Mint list is full (128).",
  "settings.deposits.title": "Deposits",
  "settings.deposits.note": "Deposit for the remembered token price, returned in full when closed.",
  "settings.deposits.empty": "No deposits.",
  "settings.deposits.sum": "Total",
  "settings.deposits.recover": "Recover deposits",
  "settings.deposits.reset": "The next buy of this token opens the account again, and that buy has no price limit.",
  "settings.deposits.active": "active",
  "settings.deposits.retired": "retired",
  "settings.deposits.offList": "not on the list",
  "settings.deposits.excluded": "excluded",
  "settings.deposits.stale": "no buy for 30 days",
  "settings.exclusionsSave": "Save exclusions",
  "settings.admin.title": "Token list",
  "settings.admin.add": "Add",
  "settings.admin.retire": "Retire",
  "settings.admin.init": "Create list",
  "settings.admin.retireWarn": "The entry cannot be deleted, only retired.",
  "settings.admin.confirm": "{action}: {mint}. Rent cost: {sol} SOL.",
  "settings.admin.active": "active",
  "settings.admin.retired": "retired",
  "settings.admin.rent": "List rent",
  "settings.admin.mint": "Mint address",
  "settings.admin.sign": "Sign",
  "settings.admin.mintAuthority": "Mint authority is not the PreStocks issuer.",
  "settings.admin.rentCap": "Rent cap (USD per SOL)",
  "settings.admin.rentCapSave": "Save",
  "settings.admin.rentCapConfirm": "Set the rent cap to {usd} USD per SOL? Confirm with your signature.",
  "settings.admin.rentCapRange": "The cap must be from 100 to 1000 USD per SOL.",
  "settings.admin.rentCapUnknown": "The current rent cap is unavailable. Nothing was assumed.",
  "tokens.listUnavailable": "Token list unavailable",
  "budget.betaHour": "In beta this amount is spent every hour.",
};

const dictionaries: Record<Locale, Dict> = { pl, en };

type Vars = Record<string, string | number>;

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    vars[key] != null ? String(vars[key]) : `{${key}}`,
  );
}

export function translate(
  locale: Locale,
  key: string,
  vars?: Vars,
): string {
  const dict = dictionaries[locale] ?? dictionaries.pl;
  const raw = dict[key] ?? dictionaries.pl[key] ?? dictionaries.en[key] ?? key;
  return interpolate(raw, vars);
}

/** Sentence for a toast or error. The app is English-only. */
export function shown(key: string, vars?: Vars): string {
  return translate("en", key, vars);
}

/**
 * Plain digits (no "$"). The browser locale picks separators; the PL/EN
 * switch does not. `locale` stays so existing callers keep compiling.
 */
export function formatCount(
  locale: Locale,
  amount: number,
  opts?: { min?: number; max?: number },
): string {
  void locale;
  if (!Number.isFinite(amount)) return "";
  return formatGrouped(amount, { min: opts?.min, max: opts?.max ?? 6 });
}

type I18nContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string, vars?: Vars) => string;
};

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  // Subscribe so storage events still notify, then ignore them. Locale is English.
  const locale = useSyncExternalStore(
    subscribeLocale,
    getLocaleSnapshot,
    getLocaleServerSnapshot,
  );
  // Hydration uses en-US. The client snapshot then switches to the browser.
  const browserNumbers = useSyncExternalStore(
    subscribeNumberLocale,
    readBrowserNumberLocale,
    () => NUMBER_LOCALE_FALLBACK,
  );
  syncNumberLocale(browserNumbers);

  useEffect(() => {
    document.documentElement.lang = "en";
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    void next;
    writeStoredLocale("en");
    document.documentElement.lang = "en";
  }, []);

  const t = useCallback(
    (key: string, vars?: Vars) => translate("en", key, vars),
    [],
  );

  const value = useMemo(
    () => ({ locale, setLocale, t }),
    [locale, setLocale, t],
  );

  return (
    <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
