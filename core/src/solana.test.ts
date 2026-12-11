import { describe, expect, it, vi } from "vitest";
import { Keypair, SendTransactionError, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { confirmSolanaBroadcast, signsSolanaV1, simulateOrThrow, solanaHandlers, walletStandardRawSigner } from "./solana";
import guardFixtures from "./guard.fixtures.json";
import signedPairs from "./solana-v1-signed.fixtures.json";
import { SentUnclearError } from "./execute-and-track";
import { base58 } from "./guard-solana";

// Ported from RAVN's app (useSwap.confirmSolana.test.ts, useSwap.simulateOrThrow.test.ts): the same
// cases, the same answers. A 10 USDC payment dropped by the network on 2026-10-18 showed "may still
// confirm" for a transaction that never could.

const SIG = "sig1";
const BYTES = new Uint8Array([1, 2, 3]);
const signed = { serialize: () => BYTES, message: { recentBlockhash: "BH" } } as never;
const fast = { pollMs: 0, capMs: 40 };
const roomy = { pollMs: 0, capMs: 5_000 };

type Status = { err?: unknown; confirmationStatus?: string } | null;

/** Scripted RPC: each call takes the next answer of its kind (the last one repeats). */
function rpc(script: {
  status?: Array<Status | Error>;
  history?: Array<{ slot: number; status: Status } | Error>;
  valid?: Array<{ slot: number; value: boolean } | Error>;
}) {
  const take = <T>(list: T[] | undefined, i: number) => (list && list.length ? list[Math.min(i, list.length - 1)] : undefined);
  let s = 0;
  let h = 0;
  let v = 0;
  const sends: Array<{ raw: Uint8Array; opts: unknown }> = [];
  const connection = {
    getSignatureStatuses: vi.fn(async (_sigs: string[], opts?: { searchTransactionHistory?: boolean }) => {
      if (opts?.searchTransactionHistory) {
        const a = take(script.history, h++);
        if (a instanceof Error) throw a;
        return { context: { slot: a?.slot ?? 0 }, value: [a?.status ?? null] };
      }
      const a = take(script.status, s++);
      if (a instanceof Error) throw a;
      return { context: { slot: 0 }, value: [a ?? null] };
    }),
    sendRawTransaction: vi.fn(async (raw: Uint8Array, opts?: unknown) => {
      sends.push({ raw, opts });
      return SIG;
    }),
    isBlockhashValid: vi.fn<(hash: string, opts: unknown) => Promise<{ context: { slot: number }; value: boolean }>>(async () => {
      const a = take(script.valid, v++);
      if (a instanceof Error) throw a;
      return { context: { slot: a?.slot ?? 0 }, value: a?.value ?? true };
    }),
  };
  return { connection: connection as never, sends, raw: connection };
}

/** Valid on the finalized chain at slot 100, then past it from slot 260 on. */
const expiring = [{ slot: 100, value: true }, { slot: 260, value: false }];

describe("confirmSolanaBroadcast", () => {
  it("re-sends the very same bytes, without preflight or the node's own retries, until it lands", async () => {
    const { connection, sends, raw } = rpc({ status: [null, null, { confirmationStatus: "confirmed" }], valid: [{ slot: 100, value: true }] });
    await expect(confirmSolanaBroadcast(connection, SIG, signed, roomy)).resolves.toBeUndefined();
    expect(sends.length).toBe(2);
    expect(sends.every((x) => x.raw === BYTES && JSON.stringify(x.opts) === JSON.stringify({ skipPreflight: true, maxRetries: 0 }))).toBe(true);
    // Expiry is judged on the finalized chain only.
    expect(raw.isBlockhashValid.mock.calls.every((c) => JSON.stringify(c) === JSON.stringify(["BH", { commitment: "finalized" }]))).toBe(true);
  });

  it("reports a failure once it's confirmed, never one seen only at processed (a fork)", async () => {
    const confirmed = rpc({ status: [{ err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" }] });
    await expect(confirmSolanaBroadcast(confirmed.connection, SIG, signed, fast)).rejects.toThrow(/failed on-chain/);

    const forked = rpc({ status: [{ err: { InstructionError: [0, "Custom"] }, confirmationStatus: "processed" }, { confirmationStatus: "confirmed" }] });
    await expect(confirmSolanaBroadcast(forked.connection, SIG, signed, roomy)).resolves.toBeUndefined();
  });

  it("says nothing moved after two lookups past expiry don't know the signature, and stops re-sending once expired", async () => {
    const { connection, sends } = rpc({ valid: expiring, history: [{ slot: 261, status: null }] });
    const error = await confirmSolanaBroadcast(connection, SIG, signed, roomy).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/expired before the network included it, so nothing left the wallet/);
    expect(error).not.toBeInstanceOf(SentUnclearError);
    // One re-send while valid, one on the poll that first saw it expired: none after.
    expect(sends.length).toBe(2);
  });

  it("finds a transaction that landed just before its blockhash expired", async () => {
    const { connection } = rpc({ valid: expiring, history: [{ slot: 261, status: null }, { slot: 263, status: { confirmationStatus: "finalized" } }] });
    await expect(confirmSolanaBroadcast(connection, SIG, signed, roomy)).resolves.toBeUndefined();
  });

  it("never calls it expired while the history still shows it (processed, not confirmed yet)", async () => {
    const { connection } = rpc({ valid: expiring, history: [{ slot: 261, status: { confirmationStatus: "processed" } }] });
    await expect(confirmSolanaBroadcast(connection, SIG, signed, fast)).rejects.toThrow(/may still confirm/);
  });

  it("never calls it expired on a blockhash no node has shown valid (a node behind it), nor from a node behind the last valid answer", async () => {
    const unseen = rpc({ valid: [{ slot: 300, value: false }], history: [{ slot: 301, status: null }] });
    await expect(confirmSolanaBroadcast(unseen.connection, SIG, signed, fast)).rejects.toThrow(/may still confirm/);
    expect(unseen.raw.getSignatureStatuses.mock.calls.some((c) => c[1])).toBe(false);

    const lagging = rpc({ valid: [{ slot: 200, value: true }, { slot: 150, value: false }], history: [{ slot: 301, status: null }] });
    await expect(confirmSolanaBroadcast(lagging.connection, SIG, signed, fast)).rejects.toThrow(/may still confirm/);
  });

  it("never calls it expired on a history lookup from a node behind the expiry", async () => {
    const { connection } = rpc({ valid: expiring, history: [{ slot: 250, status: null }] });
    await expect(confirmSolanaBroadcast(connection, SIG, signed, fast)).rejects.toThrow(/may still confirm/);
  });

  // web3.js 3.x (npm's latest) answers slots as bigints: Math.max(0, 5n) threw, after a send.
  it("reads web3.js 3.x's bigint slots: lands, and proves expiry, the same", async () => {
    const big = rpc({ status: [null, { confirmationStatus: "confirmed" }], valid: [{ slot: 100, value: true }] });
    big.raw.isBlockhashValid.mockImplementation(async () => ({ context: { slot: 100n as never }, value: true }));
    await expect(confirmSolanaBroadcast(big.connection, SIG, signed, roomy)).resolves.toBeUndefined();

    const expiring3x = rpc({ history: [{ slot: 261, status: null }] });
    let v = 0;
    expiring3x.raw.isBlockhashValid.mockImplementation(async () => (v++ ? { context: { slot: 260n as never }, value: false } : { context: { slot: 100n as never }, value: true }));
    expiring3x.raw.getSignatureStatuses.mockImplementation(async (_s: string[], opts?: { searchTransactionHistory?: boolean }) =>
      opts?.searchTransactionHistory ? { context: { slot: 261n as never }, value: [null] } : { context: { slot: 0n as never }, value: [null] }
    );
    await expect(confirmSolanaBroadcast(expiring3x.connection, SIG, signed, roomy)).rejects.toThrow(/expired before the network included it/);
  });

  it("an answer it didn't expect, after the broadcast, is 'may still land', never 'nothing sent'", async () => {
    const odd = rpc({});
    odd.raw.getSignatureStatuses.mockImplementation(async () => ({ context: { slot: 0 } }) as never);
    const error = await confirmSolanaBroadcast(odd.connection, SIG, signed, roomy).catch((e: Error) => e);
    expect(error).toBeInstanceOf(SentUnclearError);
    expect((error as SentUnclearError).txHash).toBe(SIG);
  });

  it("keeps the cautious answer, with the signature, when the RPC won't answer", async () => {
    const down = new Error("fetch failed");
    const { connection } = rpc({ status: [down], valid: [down], history: [down] });
    const error = await confirmSolanaBroadcast(connection, SIG, signed, fast).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/Lost track of this transaction/);
    expect(error).toBeInstanceOf(SentUnclearError);
    expect((error as SentUnclearError).txHash).toBe(SIG);
  });
});

function fakeTx(size = 200) {
  return { serialize: () => new Uint8Array(size) } as never;
}
const simulating = (simulateTransaction: (...args: unknown[]) => unknown) => ({ simulateTransaction }) as never;

describe("simulateOrThrow", () => {
  it("resolves when simulation reports no error", async () => {
    await expect(simulateOrThrow(simulating(async () => ({ value: { err: null, logs: [], unitsConsumed: 1000 } })), fakeTx())).resolves.toBeUndefined();
  });

  it("refuses with a refresh-the-quote error when simulation reports a failure", async () => {
    const connection = simulating(async () => ({ value: { err: { InstructionError: [0, "Custom"] }, logs: ["failed"] } }));
    await expect(simulateOrThrow(connection, fakeTx())).rejects.toThrow(/expired/i);
  });

  // Live 2026-10-01: Max SOL sold through OKX ran out of lamports for its temporary wSOL account.
  it("names a SOL shortfall as a balance problem, not an expired quote", async () => {
    const connection = simulating(async () => ({
      value: {
        err: { InstructionError: [2, { Custom: 1 }] },
        logs: ["Program 11111111111111111111111111111111 invoke [1]", "Transfer: insufficient lamports 339146544, need 340809150"],
      },
    }));
    await expect(simulateOrThrow(connection, fakeTx())).rejects.toThrow(/^Insufficient funds: .*more SOL/);
  });

  it("asks again when the node hasn't seen the blockhash yet, and refuses one that stays unknown", async () => {
    vi.useFakeTimers();
    try {
      const lagging = [{ err: "BlockhashNotFound", logs: [] }, { err: null, logs: [] }];
      const caughtUp = simulateOrThrow(simulating(async () => ({ value: lagging.shift() })), fakeTx());
      await vi.advanceTimersByTimeAsync(1500);
      await expect(caughtUp).resolves.toBeUndefined();

      const expired = simulateOrThrow(simulating(async () => ({ value: { err: "BlockhashNotFound", logs: [] } })), fakeTx()).catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(1500);
      expect(await expired).toBeInstanceOf(Error);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails open (does not throw) when the RPC call itself errors", async () => {
    await expect(simulateOrThrow(simulating(async () => Promise.reject(new Error("network down"))), fakeTx())).resolves.toBeUndefined();
  });
});

describe("solanaHandlers", () => {
  const payer = Keypair.generate();
  const unsigned = () => {
    const message = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: "11111111111111111111111111111111",
      instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
    }).compileToV0Message();
    return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
  };
  const wallet = {
    signTransaction: vi.fn(async (tx: VersionedTransaction) => {
      tx.sign([payer]);
      return tx;
    }),
  };
  const ok = async () => ({ context: { slot: 1 }, value: { err: null, logs: [] } });

  it("signs after a clean simulation and hands the signed transaction back, sending nothing", async () => {
    const connection = { simulateTransaction: vi.fn(ok), sendRawTransaction: vi.fn() };
    const out = await solanaHandlers({ connection: connection as never, wallet, VersionedTransaction }).signSolanaTransaction!(unsigned());
    const tx = VersionedTransaction.deserialize(Buffer.from(out, "base64"));
    expect(tx.signatures[0].some((b) => b !== 0)).toBe(true);
    expect(connection.simulateTransaction).toHaveBeenCalledOnce();
    expect(connection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("refuses, sending nothing, with a wallet that can't sign (wallet-adapter's signTransaction is optional)", async () => {
    const connection = { simulateTransaction: vi.fn(ok) };
    await expect(solanaHandlers({ connection: connection as never, wallet: {}, VersionedTransaction }).sendSolanaTransaction!(unsigned())).rejects.toThrow(/can't sign transactions, so nothing was sent/);
    expect(connection.simulateTransaction).not.toHaveBeenCalled();
  });

  it("never opens the wallet for a transaction the simulation says fails", async () => {
    wallet.signTransaction.mockClear();
    const connection = { simulateTransaction: async () => ({ context: { slot: 1 }, value: { err: { InstructionError: [0, "Custom"] }, logs: [] } }) };
    await expect(solanaHandlers({ connection: connection as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned())).rejects.toThrow(/nothing was sent/);
    expect(wallet.signTransaction).not.toHaveBeenCalled();
  });

  it("sends, waits for it to land at confirmed, and returns its signature", async () => {
    const { raw } = rpc({ status: [null, { confirmationStatus: "confirmed" }] });
    const connection = { ...raw, simulateTransaction: vi.fn(ok) };
    const sig = await solanaHandlers({ connection: connection as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned());
    const sent = VersionedTransaction.deserialize(raw.sendRawTransaction.mock.calls[0][0]);
    expect(sig).toBe(base58(sent.signatures[0]));
    // The first send with the node's preflight, then the same bytes re-sent without it.
    expect(raw.sendRawTransaction.mock.calls[0][1]).toBeUndefined();
    expect(raw.sendRawTransaction.mock.calls[1]).toEqual([raw.sendRawTransaction.mock.calls[0][0], { skipPreflight: true, maxRetries: 0 }]);
  });

  it("a node refusing the first send: nothing sent; no answer at all: re-sent until it lands", async () => {
    const unknown = vi.fn(async () => ({ context: { slot: 1 }, value: [null] }));
    const refused = { simulateTransaction: ok, getSignatureStatuses: unknown, sendRawTransaction: vi.fn(async () => Promise.reject(new SendTransactionError({ action: "send", signature: "", transactionMessage: "Blockhash not found" }))) };
    await expect(solanaHandlers({ connection: refused as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned())).rejects.toBeInstanceOf(SendTransactionError);
    expect(refused.sendRawTransaction).toHaveBeenCalledOnce();
    expect(unknown).toHaveBeenCalledWith([expect.any(String)], { searchTransactionHistory: true });

    const { raw } = rpc({ status: [null, { confirmationStatus: "confirmed" }] });
    raw.sendRawTransaction.mockImplementationOnce(async () => Promise.reject(new Error("fetch failed")));
    const silent = { ...raw, simulateTransaction: ok };
    await expect(solanaHandlers({ connection: silent as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned())).resolves.toEqual(expect.any(String));
  });

  it("a refusal from a node when the network already has it ('already processed'): sent, so watched until it lands", async () => {
    const { raw } = rpc({ history: [{ slot: 5, status: { confirmationStatus: "processed" } }], status: [null, { confirmationStatus: "confirmed" }] });
    raw.sendRawTransaction.mockImplementationOnce(async () =>
      Promise.reject(new SendTransactionError({ action: "simulate", signature: "", transactionMessage: "Transaction simulation failed: This transaction has already been processed" }))
    );
    const connection = { ...raw, simulateTransaction: ok };
    await expect(solanaHandlers({ connection: connection as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned())).resolves.toEqual(expect.any(String));
    // web3.js 3.x drops the node's words when there are logs: the network's own answer decides.
    const { raw: raw3 } = rpc({ history: [{ slot: 5, status: { confirmationStatus: "processed" } }], status: [null, { confirmationStatus: "confirmed" }] });
    raw3.sendRawTransaction.mockImplementationOnce(async () => Promise.reject(Object.assign(new Error("Simulation failed. Message: log."), { transactionMessage: "log" })));
    await expect(solanaHandlers({ connection: { ...raw3, simulateTransaction: ok } as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned())).resolves.toEqual(expect.any(String));
    // A refusal whose lookup can't be read: watched, never called "nothing sent".
    const { raw: blind } = rpc({ history: [new Error("rpc down")], status: [null, { confirmationStatus: "confirmed" }] });
    blind.sendRawTransaction.mockImplementationOnce(async () => Promise.reject(new SendTransactionError({ action: "simulate", signature: "", transactionMessage: "x" })));
    await expect(solanaHandlers({ connection: { ...blind, simulateTransaction: ok } as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned())).resolves.toEqual(expect.any(String));
    // An older web3.js's refusal (message only) is still a refusal.
    const older = { simulateTransaction: ok, getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [null] }), sendRawTransaction: vi.fn(async () => Promise.reject(new Error("failed to send transaction: Transaction simulation failed: Blockhash not found"))) };
    await expect(solanaHandlers({ connection: older as never, wallet, VersionedTransaction }).sendSolanaTransaction!(unsigned())).rejects.toThrow(/failed to send transaction/);
    expect(older.sendRawTransaction).toHaveBeenCalledOnce();
  }, 15_000); // three sends, each waiting the real 2 s between re-sends
});

// Sunrise's stock orders are version-1 transactions: web3.js 1.x reads one but can't re-encode it, so the wallet signs
// the raw bytes (Wallet Standard), and the order is posted back to RAVN, never broadcast. A real order (2026-12-08).
describe("solanaHandlers: version-1 transactions (Sunrise's stock orders)", () => {
  const order = (guardFixtures as { name: string; execution: { transaction?: { serialized?: string } } }[]).find(
    (f) => f.name === "-2 usdc->nvda sunrise (v1, the solver's fill in the same transaction)"
  )!.execution.transaction!.serialized!;
  const bytes = Uint8Array.from(Buffer.from(order, "base64"));
  // The wallet's answer: the user's signature (the first, right after the message) filled in.
  const firstSig = bytes.length - 64 * bytes[1];
  const signedBytes = Uint8Array.from(bytes, (b, i) => (i >= firstSig && i < firstSig + 64 ? 7 : b));
  const wallet = { signTransaction: vi.fn() };
  const connection = { simulateTransaction: vi.fn(), sendRawTransaction: vi.fn() };

  it("signs the raw bytes and returns the wallet's untouched: never web3.js, never simulated, never sent", async () => {
    const signRawTransaction = vi.fn(async (tx: Uint8Array) => {
      expect([...tx]).toEqual([...bytes]);
      return signedBytes;
    });
    const out = await solanaHandlers({ connection: connection as never, wallet, VersionedTransaction, signRawTransaction }).signSolanaTransaction!(order);
    expect(out).toBe(Buffer.from(signedBytes).toString("base64"));
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    expect(connection.simulateTransaction).not.toHaveBeenCalled();
    expect(connection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("passes the real orders as Solflare signed them: longer, its own checks appended, the user's signature first", async () => {
    for (const pair of signedPairs.pairs) {
      const answer = Uint8Array.from(Buffer.from(pair.signed, "base64"));
      expect(answer.length).toBeGreaterThan(Buffer.from(pair.unsigned, "base64").length);
      const handlers = solanaHandlers({ connection: connection as never, wallet, VersionedTransaction, signRawTransaction: vi.fn(async () => answer) });
      expect(await handlers.signSolanaTransaction!(pair.unsigned)).toBe(pair.signed);
    }
  });

  it("refuses an answer the wallet didn't sign as the swap's wallet: unsigned, another fee payer, other signers, not version 1", async () => {
    const [pair] = signedPairs.pairs;
    const real = Uint8Array.from(Buffer.from(pair.signed, "base64"));
    const first = real.length - 64 * real[1];
    const edited = (edit: (b: Uint8Array) => void) => {
      const b = real.slice();
      edit(b);
      return b;
    };
    for (const answer of [
      bytes, // the unsigned order back
      undefined as unknown as Uint8Array, // nothing
      edited((b) => b.fill(0, first, first + 64)), // the user's signature empty
      edited((b) => void (b[50] ^= 1)), // another fee payer
      edited((b) => void (b[1] = 2)), // other signers
      edited((b) => void (b[0] = 0x80)), // not version 1
    ]) {
      const handlers = solanaHandlers({ connection: connection as never, wallet, VersionedTransaction, signRawTransaction: vi.fn(async () => answer) });
      await expect(handlers.signSolanaTransaction!(pair.unsigned)).rejects.toThrow(/didn't sign this transaction as the swap's wallet. Nothing was sent/);
    }
  });

  it("refuses before the wallet sees it without a raw signer, and refuses to broadcast one", async () => {
    const handlers = solanaHandlers({ connection: connection as never, wallet, VersionedTransaction });
    await expect(handlers.signSolanaTransaction!(order)).rejects.toThrow(/version 1 .*signRawTransaction.*Nothing was sent/);
    const withRaw = solanaHandlers({ connection: connection as never, wallet, VersionedTransaction, signRawTransaction: vi.fn() });
    await expect(withRaw.sendSolanaTransaction!(order)).rejects.toThrow(/posted back to RAVN, never broadcast/);
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    expect(connection.sendRawTransaction).not.toHaveBeenCalled();
  });

  const standard = (name: string, versions?: unknown[]) => {
    const signTransaction = vi.fn(async (input: { account: unknown; transaction: Uint8Array; chain?: string }) => [{ signedTransaction: input.transaction.slice().reverse() }]);
    return {
      name,
      accounts: [{ address: "A1" }, { address: "B2" }],
      features: { "solana:signTransaction": { signTransaction, ...(versions ? { supportedTransactionVersions: versions } : {}) } },
      signTransaction,
    };
  };

  it("walletStandardRawSigner: solana:signTransaction on the bytes, for the connected account, on mainnet", async () => {
    const w = standard("Phantom");
    const out = await walletStandardRawSigner(w, "B2")(bytes);
    expect(w.signTransaction).toHaveBeenCalledWith({ account: { address: "B2" }, transaction: bytes, chain: "solana:mainnet" });
    expect([...out]).toEqual([...bytes].reverse());
    await expect(walletStandardRawSigner(w, "nobody")(bytes)).rejects.toThrow(/no connected account.*nothing was sent/);
    await expect(walletStandardRawSigner({ name: "x", accounts: [{ address: "A1" }], features: {} })(bytes)).rejects.toThrow(/can't sign a transaction's bytes/);
  });

  it("signsSolanaV1: the wallets a real swap proved, or with anyWallet any wallet that signs transactions", () => {
    expect(signsSolanaV1(standard("Solflare"))).toBe(true);
    expect(signsSolanaV1(standard("Phantom", ["legacy", 0]))).toBe(true);
    expect(signsSolanaV1(standard("Backpack"))).toBe(false);
    // Wallets declare only legacy and version 0 (the standard has no version 1): anyWallet can't read more from that.
    expect(signsSolanaV1(standard("Solflare", ["legacy", 0]), { anyWallet: true })).toBe(true);
    expect(signsSolanaV1(standard("Backpack", ["legacy", 0]), { anyWallet: true })).toBe(true);
    expect(signsSolanaV1({ name: "Phantom", accounts: [], features: {} })).toBe(false);
    expect(signsSolanaV1({ name: "Backpack", accounts: [], features: {} }, { anyWallet: true })).toBe(false);
    expect(signsSolanaV1(null)).toBe(false);
  });
});
