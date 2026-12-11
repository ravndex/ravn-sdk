/**
 * @ravnexchange/sdk/solana: ready-made executeAndTrack handlers for a Solana wallet
 * (@solana/wallet-adapter's signTransaction, or any signer of a VersionedTransaction), with the
 * checks RAVN's own app makes. Works with the app's own @solana/web3.js (1.87+ or 3.x), passed in:
 * this never loads it, so a bundle never carries a second copy, and installing the SDK never changes
 * the app's version. Plain Node ESM (no bundler) imports "@ravnexchange/sdk/dist/solana.js".
 */
import type { Connection, SignatureStatus, VersionedTransaction } from "@solana/web3.js";
import { SentUnclearError } from "./execute-and-track";
import type { ExecuteAndTrackHandlers } from "./execute-and-track";
import { base58, isSolanaV1 } from "./guard-solana";

/** The parts of a @solana/web3.js Connection these handlers use. */
export type SolanaConnection = Pick<Connection, "simulateTransaction" | "sendRawTransaction" | "getSignatureStatuses" | "isBlockhashValid">;

export interface SolanaHandlersOptions {
  /** Your RPC. Its answers decide when a transaction counts as landed or expired. */
  connection: SolanaConnection;
  /** The paying wallet: wallet-adapter's `useWallet()` (or anything with this signTransaction). */
  wallet: { signTransaction?(transaction: VersionedTransaction): Promise<VersionedTransaction> };
  /** `VersionedTransaction` from your app's own @solana/web3.js. */
  VersionedTransaction: { deserialize(serialized: Uint8Array): VersionedTransaction };
  /**
   * Signs a transaction's bytes exactly as given and returns the wallet's: needed for a version-1 transaction
   * (Sunrise's stock orders, quoted with signSolanaV1), which web3.js 1.x can't re-encode, so `wallet` can't sign
   * one. walletStandardRawSigner makes one from a Wallet Standard wallet. Without it such an order is refused
   * before the wallet sees it.
   */
  signRawTransaction?(transaction: Uint8Array): Promise<Uint8Array>;
}

/**
 * A Wallet Standard wallet (@wallet-standard/base's Wallet, as wallet-adapter's StandardWalletAdapter holds it in
 * `adapter.wallet`), read structurally: the SDK depends on nothing of the wallet's.
 */
export interface StandardSolanaWallet {
  readonly name: string;
  readonly accounts: readonly { readonly address: string }[];
  readonly features: Readonly<Record<string, unknown>>;
}

type StandardSignFeature = {
  signTransaction(...inputs: { account: unknown; transaction: Uint8Array; chain?: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]>;
  supportedTransactionVersions?: readonly unknown[];
};
const standardSign = (wallet: StandardSolanaWallet | null | undefined): StandardSignFeature | undefined => {
  const feature = wallet?.features["solana:signTransaction"] as StandardSignFeature | undefined;
  return typeof feature?.signTransaction === "function" ? feature : undefined;
};

/**
 * Wallets a real swap proved sign Sunrise's orders as RAVN built them (2026-12): Solflare (it appends its Lighthouse
 * checks, which RAVN accepts) and Phantom (it adds nothing). Another wallet may add steps of its own that RAVN's check
 * refuses once the user has signed: nothing is sent then, but the user signed for nothing.
 */
const PROVEN_V1_WALLETS = new Set(["Solflare", "Phantom"]);

/**
 * Whether `wallet` signs a version-1 transaction's raw bytes as RAVN's check accepts them: set getQuote's signSolanaV1
 * from it, for the connected wallet. By default a wallet a real swap proved (Solflare, Phantom); `anyWallet` adds any
 * other Wallet Standard wallet that signs transactions. Wallets declare only legacy and version 0 (the standard has no
 * version 1), so that can't be read from the wallet: whether one signs these as RAVN accepts is known only by trying.
 */
export function signsSolanaV1(wallet: StandardSolanaWallet | null | undefined, options: { anyWallet?: boolean } = {}): boolean {
  if (!standardSign(wallet)) return false;
  return PROVEN_V1_WALLETS.has(wallet!.name) || options.anyWallet === true;
}

/**
 * solanaHandlers' signRawTransaction from a Wallet Standard wallet: `solana:signTransaction` on the bytes as given, for
 * the account at `address` (the connected one, e.g. wallet-adapter's publicKey; the wallet's first by default), on
 * mainnet. The wallet's signed bytes come back untouched.
 */
export function walletStandardRawSigner(wallet: StandardSolanaWallet, address?: string, chain = "solana:mainnet"): (transaction: Uint8Array) => Promise<Uint8Array> {
  return async (transaction) => {
    const feature = standardSign(wallet);
    if (!feature) throw new Error("This wallet can't sign a transaction's bytes, so nothing was sent");
    const account = address ? wallet.accounts.find((a) => a.address === address) : wallet.accounts[0];
    if (!account) throw new Error("The wallet has no connected account to sign with, so nothing was sent");
    const [out] = await feature.signTransaction({ account, transaction, chain });
    if (!out?.signedTransaction) throw new Error("The wallet returned no signed transaction, so nothing was sent");
    return out.signedTransaction;
  };
}

// web3.js's SendTransactionError: the node answered with an error (its `transactionMessage`; "failed
// to send transaction: …" before 1.9x), so it didn't pass the transaction on itself.
function nodeRefused(e: unknown): boolean {
  const x = (e ?? {}) as { transactionMessage?: unknown; message?: unknown };
  return typeof x.transactionMessage === "string" || /^failed to send transaction: /i.test(String(x.message));
}

// A clear outcome of a broadcast: it failed on-chain, or it expired with nothing moved.
class Settled extends Error {}

const fromBase64 = (b64: string): Uint8Array =>
  typeof atob === "function"
    ? Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    : new Uint8Array((globalThis as unknown as { Buffer: { from(s: string, e: string): Uint8Array } }).Buffer.from(b64, "base64"));

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/**
 * Simulates `tx` (unsigned is fine) before the wallet sees it, so a transaction that would fail never
 * reaches it (Phantom shows its "could be malicious" warning for one it can't predict). Fails open on
 * the RPC call itself (a network blip, a node lagging); refuses only when the simulation says this
 * transaction fails. A blockhash the node hasn't seen yet gets one more look after 1.5 s.
 */
export async function simulateOrThrow(connection: Pick<Connection, "simulateTransaction">, tx: VersionedTransaction): Promise<void> {
  let result: Awaited<ReturnType<Connection["simulateTransaction"]>>;
  try {
    result = await connection.simulateTransaction(tx, { sigVerify: false });
    if (result.value.err === "BlockhashNotFound") {
      await new Promise((r) => setTimeout(r, 1_500));
      result = await connection.simulateTransaction(tx, { sigVerify: false });
    }
  } catch {
    return;
  }
  if (!result.value.err) return;
  // Short of SOL for the fee or a temporary account: a fresh quote won't help, a smaller amount will.
  if (result.value.logs?.some((l) => /insufficient lamports/i.test(l))) {
    throw new Error("Insufficient funds: this wallet needs a little more SOL left over for the network fee, so nothing was sent. Try a slightly smaller amount.");
  }
  throw new Error("Simulation shows this transaction would fail on-chain (the quote may have expired), so nothing was sent. Refresh the quote and try again.");
}

/**
 * Waits for a broadcast Solana transaction to land at `confirmed`, sending the very same bytes again
 * every `pollMs` (without preflight or the node's own retries) until it lands, fails, or provably
 * can't any more. Expired, nothing moved, only on proof from the finalized chain: a node showed its
 * blockhash valid, a node further along says it no longer is, and two history lookups from at least
 * that far along don't know the signature. A failure counts only once confirmed (one seen on a fork
 * can still succeed). Past `capMs` without an answer, or on anything it didn't expect:
 * SentUnclearError (it may still land).
 */
export async function confirmSolanaBroadcast(
  connection: Pick<Connection, "sendRawTransaction" | "getSignatureStatuses" | "isBlockhashValid">,
  signature: string,
  signed: VersionedTransaction,
  { pollMs = 2_000, capMs = 120_000 } = {}
): Promise<void> {
  const raw = signed.serialize();
  const blockhash = signed.message.recentBlockhash;
  const answer = <T>(call: () => Promise<T>) => call().catch(() => null);
  const landed = (status: SignatureStatus | null | undefined) => {
    const final = status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized";
    if (final && status?.err) throw new Settled(`The transaction failed on-chain, so the swap's funds didn't move. Refresh the quote and try again. (Signature ${signature})`);
    return final;
  };
  let validAt: number | null = null;
  let expired = false;
  let unknownAfterExpiry = 0;
  const deadline = Date.now() + capMs;
  try {
    while (Date.now() < deadline) {
      const now = await answer(() => connection.getSignatureStatuses([signature]));
      if (landed(now?.value[0])) return;
      // Past its blockhash it can't land any more: nothing to re-send.
      if (!expired) await answer(() => connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }));
      const valid = await answer(() => connection.isBlockhashValid(blockhash, { commitment: "finalized" }));
      // Number(): web3.js 3.x answers slots as bigints.
      const validSlot = Number(valid?.context.slot);
      if (valid?.value) validAt = Math.max(validAt ?? 0, validSlot);
      else if (valid && validAt !== null && validSlot > validAt) {
        expired = true;
        const final = await answer(() => connection.getSignatureStatuses([signature], { searchTransactionHistory: true }));
        if (landed(final?.value[0])) return;
        unknownAfterExpiry = final && !final.value[0] && Number(final.context.slot) >= validSlot ? unknownAfterExpiry + 1 : 0;
        if (unknownAfterExpiry >= 2) {
          throw new Settled(`This transaction expired before the network included it, so nothing left the wallet. Refresh the quote and try again. (Signature ${signature})`);
        }
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  } catch (e) {
    // Anything but a clear outcome (an answer shaped as this code didn't expect): it may still land.
    if (e instanceof Settled) throw e;
  }
  throw new SentUnclearError(
    `Lost track of this transaction after it was sent: it may still confirm. Check signature ${signature} on a Solana explorer before trying again, so it isn't sent twice.`,
    signature
  );
}

/**
 * executeAndTrack's Solana handlers: each transaction simulated before the wallet sees it; a swap
 * RAVN submits (`submit`) only signed; one sent from here broadcast, then sent again every 2 s until
 * it lands at `confirmed` (up to 2 minutes), resolving to its signature. One that failed on-chain or
 * provably expired rejects (nothing moved); one it lost track of rejects with SentUnclearError
 * carrying the signature, which executeAndTrack keeps.
 */
export function solanaHandlers({ connection, wallet, VersionedTransaction, signRawTransaction }: SolanaHandlersOptions): Pick<ExecuteAndTrackHandlers, "signSolanaTransaction" | "sendSolanaTransaction"> {
  const sign = async (serialized: string) => {
    if (!wallet.signTransaction) throw new Error("This Solana wallet can't sign transactions, so nothing was sent");
    const tx = VersionedTransaction.deserialize(fromBase64(serialized));
    await simulateOrThrow(connection, tx);
    return wallet.signTransaction(tx);
  };
  return {
    async signSolanaTransaction(serialized) {
      const bytes = fromBase64(serialized);
      if (isSolanaV1(bytes)) {
        // A version-1 transaction (Sunrise's stock order) RAVN posts on: signed as raw bytes, never through web3.js,
        // which can't re-encode it. Not simulated here: web3.js can't send it to the node either, and RAVN's server
        // simulated it when it built it.
        if (!signRawTransaction) {
          throw new Error("This Solana transaction is version 1 (a Sunrise stock order): sign it with solanaHandlers' signRawTransaction (walletStandardRawSigner). Nothing was sent");
        }
        const signed = await signRawTransaction(bytes);
        // Wallets may add steps of their own (Solflare appends its Lighthouse checks, which RAVN accepts), so the answer
        // can be longer. Still version 1, with the same signers and the same fee payer (the user: the first key, bytes
        // 42–73), and that signer's signature, the first one after the message, filled in. Otherwise the wallet signed
        // something else, or as another account.
        const refused = () => new Error("The wallet didn't sign this transaction as the swap's wallet. Nothing was sent");
        if (!(signed instanceof Uint8Array)) throw refused();
        const signers = bytes[1];
        const first = signed.length - 64 * signers;
        const payer = (b: Uint8Array) => b.subarray(42, 74).join();
        if (
          !isSolanaV1(signed) ||
          signers === 0 ||
          signed[1] !== signers ||
          first < 74 ||
          payer(signed) !== payer(bytes) ||
          signed.subarray(first, first + 64).every((b) => b === 0)
        ) {
          throw refused();
        }
        return toBase64(signed);
      }
      return toBase64((await sign(serialized)).serialize());
    },
    async sendSolanaTransaction(serialized) {
      if (isSolanaV1(fromBase64(serialized))) throw new Error("A version-1 Solana transaction is posted back to RAVN, never broadcast. Nothing was sent");
      const signed = await sign(serialized);
      const signature = base58(signed.signatures[0]);
      try {
        await connection.sendRawTransaction(signed.serialize());
      } catch (e) {
        // Refused by the node, and the network doesn't know the signature: nothing went out. Known
        // ("already processed": a wallet or an RPC sent it first), unreadable, or no answer at all: it
        // may have, and the re-sends below find out.
        const known = nodeRefused(e)
          ? await connection.getSignatureStatuses([signature], { searchTransactionHistory: true }).then((r) => r.value[0] ?? null, () => undefined)
          : undefined;
        if (known === null) throw e;
      }
      await confirmSolanaBroadcast(connection, signature, signed);
      return signature;
    },
  };
}
