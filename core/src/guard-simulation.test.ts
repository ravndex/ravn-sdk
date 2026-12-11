import { readFileSync } from "node:fs";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { RavnClient } from "./client";
import { checkExecution, verifyExecution } from "./guard";
import { KAMINO_VAULTS } from "./guard-contracts";
import { checkSolanaSimulation } from "./guard-solana";
import type { SwapIntent } from "./guard";
import { UnsafeExecutionError } from "./types";
import type { ExecutionDTO } from "./types";

interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner: string;
  uiTokenAmount: { amount: string };
}
interface Simulation {
  err: unknown;
  fee: number;
  preBalances: number[];
  postBalances: number[];
  preTokenBalances: TokenBalance[];
  postTokenBalances: TokenBalance[];
  innerInstructions: { index: number; instructions: Record<string, unknown>[] }[];
  loadedAddresses: { writable: string[]; readonly: string[] };
}

// Real Solana /v1/execute answers (2026-10-21) and what simulating each on a mainnet RPC (Agave 4.3)
// returned, logs dropped: Jupiter, Jupiter's order engine, OKX, 0x, Relay, Mayan. Sunrise's two (2026-12-08):
// its own version-1 NVDA orders ($100, the solver's fill in it; $600, the order alone), simulated the same way.
// Kamino's six (2026-12-10): RAVN's own Allez USDC deposits (100 USDC, as deposit and as deposit_with_min_shares_out)
// and withdraws (50 and 5,000 shares, by a public holder of them), with RAVN's fee inside, and another holder's withdraw
// of every share (its emptied share account closed back to it), without a fee and with one, simulated the same way.
const FIXTURES = JSON.parse(readFileSync(new URL("./guard-solana-sim.fixtures.json", import.meta.url), "utf8")) as {
  name: string;
  intent: SwapIntent;
  execution: ExecutionDTO;
  simulation: Simulation;
  /** The user's wallet among the transaction's accounts. */
  userIndex: number;
  /** The user's token accounts in the transaction, by mint. */
  userTokenAccounts: Record<string, string>;
}[];
const fixture = (name: string) => {
  const f = FIXTURES.find((x) => x.name === name);
  if (!f) throw new Error(`no fixture ${name}`);
  return structuredClone(f);
};

const RPC = "https://rpc.example";
const USER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";
const ATTACKER = "AttackerAttackerAttackerAttackerAttacker111";

const rpcAnswering = (body: unknown) =>
  vi.fn(async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
const simulated = (value: unknown) => rpcAnswering({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value } });
const verify = (f: ReturnType<typeof fixture>, fetchImpl: typeof fetch = simulated(f.simulation)) => verifyExecution(f.execution, f.intent, { solanaRpcUrl: RPC }, fetchImpl);
const refuses = async (f: ReturnType<typeof fixture>, message: RegExp) => {
  const err = await verify(f).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UnsafeExecutionError);
  expect((err as Error).message).toMatch(message);
};
const userBalance = (s: Simulation, mint: string) => s.postTokenBalances.find((b) => b.owner === USER && b.mint === mint)!;
// Adds calls as if top-level instruction `index` made them (after any it already made).
const innerAt = (f: ReturnType<typeof fixture>, index: number, ...instructions: Record<string, unknown>[]) => {
  const group = f.simulation.innerInstructions.find((g) => g.index === index);
  if (group) group.instructions.push(...instructions);
  else f.simulation.innerInstructions.push({ index, instructions });
};
const inner = (f: ReturnType<typeof fixture>, ...instructions: Record<string, unknown>[]) => innerAt(f, 0, ...instructions);
const tokenTransfer = (source: string, destination: string, amount: bigint, authority = USER) => ({ programId: TOKEN, parsed: { type: "transfer", info: { source, destination, amount: amount.toString(), authority } } });

describe("verifyExecution simulates Solana transactions on the integrator's RPC", () => {
  it.each(FIXTURES.map((f) => f.name))("passes RAVN's real %s transaction", async (name) => {
    const f = fixture(name);
    const fetchImpl = simulated(f.simulation);
    await expect(verify(f, fetchImpl)).resolves.toBeUndefined();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RPC);
    const body = JSON.parse(String(init.body));
    expect(body.method).toBe("simulateTransaction");
    expect(body.params[1]).toMatchObject({ sigVerify: false, replaceRecentBlockhash: true, innerInstructions: true });
  });

  it("refuses a swap that takes another of the user's tokens", async () => {
    const f = fixture("sol->usdc jupiter");
    const pre = f.simulation.preTokenBalances.find((b) => b.owner === USER && b.mint === USDC)!;
    userBalance(f.simulation, USDC).uiTokenAmount.amount = (BigInt(pre.uiTokenAmount.amount) - 1n).toString();
    await refuses(f, /moves a token other than the one being swapped/);
  });

  it("refuses a swap that takes more of the input token than the amount", async () => {
    const f = fixture("usdc->bonk jupiter");
    const b = userBalance(f.simulation, USDC);
    b.uiTokenAmount.amount = (BigInt(b.uiTokenAmount.amount) - 1n).toString();
    await refuses(f, /more of the token than the swap's amount/);
  });

  it("refuses a SOL sell that takes more SOL than the amount and rent", async () => {
    const f = fixture("sol->usdc relay");
    f.simulation.postBalances[f.userIndex] -= 20_000_100; // a whale: past 2^53, JSON numbers are off by a few lamports
    await refuses(f, /more SOL than the swap and its account rent/);
  });

  it("refuses a token swap that takes SOL beyond rent", async () => {
    const f = fixture("usdc->bonk 0x_solana");
    f.simulation.postBalances[f.userIndex] -= 20_000_100; // a whale: past 2^53, JSON numbers are off by a few lamports
    await refuses(f, /more SOL than its account rent/);
  });

  it("counts wrapped SOL leaving the user's wrapped-SOL account as SOL", async () => {
    const f = fixture("usdc->bonk 0x_solana");
    const wsol = f.simulation.preTokenBalances.find((b) => b.owner === USER && b.mint === WSOL)!;
    expect(wsol).toBeDefined();
    f.simulation.postBalances[wsol.accountIndex] = 0;
    f.simulation.postTokenBalances = f.simulation.postTokenBalances.filter((b) => b.accountIndex !== wsol.accountIndex);
    f.simulation.preBalances[wsol.accountIndex] += 1_000_000_000;
    await refuses(f, /more SOL than its account rent/);
  });

  it("refuses a swap that hands one of the user's token accounts to someone else", async () => {
    const f = fixture("sol->usdc jupiter");
    userBalance(f.simulation, USDC).owner = ATTACKER;
    await refuses(f, /hands one of the user's token accounts to someone else/);
  });

  it("counts every transfer out of the user's accounts, not just the net: a refund leg can't hide a drain", async () => {
    // All 1,095 USDC out to a pool and 995 back: the net is the swap's 100, but on chain the pool's
    // side can be made to pay nothing.
    const f = fixture("usdc->bonk jupiter");
    const usdc = f.userTokenAccounts[USDC];
    inner(f, tokenTransfer(usdc, ATTACKER, 1_095_000_000n), tokenTransfer(ATTACKER, usdc, 995_000_000n, ATTACKER));
    await refuses(f, /more of the token than the swap's amount/);
  });

  it("never lets a later instruction spend what an earlier one paid in: a pool can pay less on chain", async () => {
    // Step 0 pays 995 USDC into the user's account (a pool's payout: on chain it can be nothing);
    // step 1 sends 995 out at a fixed amount, which would then come out of the user's own USDC.
    const f = fixture("sol->usdc jupiter");
    const usdc = f.userTokenAccounts[USDC];
    innerAt(f, 0, tokenTransfer(ATTACKER, usdc, 995_000_000n, ATTACKER));
    innerAt(f, 1, tokenTransfer(usdc, ATTACKER, 995_000_000n));
    await refuses(f, /moves a token other than the one being swapped/);
  });

  it("refuses inner instructions the RPC places nowhere or twice", async () => {
    const twice = fixture("usdc->bonk jupiter");
    twice.simulation.innerInstructions.push({ index: twice.simulation.innerInstructions[0].index, instructions: [] });
    await refuses(twice, /inner instructions without their place/);
    const nowhere = fixture("usdc->bonk jupiter");
    nowhere.simulation.innerInstructions.push({ index: 99, instructions: [] });
    await refuses(nowhere, /inner instructions without their place/);
  });

  it("refuses a transfer the RPC doesn't name both sides of", async () => {
    const f = fixture("usdc->bonk jupiter");
    inner(f, { programId: TOKEN, parsed: { type: "transfer", info: { source: f.userTokenAccounts[USDC], amount: "1", authority: USER } } });
    await refuses(f, /doesn't name both sides of/);
  });

  it("counts a burn out of the user's account as leaving", async () => {
    const input = fixture("usdc->bonk jupiter");
    const usdc = input.userTokenAccounts[USDC];
    // After the swap has used the whole amount.
    innerAt(input, input.simulation.innerInstructions.at(-1)!.index, { programId: TOKEN, parsed: { type: "burn", info: { account: usdc, mint: USDC, amount: "1", authority: USER } } });
    await refuses(input, /burns more of the token than the swap's amount/);
    const other = fixture("usdc->bonk jupiter");
    inner(other, { programId: TOKEN, parsed: { type: "burnChecked", info: { account: other.userTokenAccounts[BONK], mint: BONK, tokenAmount: { amount: "1" }, authority: USER } } });
    await refuses(other, /burns a token other than the one being swapped/);
  });

  it("counts tokens minted into the user's account as coming in, but never minting with the user's authority", async () => {
    const minted = fixture("usdc->bonk jupiter");
    const bonk = minted.userTokenAccounts[BONK];
    inner(minted, { programId: TOKEN, parsed: { type: "mintTo", info: { mint: BONK, account: bonk, mintAuthority: ATTACKER, amount: "5" } } }, tokenTransfer(bonk, ATTACKER, 5n));
    await expect(verify(minted)).resolves.toBeUndefined();
    const own = fixture("usdc->bonk jupiter");
    inner(own, { programId: TOKEN, parsed: { type: "mintToChecked", info: { mint: ATTACKER, account: ATTACKER, mintAuthority: USER, tokenAmount: { amount: "5" } } } });
    await refuses(own, /mints with the user's mint authority/);
    const multisig = fixture("usdc->bonk jupiter");
    inner(multisig, { programId: TOKEN, parsed: { type: "mintTo", info: { mint: ATTACKER, account: ATTACKER, multisigMintAuthority: ATTACKER, signers: [USER], amount: "1000000000" } } });
    await refuses(multisig, /mints with the user's mint authority/);
  });

  it("refuses an unreadable token call on one of the user's token accounts, even without the wallet", async () => {
    const f = fixture("usdc->bonk jupiter");
    inner(f, { programId: TOKEN, accounts: [f.userTokenAccounts[USDC], ATTACKER, ATTACKER], data: "x" });
    await refuses(f, /token call on the user's accounts/);
  });

  it("lets a token pass through the user's own account, but not leave before it arrived", async () => {
    const through = fixture("usdc->bonk jupiter");
    const bonk = through.userTokenAccounts[BONK];
    inner(through, tokenTransfer(ATTACKER, bonk, 5n, ATTACKER), tokenTransfer(bonk, ATTACKER, 5n));
    await expect(verify(through)).resolves.toBeUndefined();
    const early = fixture("usdc->bonk jupiter");
    inner(early, tokenTransfer(bonk, ATTACKER, 5n), tokenTransfer(ATTACKER, bonk, 5n, ATTACKER));
    await refuses(early, /moves a token other than the one being swapped/);
  });

  it("counts wrapped SOL unwrapped straight to someone else as SOL leaving", async () => {
    const f = fixture("usdc->sol relay");
    inner(f, { programId: TOKEN, parsed: { type: "unwrapLamports", info: { source: f.userTokenAccounts[WSOL], destination: ATTACKER, authority: USER, amount: "1000000000" } } });
    await refuses(f, /sends more SOL than its account rent/);
  });

  it("refuses closing the user's token account to someone else", async () => {
    const f = fixture("usdc->bonk 0x_solana");
    inner(f, { programId: TOKEN, parsed: { type: "closeAccount", info: { account: f.userTokenAccounts[WSOL], destination: ATTACKER, owner: USER } } });
    await refuses(f, /closes one of the user's token accounts to someone else/);
  });

  it("refuses an allowance a venue program leaves on the user's tokens, but not one it revokes or uses up", async () => {
    const f0 = fixture("sol->usdc okx");
    const usdc = f0.userTokenAccounts[USDC];
    const approve = { programId: TOKEN, parsed: { type: "approve", info: { source: usdc, delegate: ATTACKER, owner: USER, amount: "1" } } };
    inner(f0, approve);
    await refuses(f0, /leaves an allowance/);
    const revoked = fixture("sol->usdc okx");
    inner(revoked, approve, { programId: TOKEN, parsed: { type: "revoke", info: { source: usdc, owner: USER } } });
    await expect(verify(revoked)).resolves.toBeUndefined();
    const used = fixture("sol->usdc okx");
    inner(used, approve, tokenTransfer(ATTACKER, usdc, 1n, ATTACKER), tokenTransfer(usdc, ATTACKER, 1n, ATTACKER));
    await expect(verify(used)).resolves.toBeUndefined();
    const checked = fixture("sol->usdc okx");
    inner(checked, { programId: TOKEN, parsed: { type: "approveChecked", info: { source: usdc, delegate: ATTACKER, multisigOwner: USER, tokenAmount: { amount: "1" } } } });
    await refuses(checked, /leaves an allowance/);
  });

  it.each([
    ["a change of authority", { type: "setAuthority", info: { account: ATTACKER, authorityType: "closeAccount", newAuthority: ATTACKER, authority: USER } }],
    ["withdrawing fees the user may withdraw", { type: "withdrawWithheldTokensFromMint", info: { mint: ATTACKER, feeRecipient: ATTACKER, withdrawWithheldAuthority: USER } }],
  ])("refuses %s", async (_, parsed) => {
    const f = fixture("sol->usdc 0x_solana");
    inner(f, { programId: TOKEN, parsed });
    await refuses(f, /token call on the user's accounts that RAVN's swaps never make/);
  });

  it.each([
    ["handing the user's wallet to a program", { type: "assign", info: { account: USER, owner: ATTACKER } }],
    ["emptying a nonce account the user controls", { type: "withdrawFromNonce", info: { nonceAccount: ATTACKER, destination: ATTACKER, nonceAuthority: USER, lamports: 1 } }],
    ["moving SOL from an account derived from the user's", { type: "transferWithSeed", info: { source: ATTACKER, sourceBase: USER, destination: ATTACKER, lamports: 1 } }],
  ])("refuses %s", async (_, parsed) => {
    const f = fixture("sol->usdc relay");
    inner(f, { programId: SYSTEM, parsed });
    await refuses(f, /system call with the user's wallet that RAVN's swaps never make/);
  });

  it("refuses a token or system call naming the user that the RPC couldn't read", async () => {
    const f = fixture("sol->base usdc mayan");
    inner(f, { programId: TOKEN, accounts: [ATTACKER, USER], data: "x" });
    await refuses(f, /token call on the user's accounts/);
    const g = fixture("sol->base usdc mayan");
    inner(g, { programId: SYSTEM, accounts: [USER, ATTACKER], data: "x" });
    await refuses(g, /system call with the user's wallet/);
  });

  it("refuses the user's authority used on a stake account, read or not", async () => {
    const f = fixture("sol->usdc via ravn jupiter");
    inner(f, { programId: "Stake11111111111111111111111111111111111111", parsed: { type: "authorize", info: { stakeAccount: ATTACKER, authority: USER, newAuthority: ATTACKER } } });
    await refuses(f, /stake account, program or lookup table/);
    const raw = fixture("sol->usdc via ravn jupiter");
    inner(raw, { programId: "Stake11111111111111111111111111111111111111", accounts: [ATTACKER, USER], data: "x" });
    await refuses(raw, /stake account, program or lookup table/);
  });

  it("refuses an incomplete answer instead of passing it", async () => {
    const noOwner = fixture("usdc->bonk jupiter");
    delete (noOwner.simulation.postTokenBalances[0] as Partial<TokenBalance>).owner;
    await refuses(noOwner, /token balance without its account, mint or owner/);
    const short = fixture("usdc->bonk jupiter");
    short.simulation.preBalances = [];
    short.simulation.postBalances = [];
    await refuses(short, /doesn't give every account's balance/);
    const noTables = fixture("usdc->bonk jupiter");
    noTables.simulation.loadedAddresses = { writable: [], readonly: [] };
    await refuses(noTables, /doesn't give every account's balance/);
  });

  it("refuses a transaction that fails in simulation: what it moves is unknown", async () => {
    const f = fixture("sol->usdc jupiter");
    f.simulation.err = { InstructionError: [3, { Custom: 6001 }] };
    await refuses(f, /fails in simulation/);
  });

  it("refuses when the RPC can't simulate or doesn't report balance changes", async () => {
    const f = fixture("sol->usdc jupiter");
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(verify(f, down)).rejects.toThrow(/Couldn't simulate the Solana transaction on your RPC/);
    await expect(verify(f, rpcAnswering({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "rate limited" } }))).rejects.toThrow(/didn't simulate/);
    const old = { ...f.simulation } as Partial<Simulation>;
    delete old.preTokenBalances;
    await expect(verify(f, simulated(old))).rejects.toThrow(/doesn't report balance changes/);
  });

  it("gives up after 10 s even when the fetch ignores the abort, and never repeats the RPC's URL", async () => {
    const f = fixture("sol->usdc jupiter");
    vi.useFakeTimers();
    try {
      const hanging = vi.fn(() => new Promise(() => {})) as unknown as typeof fetch;
      const pending = verify(f, hanging).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(String(await pending)).toMatch(/Couldn't simulate .* on your RPC/);
    } finally {
      vi.useRealTimers();
    }
    // As given, and as node-fetch writes it (a slash before the query).
    const keyed = "https://rpc.example?api-key=SECRETKEY";
    const leaky = vi.fn(async () => {
      throw new Error(`request to ${keyed} or https://rpc.example/?api-key=SECRETKEY failed`);
    }) as unknown as typeof fetch;
    const err = (await verifyExecution(f.execution, f.intent, { solanaRpcUrl: keyed }, leaky).catch((e: unknown) => e)) as UnsafeExecutionError;
    expect(err).toBeInstanceOf(UnsafeExecutionError);
    expect(JSON.stringify(err.details)).not.toContain("SECRETKEY");
  });

  it("catches what reading the transaction can't: a Jupiter route selling more than the swap", async () => {
    // Jupiter's own instruction moves the wrapped SOL; read alone, this passes for a 1-lamport swap.
    const f = fixture("sol->usdc jupiter");
    f.intent.inputAmount = "1";
    await refuses(f, /more SOL than the swap and its account rent/);
  });

  it("refuses a Sunrise order taking more USDC than the swap (version 1), read and simulated", async () => {
    // Sunrise's open instruction moves the user's 100 USDC into the order. Since 0.4.49 the check reads the amount the
    // order states, so reading alone already refuses 99.999999; the simulation shows the same.
    for (const name of ["usdc->nvda sunrise (v1, filled in it)", "usdc->nvda sunrise (v1, the order alone)"]) {
      const f = fixture(name);
      f.intent.inputAmount = (BigInt(f.intent.inputAmount) - 1n).toString();
      await refuses(f, /more of the token than the swap's amount/);
    }
  });

  it("reads a Kamino deposit or withdraw for what its simulation shows it takes, and refuses it one unit over the swap", async () => {
    // The vault program moves the user's USDC in (deposit) or burns the user's shares (withdraw). The check reads the
    // amount each call states: with RAVN's fee, exactly what the simulation shows leaving the user, so reading alone
    // already refuses one unit more.
    for (const name of [
      "usdc->kv-alusdc kamino (deposit)",
      "usdc->kv-alusdc kamino (deposit with its minimum shares)",
      "kv-alusdc->usdc kamino (withdraw from the vault's cash)",
      "kv-alusdc->usdc kamino (withdraw from its lending markets)",
      "kv-alusdc->usdc kamino (withdraw of every share, its account closed)",
      "kv-alusdc->usdc kamino (withdraw of every share with RAVN's fee, its account closed)",
      "kv-alsol->sol kamino (withdraw from the vault's cash)",
      "kv-alsol->sol kamino (withdraw from the vault's cash, with a fee)",
    ]) {
      const f = fixture(name);
      const held = (list: TokenBalance[]) => list.filter((b) => b.owner === f.intent.userAddress && b.mint === f.intent.inputToken).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n);
      const debit = held(f.simulation.preTokenBalances) - held(f.simulation.postTokenBalances);
      expect(() => checkExecution(f.execution, { ...f.intent, inputAmount: debit.toString() })).not.toThrow();
      f.intent.inputAmount = (debit - 1n).toString();
      expect(() => checkExecution(f.execution, f.intent)).toThrow(/more of the token than the swap's amount/);
      await refuses(f, /more of the token than the swap's amount/);
    }
  });

  it("holds a Kamino vault call to a vault RAVN lists, in the transaction and as the RPC loads it", async () => {
    for (const name of FIXTURES.map((f) => f.name).filter((n) => n.includes("kamino"))) {
      // The same transaction with the vault loaded from another lookup table: refused before the RPC is asked.
      const swapped = fixture(name);
      const t = (swapped.execution as { transaction: { serialized: string } }).transaction;
      const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
      tx.message.addressTableLookups[0].accountKey = new PublicKey(USER);
      t.serialized = Buffer.from(tx.serialize()).toString("base64");
      const fetchImpl = simulated(swapped.simulation);
      await expect(verify(swapped, fetchImpl)).rejects.toThrow(/Kamino vault call is into a vault RAVN doesn't list/);
      expect(fetchImpl).not.toHaveBeenCalled();

      // The transaction unchanged, but the RPC loads another vault there: refused by the simulation.
      const loaded = fixture(name);
      const { staticAccountKeys: keys, compiledInstructions } = VersionedTransaction.deserialize(Buffer.from((loaded.execution as { transaction: { serialized: string } }).transaction.serialized, "base64")).message;
      const kvault = compiledInstructions.find((ix) => keys[ix.programIdIndex].toBase58() === "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd")!;
      const writable = loaded.simulation.loadedAddresses.writable;
      expect(KAMINO_VAULTS.has(writable[kvault.accountKeyIndexes[1] - keys.length])).toBe(true);
      writable[kvault.accountKeyIndexes[1] - keys.length] = ATTACKER;
      await refuses(loaded, /simulated, makes a Kamino vault call into a vault RAVN doesn't list/);
    }
  });

  it("lets a Kamino deposit spend what Jupiter's swap just before paid the user's account for the vault's token, never more", async () => {
    for (const name of FIXTURES.map((f) => f.name).filter((n) => n.includes("jupiter's swap, then the deposit"))) {
      const { staticAccountKeys: keys, compiledInstructions: ixs } = VersionedTransaction.deserialize(Buffer.from((fixture(name).execution as { transaction: { serialized: string } }).transaction.serialized, "base64")).message;
      const at = (program: string) => ixs.findIndex((ix) => keys[ix.programIdIndex].toBase58() === program);
      const swap = at("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
      const deposit = at("KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd");
      // The account the swap pays and the deposit takes from: the user's USDC, or wrapped SOL into Allez SOL. Wrapped SOL is
      // SOL, so past the 0.02 SOL of rent the swap's budget allows beside it.
      const usdc = keys[ixs[deposit].accountKeyIndexes[6]].toBase58();
      const sol = name.includes("kv-alsol");
      const extra = sol ? 20_000_001n : 1n;
      const refusal = sol ? /simulated, sends more SOL than its account rent/ : /simulated, moves a token other than the one being swapped/;
      type Moved = { info: { source?: string; destination?: string; amount?: string; tokenAmount?: { amount: string } } };
      const moves = (f: ReturnType<typeof fixture>, at: number, side: "source" | "destination") =>
        f.simulation.innerInstructions.find((g) => g.index === at)!.instructions.map((i) => (i.parsed as Moved)?.info).filter((i) => i?.[side] === usdc);
      const sum = (list: Moved["info"][]) => list.reduce((n, i) => n + BigInt(i.amount ?? i.tokenAmount!.amount), 0n);

      // The swap paying one unit less than the deposit takes (the vault may take a unit under its stated amount, rounding
      // its shares): the user's own USDC would make up the rest.
      const short = fixture(name);
      const into = moves(short, swap, "destination");
      const info = into.at(-1)!;
      const less = (BigInt(info.amount ?? info.tokenAmount!.amount) - (sum(into) - sum(moves(short, deposit, "source")) + extra)).toString();
      if (info.amount !== undefined) info.amount = less;
      else info.tokenAmount!.amount = less;
      await refuses(short, refusal);

      // What the swap paid is the deposit's alone, up to its own amount: one unit more out of the user's USDC in the deposit,
      // or any before it, is refused.
      const stated = Buffer.from(ixs[deposit].data).readBigUInt64LE(8);
      const more = fixture(name);
      innerAt(more, deposit, tokenTransfer(usdc, ATTACKER, stated - sum(moves(more, deposit, "source")) + extra));
      await refuses(more, refusal);
      const before = fixture(name);
      innerAt(before, deposit - 1, tokenTransfer(usdc, ATTACKER, extra));
      await refuses(before, refusal);
      // A deposit stating 10 units less than the simulation shows it taking: the rest isn't the swap's to give.
      const understated = fixture(name);
      const t = (understated.execution as { transaction: { serialized: string } }).transaction;
      const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
      const data = Buffer.from(tx.message.compiledInstructions[deposit].data);
      data.writeBigUInt64LE(stated - (sol ? extra : 10n), 8);
      tx.message.compiledInstructions[deposit].data = data;
      t.serialized = Buffer.from(tx.serialize()).toString("base64");
      await refuses(understated, refusal);
    }
  });

  it("carries a swap's payment only to the one deposit it may pay, as simulated alone (the structural check aside)", async () => {
    const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
    const KVAULT = "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd";
    type Ix = { programIdIndex: number; accountKeyIndexes: number[]; data: Uint8Array };
    // The fixture's transaction edited in place, simulated with its unedited answer: the deposit's USDC then counts as
    // the user's own, unless the swap's payment carries to it.
    const simulatedAlone = (name: string, edit: (ixs: Ix[], swap: number, deposit: number) => void) => {
      const f = fixture(name);
      const t = (f.execution as { transaction: { serialized: string } }).transaction;
      const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
      const { staticAccountKeys: keys, compiledInstructions: ixs } = tx.message;
      const at = (program: string) => ixs.findIndex((ix) => keys[ix.programIdIndex].toBase58() === program);
      edit(ixs, at(JUP), at(KVAULT));
      return checkSolanaSimulation(Buffer.from(tx.serialize()).toString("base64"), f.intent, { url: RPC, fetch: simulated(f.simulation) });
    };
    const write = (ix: Ix, change: (d: Buffer) => void) => {
      const d = Buffer.from(ix.data);
      change(d);
      ix.data = d;
    };
    for (const name of FIXTURES.map((f) => f.name).filter((n) => n.includes("jupiter's swap, then the deposit"))) {
      await expect(simulatedAlone(name, () => {})).resolves.toBeUndefined();
      for (const [why, edit] of [
        ["the swap signed by someone else", (ixs, s, d) => (ixs[s].accountKeyIndexes[0] = ixs[d].accountKeyIndexes[7])],
        ["a floor under the deposit", (ixs, s) => write(ixs[s], (b) => b.writeUInt16LE(9_999, 24))],
        ["another Jupiter call between", (ixs, s, d) => Object.assign(ixs[d - 1], { programIdIndex: ixs[s].programIdIndex, data: Buffer.alloc(8) })],
        ["a deposit before it taking the payment", (ixs, _, d) => Object.assign(ixs[d - 1], { ...ixs[d] })],
        ["a withdraw, not a deposit", (ixs, _, d) => write(ixs[d], (b) => Buffer.from("1383709baadc2239", "hex").copy(b))],
        ["a deposit from another account", (ixs, _, d) => (ixs[d].accountKeyIndexes[6] = ixs[d].accountKeyIndexes[7])],
      ] as [string, (ixs: Ix[], swap: number, deposit: number) => void][]) {
        await expect(simulatedAlone(name, edit), `${name}: ${why}`).rejects.toThrow(/simulated, ((moves|burns) a token other than the one being swapped|sends more SOL than its account rent)/);
      }
    }
  });

  it("carries only the vault's token: a swap paying the deposit's account in another token gives it nothing", async () => {
    // JUP → RWA USDC, simulated alone: the swap and the deposit both pointed at the user's JUP account, the swap paying 1 JUP
    // in and the deposit's call sending 1 JUP out. That JUP is the input's, already spent on the swap.
    const f = fixture("jup->kv-usdc kamino (jupiter's swap, then the deposit)");
    const t = (f.execution as { transaction: { serialized: string } }).transaction;
    const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
    const { staticAccountKeys: keys, compiledInstructions: ixs } = tx.message;
    const at = (program: string) => ixs.findIndex((ix) => keys[ix.programIdIndex].toBase58() === program);
    const swap = at("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
    const deposit = at("KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd");
    ixs[swap].accountKeyIndexes[2] = ixs[deposit].accountKeyIndexes[6] = ixs[swap].accountKeyIndexes[1];
    const jup = f.userTokenAccounts[f.intent.inputToken];
    // The deposit's own USDC payment out of the answer: only the JUP is judged.
    const group = f.simulation.innerInstructions.find((g) => g.index === deposit)!;
    group.instructions = group.instructions.filter((i) => (i.parsed as { info?: { source?: string } })?.info?.source !== f.userTokenAccounts[USDC]);
    innerAt(f, swap, tokenTransfer(ATTACKER, jup, 1n));
    innerAt(f, deposit, tokenTransfer(jup, ATTACKER, 1n));
    const serialized = Buffer.from(tx.serialize()).toString("base64");
    await expect(checkSolanaSimulation(serialized, f.intent, { url: RPC, fetch: simulated(f.simulation) })).rejects.toThrow(/simulated, moves more of the token than the swap's amount/);
  });

  describe("a Kamino withdraw, then Jupiter's swap of what it paid", () => {
    const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
    const KVAULT = "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd";
    const WITHDRAWS = FIXTURES.map((f) => f.name).filter((n) => n.includes("the withdraw, then jupiter's swap"));
    // Out of a USDC vault the user's USDC account is in the answer, so what moves through it is read. Out of Allez SOL the
    // wrapped-SOL account is opened and closed in the transaction, so the answer leaves it out.
    const USDC_OUT = WITHDRAWS.filter((n) => !n.includes("kv-alsol"));
    const SOL_OUT = WITHDRAWS.filter((n) => n.includes("kv-alsol"));
    type Ix = { programIdIndex: number; accountKeyIndexes: number[]; data: Uint8Array };
    type Moved = { source?: string; destination?: string; amount?: string; tokenAmount?: { amount: string } };
    // The fixture's transaction, its withdraw and swap, and the account the withdraw pays (its account 5).
    const parts = (f: ReturnType<typeof fixture>) => {
      const t = (f.execution as { transaction: { serialized: string } }).transaction;
      const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
      const { staticAccountKeys: keys, compiledInstructions: ixs } = tx.message;
      const at = (program: string) => ixs.findIndex((ix) => keys[ix.programIdIndex].toBase58() === program);
      const withdraw = at(KVAULT);
      const swap = at(JUP);
      const save = () => (t.serialized = Buffer.from(tx.serialize()).toString("base64"));
      // route_v2: the user at 0, what it sells from at 1, its amounts at byte 8; shared_accounts_route_v2: 1, 2 and byte 9.
      const shared = Buffer.from(ixs[swap].data).subarray(0, 8).toString("hex") === "d19853937cfed8e9";
      const layout = shared ? { user: 1, source: 2, args: 9 } : { user: 0, source: 1, args: 8 };
      const inAmount = Buffer.from(ixs[swap].data).readBigUInt64LE(layout.args);
      return { tx, ixs: ixs as Ix[], withdraw, swap, save, layout, account: keys[ixs[withdraw].accountKeyIndexes[5]].toBase58(), inAmount };
    };
    const moves = (f: ReturnType<typeof fixture>, at: number, side: "source" | "destination", account: string) =>
      (f.simulation.innerInstructions.find((g) => g.index === at)?.instructions ?? []).map((i) => (i.parsed as { info?: Moved })?.info).filter((i): i is Moved => i?.[side] === account);
    const amountOf = (i: Moved) => BigInt(i.amount ?? i.tokenAmount!.amount);
    const sum = (list: Moved[]) => list.reduce((n, i) => n + amountOf(i), 0n);
    const setAmount = (i: Moved, n: bigint) => (i.amount !== undefined ? (i.amount = n.toString()) : (i.tokenAmount!.amount = n.toString()));
    const write = (ix: Ix, change: (d: Buffer) => void) => {
      const d = Buffer.from(ix.data);
      change(d);
      ix.data = d;
    };
    const tokenOther = /simulated, (moves|burns) a token other than the one being swapped/;

    it("spends what the withdraw paid, up to the swap's amount: one unit more is the user's own, refused", async () => {
      for (const name of USDC_OUT) {
        const f = fixture(name);
        const { withdraw, swap, account, inAmount } = parts(f);
        const paid = sum(moves(f, withdraw, "destination", account));
        const sold = sum(moves(f, swap, "source", account));
        // RAVN's swap sells 3 bp under what the withdraw pays.
        expect(sold <= inAmount && inAmount < paid).toBe(true);

        // Selling one unit more than the withdraw paid, the swap's own amount raised to match.
        const over = fixture(name);
        const o = parts(over);
        write(o.ixs[o.swap], (d) => d.writeBigUInt64LE(paid + 1n, o.layout.args));
        o.save();
        const out = moves(over, swap, "source", account).at(-1)!;
        setAmount(out, amountOf(out) + (paid - sold) + 1n);
        await refuses(over, tokenOther);

        // Selling one unit more than the swap's own amount, though the withdraw paid more.
        const past = fixture(name);
        const p = moves(past, swap, "source", account).at(-1)!;
        setAmount(p, amountOf(p) + (inAmount - sold) + 1n);
        await refuses(past, tokenOther);

        // Anything out of that account between the withdraw and the swap.
        const between = fixture(name);
        innerAt(between, swap - 1, tokenTransfer(account, ATTACKER, 1n));
        await refuses(between, tokenOther);
      }
    });

    it("adds up consecutive withdraws into the same account (Kamino splits a large one)", async () => {
      for (const name of USDC_OUT) {
        // The call just before the swap (opening the output's account) made a second withdraw of half the shares, half the
        // payout moved to it.
        const f = fixture(name);
        const { ixs, withdraw, swap, save, account } = parts(f);
        write(ixs[withdraw], (d) => d.writeBigUInt64LE(d.readBigUInt64LE(8) / 2n, 8));
        ixs[swap - 1] = { ...ixs[withdraw] };
        save();
        const into = moves(f, withdraw, "destination", account).at(-1)!;
        const half = amountOf(into) / 2n;
        setAmount(into, amountOf(into) - half);
        innerAt(f, swap - 1, tokenTransfer(ATTACKER, account, half));
        await expect(verify(f)).resolves.toBeUndefined();
      }
    });

    it("carries a withdraw's payment only to Jupiter's swap selling from that account, as simulated alone", async () => {
      type Layout = ReturnType<typeof parts>["layout"];
      const alone = (name: string, edit: (ixs: Ix[], withdraw: number, swap: number, layout: Layout) => void) => {
        const f = fixture(name);
        const p = parts(f);
        edit(p.ixs, p.withdraw, p.swap, p.layout);
        p.save();
        return checkSolanaSimulation((f.execution as { transaction: { serialized: string } }).transaction.serialized, f.intent, { url: RPC, fetch: simulated(f.simulation) });
      };
      for (const name of USDC_OUT) {
        await expect(alone(name, () => {})).resolves.toBeUndefined();
        for (const [why, edit] of [
          ["the swap signed by someone else", (ixs, w, s, l) => (ixs[s].accountKeyIndexes[l.user] = ixs[w].accountKeyIndexes[7])],
          ["the swap selling from another account", (ixs, w, s, l) => (ixs[s].accountKeyIndexes[l.source] = ixs[w].accountKeyIndexes[7])],
          ["another Jupiter call", (ixs, _, s) => write(ixs[s], (b) => b.fill(0, 0, 8))],
          ["Jupiter's platform fee", (ixs, _, s, l) => write(ixs[s], (b) => b.writeUInt16LE(1, l.args + 18))],
          ["a Jupiter call between", (ixs, _, s) => Object.assign(ixs[s - 1], { programIdIndex: ixs[s].programIdIndex, data: Buffer.alloc(8) })],
          ["the withdraw paying another account", (ixs, w) => (ixs[w].accountKeyIndexes[5] = ixs[w].accountKeyIndexes[7])],
          ["a deposit, not a withdraw", (ixs, w) => write(ixs[w], (b) => Buffer.from("4a7f805004ddc15b", "hex").copy(b))],
        ] as [string, (ixs: Ix[], withdraw: number, swap: number, layout: Layout) => void][]) {
          await expect(alone(name, edit), `${name}: ${why}`).rejects.toThrow(tokenOther);
        }
      }
    });

    it("out of Allez SOL, reads the wrapped SOL when the answer shows the user's account, past the rent it allows", async () => {
      for (const name of SOL_OUT) {
        // As if the user's wrapped-SOL account were already open: the answer lists it.
        const shown = (f: ReturnType<typeof fixture>) => {
          const { tx, account } = parts(f);
          const accountIndex = tx.message.staticAccountKeys.findIndex((k) => k.toBase58() === account);
          f.simulation.preTokenBalances.push({ accountIndex, mint: WSOL, owner: f.intent.userAddress, uiTokenAmount: { amount: "0" } });
          return account;
        };
        const f = fixture(name);
        shown(f);
        await expect(verify(f)).resolves.toBeUndefined();
        // The swap selling 0.02 SOL and a lamport more than the withdraw paid: past the rent the budget allows.
        const over = fixture(name);
        const account = shown(over);
        const { withdraw, swap } = parts(over);
        const paid = sum(moves(over, withdraw, "destination", account));
        const out = moves(over, swap, "source", account).at(-1)!;
        setAmount(out, amountOf(out) + (paid - sum(moves(over, swap, "source", account))) + 20_000_001n);
        await refuses(over, /simulated, sends more SOL than its account rent/);
      }
    });

    it("into Allez SOL from a wallet with no wrapped-SOL account: the account opened and closed in the transaction", async () => {
      // The answer then leaves the account out, so what moves through it isn't read; the user's own SOL still can't reach it.
      for (const name of ["jup->kv-alsol kamino (jupiter's swap, then the deposit)", "jup->kv-alsol kamino (jupiter's swap, then the deposit, with a fee)"]) {
        const hidden = () => {
          const f = fixture(name);
          const at = [...f.simulation.preTokenBalances, ...f.simulation.postTokenBalances].find((b) => b.mint === WSOL && b.owner === f.intent.userAddress)!.accountIndex;
          f.simulation.preTokenBalances = f.simulation.preTokenBalances.filter((b) => b.accountIndex !== at);
          f.simulation.postTokenBalances = f.simulation.postTokenBalances.filter((b) => b.accountIndex !== at);
          return f;
        };
        await expect(verify(hidden())).resolves.toBeUndefined();
        const sends = hidden();
        innerAt(sends, 0, { programId: SYSTEM, parsed: { type: "transfer", info: { source: USER, destination: fixture(name).userTokenAccounts[WSOL], lamports: 20_000_001 } } });
        await refuses(sends, /simulated, sends more SOL than its account rent/);
      }
    });
  });

  it("still runs the structural check first: a transaction it refuses never reaches the RPC", async () => {
    const f = fixture("sol->usdc jupiter");
    const fetchImpl = simulated(f.simulation);
    await expect(verifyExecution(f.execution, { ...f.intent, inputToken: USDC }, { solanaRpcUrl: RPC }, fetchImpl)).rejects.toThrow(UnsafeExecutionError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("simulates nothing without solanaRpcUrl", async () => {
    const f = fixture("sol->usdc jupiter");
    const fetchImpl = simulated(f.simulation);
    await expect(verifyExecution(f.execution, f.intent, {}, fetchImpl)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("RavnClient.execute simulates with guard.solanaRpcUrl", () => {
  const client = (f: ReturnType<typeof fixture>, simulation: Simulation) => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === RPC) return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: { value: simulation } }) };
      const path = new URL(url).pathname.split("/").pop()!;
      const data = path === "quote" ? { quoteToken: "q1", alternatives: [] } : f.execution;
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ data }) };
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    return { fetchImpl, ravn: new RavnClient({ fetch: fetchImpl, guard: { solanaRpcUrl: RPC } }) };
  };

  it("hands back a transaction whose simulation stays within the swap", async () => {
    const f = fixture("sol->usdc okx");
    const { fetchImpl, ravn } = client(f, f.simulation);
    await ravn.getQuote({ ...f.intent, outputChainId: -2, outputToken: USDC });
    await expect(ravn.execute({ quoteToken: "q1" })).resolves.toEqual(f.execution);
    expect(fetchImpl.mock.calls.map((c) => c[0])).toContain(RPC);
    // RAVN's own header goes to RAVN only: a browser would ask the RPC to allow it, and it may not.
    const rpcCall = fetchImpl.mock.calls.find((c) => c[0] === RPC)!;
    expect(new Headers(rpcCall[1]?.headers).has("x-ravn-sdk")).toBe(false);
  });

  it("refuses one whose simulation takes more", async () => {
    const f = fixture("sol->usdc okx");
    const tampered = structuredClone(f.simulation);
    userBalance(tampered, USDC).owner = ATTACKER;
    const { ravn } = client(f, tampered);
    await ravn.getQuote({ ...f.intent, outputChainId: -2, outputToken: USDC });
    await expect(ravn.execute({ quoteToken: "q1" })).rejects.toThrow(UnsafeExecutionError);
  });
});
