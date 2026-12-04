/**
 * Historical eight names for tests that used to import a static mint map.
 * Not a production list and not the post-deploy admin list.
 */
import { installTokenRegistry, resetTokenRegistry, type RegistryToken } from "../lib/token-registry";

export const SAMPLE_BY_NAME: Record<string, string> = {
  Anthropic: "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw",
  OpenAI: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF",
  Anduril: "PresTj4Yc2bAR197Er7wz4UUKSfqt6FryBEdAriBoQB",
  Neuralink: "PrekqLJvJ3qVdXmBGDiexvwUTF4rLFDa6HWS4HJbw9S",
  FigureAI: "PreZad18qfPtbxNpMtMuAuX2zVpvkEU8DnJx56faCWd",
  Kalshi: "PreLWGkkeqG1s4HEfFZSy9moCrJ7btsHuUtfcCeoRua",
  Polymarket: "Pre8AREmFPtoJFT8mQSXQLh56cwJmM7CFDRuoGBZiUP",
  SpaceX: "PreANxuXjsy2pvisWWMNB6YaJNzr7681wJJr2rHsfTh",
};

export function sampleTokens(active = true): RegistryToken[] {
  return Object.entries(SAMPLE_BY_NAME).map(([name, mint], index) => ({
    mint,
    index,
    active,
    name,
    symbol: name.replace(/\s+/g, "").toUpperCase(),
    image: null,
    externalUrl: null,
  }));
}

export function installSampleRegistry(): void {
  installTokenRegistry(sampleTokens(true));
}

export function resetSampleRegistry(): void {
  resetTokenRegistry();
}
