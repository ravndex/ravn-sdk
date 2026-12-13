import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { encodeFunctionData, parseAbi } from "viem";
import { PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { MessageCompiledInstruction, MessageV0 } from "@solana/web3.js";
import { RavnClient } from "./client";
import { checkExecution } from "./guard";
import { KAMINO_VAULTS, KNOWN_CONTRACTS, separateSpender } from "./guard-contracts";
import { base58Decode32 } from "./guard-solana";
import type { SwapIntent } from "./guard";
import { associatedTokenAddress, sha256 } from "./guard-solana";
import { UnsafeExecutionError } from "./types";
import type { ExecutionDTO } from "./types";

// Real /v1/execute answers (2026-10-21), one per shape: every venue, execution type and chain kind
// RAVN hands out, with long swap calldata cut after its first words (nothing reads past them). Route's
// two (2026-10-25): Route's own builds in /v1/execute's shape, as Route isn't in RAVN's race yet.
// Metric's three (2026-10-25): RAVN's own builds for it (full calldata, which the check reads deep).
// Relay's three "v3.2" (2026-11-09): Relay's own builds through its v3.2 contracts, in /v1/execute's shape.
// Fynd's six (2026-11-06): RAVN's own builds, from a local server with Fynd switched on; their router moved to
// the one Fynd redeployed on 16 Nov (2026-11-22), whose calls are the same (it isn't named in the calldata).
// FlowRouter's three (2026-11-09): RAVN's own builds through getBestQuote, executeSwap and /v1's ready-to-sign.
// Mancer's four (2026-11-25): RAVN's own builds through getBestQuote, executeSwap and /v1's ready-to-sign, from a
// local server with Mancer switched on (the stock sell from a TSLA holder: Mancer can't simulate it, RAVN does).
// Velora's fourteen (2026-11-28): RAVN's own builds through its Velora and Velora Delta adapters, executeSwap and /v1's
// ready-to-sign, with RAVN's key on Velora's partners host: Market on Base (token and coin sells, one with RAVN's 25 bp
// fee), Arbitrum, Robinhood (a stock buy) and Avalanche (its own Augustus build); Delta on Base, bridged through Across
// (into Base and Ethereum) and CCTP (fast and standard, asked of Velora's CCTP bridges alone, and into Avalanche, its own pick).
// Khalani's one (2026-11-13): Khalani's own build of a real, unfunded order, in /v1/execute's shape, as Khalani
// isn't in RAVN's race yet.
// Transit's one (2026-11-22): RAVN's own build (its Transit adapter) of a real, unfunded order from Transit's
// quote API, in /v1/execute's shape, as Transit isn't in RAVN's race yet.
// Sunrise's two (2026-12-08): its own unsigned version-1 orders (Sunrise's /v1/quotes) for a USDC -> NVDA buy, in
// /v1/execute's shape: $100 (the solver's fill in the same transaction) and $600 (the order alone).
// Kamino's six (2026-12-10): RAVN's own builds (its Kamino adapter, from Kamino's instructions API) for Allez USDC, in
// /v1/execute's shape. With RAVN's 25 bp fee inside: a 100 USDC deposit, as `deposit` and as `deposit_with_min_shares_out`
// (which RAVN now sends: the same accounts, the least shares it accepts after the amount), and two withdraws by a public
// holder of its shares, 50 (from the vault's idle cash) and 5,000 (through its lending markets). And another holder's
// withdraw of every share, which closes the emptied share account back to the holder: without a fee (Kamino's own
// close, as RAVN's app builds it) and with RAVN's fee (RAVN's close, after the withdraw).
const FIXTURES = JSON.parse(readFileSync(new URL("./guard.fixtures.json", import.meta.url), "utf8")) as {
  name: string;
  intent: SwapIntent;
  execution: ExecutionDTO;
}[];
const fixture = (name: string) => {
  const f = FIXTURES.find((x) => x.name === name);
  if (!f) throw new Error(`no fixture ${name}`);
  return structuredClone(f);
};

const ATTACKER = "0x000000000000000000000000000000000000dead";
const RELAY_ROUTER = "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f"; // v3's, on Base
const FEE_WALLET = "0x12d2425fd88c693edb4de004e0c747879b7d6933";
const word = (v: string | bigint) => (typeof v === "bigint" ? v.toString(16) : v.replace(/^0x/, "").toLowerCase()).padStart(64, "0");
const approve = (spender: string, amount: bigint) => `0x095ea7b3${word(spender)}${word(amount)}`;
const transfer = (to: string, amount: bigint) => `0xa9059cbb${word(to)}${word(amount)}`;
const MAX = 2n ** 256n - 1n;

const refuses = (e: ExecutionDTO, intent: SwapIntent, message: RegExp) => {
  expect(() => checkExecution(e, intent)).toThrow(UnsafeExecutionError);
  expect(() => checkExecution(e, intent)).toThrow(message);
};

describe("checkExecution: what RAVN really returns", () => {
  it.each(FIXTURES.map((f) => [f.name, f] as const))("accepts %s", (_, f) => {
    expect(() => checkExecution(f.execution, f.intent)).not.toThrow();
  });
});

describe("checkExecution: EVM transactions", () => {
  const swap = () => fixture("8453 token->native relay");
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;

  it("refuses an approval to a spender RAVN doesn't route through", () => {
    const { execution, intent } = swap();
    const e = execution as Tx;
    e.approval!.data = approve(ATTACKER, 100_000_000n);
    e.calls![0].data = e.approval!.data;
    refuses(e, intent, /spender RAVN doesn't route through/);
  });

  it("refuses an approval beyond the swap's amount", () => {
    const { execution, intent } = swap();
    const e = execution as Tx;
    e.approval!.data = approve("0xccc88a9d1b4ed6b0eaba998850414b24f1c315be", MAX);
    e.calls![0].data = e.approval!.data;
    refuses(e, intent, /more than the swap's amount/);
  });

  it("accepts an unlimited approval only to a spender that needs the user's signature for each pull (CoW, Permit2)", () => {
    const { execution, intent } = fixture("8453 token->native cow");
    const e = execution as Extract<ExecutionDTO, { executionType: "SIGNATURE" }>;
    e.approval!.data = approve("0xC92E8bdf79f0507f65a392b0ab4667716BFE0110", MAX);
    e.approval!.amount = MAX.toString();
    expect(() => checkExecution(e, intent)).not.toThrow();
  });

  it("knows CoW on Robinhood Chain: its order, and an unlimited approval to its vault relayer there", () => {
    const { execution, intent } = fixture("4663 token->token cow");
    const e = execution as Extract<ExecutionDTO, { executionType: "SIGNATURE" }>;
    e.approval!.data = approve("0xC92E8bdf79f0507f65a392b0ab4667716BFE0110", MAX);
    e.approval!.amount = MAX.toString();
    expect(() => checkExecution(e, intent)).not.toThrow();
  });

  it("refuses an approval of another token", () => {
    const { execution, intent } = swap();
    const e = execution as Tx;
    e.approval!.to = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";
    refuses(e, intent, /token other than the one being swapped/);
  });

  it("refuses a swap sent to an unknown contract, a token, RAVN's wallet or Permit2", () => {
    for (const to of [ATTACKER, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", FEE_WALLET, "0x000000000022D473030F116dDEE9F6B43aC78BA3"]) {
      const { execution, intent } = swap();
      const e = execution as Tx;
      e.transaction.to = to;
      refuses(e, intent, /contract RAVN doesn't route through/);
    }
  });

  // Relay's routers run anyone's calls: a coin sell calls one, but an allowance to one is anyone's.
  it("takes Relay's routers as a swap's target only, never as the approval's spender (allowContracts included)", () => {
    const coinSell = fixture("8453 native->token relay");
    expect((coinSell.execution as Tx).transaction.to).toBe(RELAY_ROUTER);
    expect(() => checkExecution(coinSell.execution, coinSell.intent)).not.toThrow();
    const { execution, intent } = swap();
    const e = execution as Tx;
    e.approval!.data = e.calls![0].data = approve(RELAY_ROUTER, BigInt(intent.inputAmount));
    e.approval!.spender = e.transaction.to = e.calls![1].to = RELAY_ROUTER;
    refuses(e, intent, /router anyone can call/);
    expect(() => checkExecution(e, intent, { allowContracts: { 8453: [RELAY_ROUTER] } })).toThrow(/router anyone can call/);
  });

  it("refuses the native coin on a token sell, and more than the amount on a coin sell", () => {
    const token = swap();
    (token.execution as Tx).transaction.value = "1";
    refuses(token.execution, token.intent, /sends the native coin too/);
    const coin = fixture("8453 native->token relay");
    (coin.execution as Tx).transaction.value = (BigInt(coin.intent.inputAmount) + 1n).toString();
    refuses(coin.execution, coin.intent, /more of the native coin than the swap's amount/);
  });

  it("refuses a 0x AllowanceHolder call that pulls more than the amount (a standing allowance would cover it)", () => {
    const { execution, intent } = fixture("8453 token->native 0x_swap");
    const e = execution as Tx;
    const data = e.transaction.data!;
    e.transaction.data = data.slice(0, 10 + 128) + word(BigInt(intent.inputAmount) * 10n) + data.slice(10 + 192);
    e.calls![1].data = e.transaction.data;
    refuses(e, intent, /takes more than the swap's amount/);
  });

  it("refuses a call RAVN's execution doesn't describe riding in `calls`", () => {
    const { execution, intent } = swap();
    const e = execution as Tx;
    e.calls!.push({ to: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", data: transfer(ATTACKER, 1n), value: "0", chainId: 8453 });
    refuses(e, intent, /calls aren't the transactions it describes/);
  });

  it("holds the swap's call in `calls` to the swap's gasLimit, and refuses one on any other call", () => {
    const { execution, intent } = swap();
    const e = execution as Tx;
    const swapCall = e.calls!.findIndex((c) => c.data === e.transaction.data);
    e.transaction.gasLimit = "300000";
    e.calls![swapCall].gasLimit = "300000";
    expect(() => checkExecution(e, intent)).not.toThrow();
    e.calls![swapCall].gasLimit = "21000";
    refuses(e, intent, /calls aren't the transactions it describes/);
    e.calls![swapCall].gasLimit = "300000";
    e.calls![0].gasLimit = "21000";
    refuses(e, intent, /calls aren't the transactions it describes/);
  });

  it("refuses a transaction for another chain", () => {
    const { execution, intent } = swap();
    (execution as Tx).transaction.chainId = 1;
    refuses(execution, intent, /not the swap's chain/);
  });

  it("refuses a chain this SDK doesn't know", () => {
    const { execution, intent } = swap();
    refuses(execution, { ...intent, inputChainId: 7777 }, /doesn't know chain 7777/);
  });

  // Each with code on Elysium (2026-11-09): 0x's own Elysium config names its AllowanceHolder, KyberSwap's
  // live quote its router, OKX's /swap its pair, Nordstern's /chains its guard, Fly's builds its contract; Relay's match its other chains'. No whole-family entry
  // reaches it by default.
  it("accepts exactly the venue contracts RAVN routes through on Elysium", () => {
    expect([...KNOWN_CONTRACTS[99901]].sort()).toEqual(
      [
        "0x0000000000001fF3684f28c67538d4D072C22734", // 0x AllowanceHolder
        "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", // KyberSwap
        "0x4cd00e387622c35bddb9b4c962c136462338bc31", // Relay depository
        "0xccc88a9d1b4ed6b0eaba998850414b24f1c315be", // Relay approval proxy (v3)
        "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f", // Relay router (v3), a target only
        "0x5567954cd026cebfe486062cb75848e0f1c12e58", // Relay approval proxy (v3.2)
        "0x0729e2a4716d9f7dd17858d5d504426d228697f7", // Relay router (v3.2), a target only
        "0x91Ab9c4B07f479D48b60AEFE8F7E31B3760C88c1", // OKX router
        "0xA32f4EC37de04ACcBB6303bC6f8C7056ed1cfefA", // OKX approvals
        "0x6af335771d1DdF7dD1501eCC89e978455Fe5c6Dd", // Nordstern's guard
        "0x20f6ee51340adeed01a59b0e65cb3703f3dc860c", // Fly Trade
      ].map((a) => a.toLowerCase()).sort()
    );
    expect(separateSpender(99901, "0x91ab9c4b07f479d48b60aefe8f7e31b3760c88c1")).toBe("0xa32f4ec37de04accbb6303bc6f8c7056ed1cfefa");
  });

  it("passes a KyberSwap swap on Elysium and refuses another chain's venue contract there", () => {
    // A real Arc build moved to Elysium: same router, and neither chain treats the token specially here.
    const onElysium = () =>
      JSON.parse(JSON.stringify(fixture("5042 token->token kyberswap")).replaceAll('hainId":5042', 'hainId":99901')) as ReturnType<typeof fixture>;
    const { execution, intent } = onElysium();
    expect(() => checkExecution(execution, intent)).not.toThrow();
    const acrossPeriphery = "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4"; // every other chain's, no code on Elysium
    const moved = onElysium();
    (moved.execution as Tx).transaction.to = acrossPeriphery;
    expect(() => checkExecution(moved.execution, moved.intent)).toThrow(UnsafeExecutionError);
  });

  it("passes an OKX swap on Elysium through its own pair, and refuses Arc's pair there", () => {
    // A real Arc OKX build moved to Elysium, its router and approval contract swapped for Elysium's.
    const onElysium = (router: string, approvals: string) =>
      JSON.parse(
        JSON.stringify(fixture("5042 token->token okx"))
          .replaceAll('hainId":5042', 'hainId":99901')
          .replace(/(0x)?4e3bcce28caf98a143fd8bd9e4875ccab3e7bbe0/gi, (_m, p) => (p ? router : router.slice(2).toLowerCase()))
          .replace(/(0x)?2b9899bc46bf0ee094225995f4bd496d42f261af/gi, (_m, p) => (p ? approvals : approvals.slice(2).toLowerCase()))
      ) as ReturnType<typeof fixture>;
    const ok = onElysium("0x91Ab9c4B07f479D48b60AEFE8F7E31B3760C88c1", "0xA32f4EC37de04ACcBB6303bC6f8C7056ed1cfefA");
    expect(() => checkExecution(ok.execution, ok.intent)).not.toThrow();
    const arcPair = onElysium("0x4E3bcCE28cAf98A143Fd8BD9e4875ccAb3E7bBE0", "0x2B9899bC46Bf0eE094225995f4bD496d42f261Af");
    expect(() => checkExecution(arcPair.execution, arcPair.intent)).toThrow(UnsafeExecutionError);
  });

  it("passes a Nordstern swap on Elysium through its own guard, and refuses HyperEVM's guard there", () => {
    // A real HyperEVM Nordstern build moved to Elysium, its guard swapped for Elysium's.
    const onElysium = (guard: string) =>
      JSON.parse(
        JSON.stringify(fixture("999 token->native nordstern"))
          .replaceAll('hainId":999', 'hainId":99901')
          .replace(/(0x)?2ff506ed9729580ef8bf04429614beb1bae5f76d/gi, (_m, p) => (p ? guard : guard.slice(2).toLowerCase()))
      ) as ReturnType<typeof fixture>;
    const ok = onElysium("0x6af335771d1DdF7dD1501eCC89e978455Fe5c6Dd");
    expect(() => checkExecution(ok.execution, ok.intent)).not.toThrow();
    const hyperEvmGuard = onElysium("0x2fF506ed9729580EF8Bf04429614beB1baE5F76D");
    expect(() => checkExecution(hyperEvmGuard.execution, hyperEvmGuard.intent)).toThrow(UnsafeExecutionError);
  });

  it("passes Fly's swaps on Elysium, a token sell's approval to its contract included", () => {
    // Real Base Fly builds moved to Elysium: Fly's contract is the same address, with the same code, there.
    for (const name of ["8453 token->native flytrade", "8453 native->token flytrade"]) {
      const { execution, intent } = JSON.parse(JSON.stringify(fixture(name)).replaceAll('hainId":8453', 'hainId":99901')) as ReturnType<typeof fixture>;
      expect(() => checkExecution(execution, intent)).not.toThrow();
    }
  });

  it("accepts RAVN's coin fee on Elysium only as WHYPE minted to its wallet", () => {
    // A real coin sell with its WETH-minted fee (Arbitrum), moved to Elysium: KyberSwap's router, WHYPE.
    const onElysium = (minter: string) =>
      JSON.parse(
        JSON.stringify(fixture("42161 native->token flytrade (fly weth fee)"))
          .replaceAll('hainId":42161', 'hainId":99901')
          .replace(/0x20f6ee51340adeed01a59b0e65cb3703f3dc860c/gi, "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5")
          .replace(/0x82aF49447D8a07e3bd95BD0d56f35241523fBab1/gi, minter)
      ) as ReturnType<typeof fixture>;
    const ok = onElysium("0xbA876237B0F021A6c6D852d6c26E107997cC5E81");
    expect(() => checkExecution(ok.execution, ok.intent)).not.toThrow();
    // Arbitrum's WETH has no code on Elysium: a mint there is no payment to RAVN.
    const elsewhere = onElysium("0x82aF49447D8a07e3bd95BD0d56f35241523fBab1");
    refuses(elsewhere.execution, elsewhere.intent, /isn't a payment to RAVN's fee wallet/);
  });

  // Each with code on Ink (2026-11-19): see guard-contracts' INK. No whole-family entry reaches it by default.
  it("accepts exactly the venue contracts RAVN routes through on Ink", () => {
    expect([...KNOWN_CONTRACTS[57073]].sort()).toEqual(
      [
        "0x0000000000001fF3684f28c67538d4D072C22734", // 0x AllowanceHolder
        "0x4cd00e387622c35bddb9b4c962c136462338bc31", // Relay depository
        "0xccc88a9d1b4ed6b0eaba998850414b24f1c315be", // Relay approval proxy (v3)
        "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f", // Relay router (v3), a target only
        "0x5567954cd026cebfe486062cb75848e0f1c12e58", // Relay approval proxy (v3.2)
        "0x0729e2a4716d9f7dd17858d5d504426d228697f7", // Relay router (v3.2), a target only
        "0xeF684C38F94F48775959ECf2012D7E864ffb9dd4", // Across SpokePool
        "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4", // Across periphery
        "0xe226e4825cb215abafad98fdd400583eab6a594f", // Layerswap depository
        "0xC87De04e2EC1F4282dFF2933A2D58199f688fC3d", // Nordstern's guard
        "0x8f98a825ac89501afe33299ddb561829a24c0cc4", // OKX router
        "0xd72f9Af181A0eB1B8550a00124ECdb71Bb758C89", // OKX approvals
        "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d", // Circle CCTP TokenMessengerV2 (fast burns, 0.4.37)
      ].map((a) => a.toLowerCase()).sort()
    );
    expect(separateSpender(57073, "0x8f98a825ac89501afe33299ddb561829a24c0cc4")).toBe("0xd72f9af181a0eb1b8550a00124ecdb71bb758c89");
    // Not inherited: KyberSwap and Mayan don't serve Ink.
    expect(KNOWN_CONTRACTS[57073]).not.toContain("0x6131b5fae19ea4f9d964eac0408e4408b66337b5");
    expect(KNOWN_CONTRACTS[57073]).not.toContain("0x337685fdab40d39bd02028545a4ffa7d287cc3e2");
  });

  it("passes Base's 0x, Relay and Nordstern swaps moved to Ink, where the same contracts run", () => {
    for (const name of ["8453 token->native 0x_swap", "8453 native->token relay", "8453 token->native nordstern"]) {
      const { execution, intent } = JSON.parse(JSON.stringify(fixture(name)).replaceAll('hainId":8453', 'hainId":57073')) as ReturnType<typeof fixture>;
      expect(() => checkExecution(execution, intent), name).not.toThrow();
    }
    // KyberSwap's router has no place on Ink.
    const kyber = JSON.parse(JSON.stringify(fixture("8453 native->token kyberswap")).replaceAll('hainId":8453', 'hainId":57073')) as ReturnType<typeof fixture>;
    expect(() => checkExecution(kyber.execution, kyber.intent)).toThrow(UnsafeExecutionError);
  });

  it("passes an OKX swap on Ink through its own pair, and refuses Arc's pair there", () => {
    const onInk = (router: string, approvals: string) =>
      JSON.parse(
        JSON.stringify(fixture("5042 token->token okx"))
          .replaceAll('hainId":5042', 'hainId":57073')
          .replace(/(0x)?4e3bcce28caf98a143fd8bd9e4875ccab3e7bbe0/gi, (_m, p) => (p ? router : router.slice(2).toLowerCase()))
          .replace(/(0x)?2b9899bc46bf0ee094225995f4bd496d42f261af/gi, (_m, p) => (p ? approvals : approvals.slice(2).toLowerCase()))
      ) as ReturnType<typeof fixture>;
    const ok = onInk("0x8f98a825ac89501afe33299ddb561829a24c0cc4", "0xd72f9Af181A0eB1B8550a00124ECdb71Bb758C89");
    expect(() => checkExecution(ok.execution, ok.intent)).not.toThrow();
    const arcPair = onInk("0x4E3bcCE28cAf98A143Fd8BD9e4875ccAb3E7bBE0", "0x2B9899bC46Bf0eE094225995f4bD496d42f261Af");
    expect(() => checkExecution(arcPair.execution, arcPair.intent)).toThrow(UnsafeExecutionError);
  });

  // Every address the check accepts on Arc, each with code there and named by the venue's own API or a
  // real Arc build (2026-10-21). A new chain inherits whole-family entries, so this pins Arc's exactly.
  it("accepts exactly Arc's verified venue contracts there", () => {
    expect([...KNOWN_CONTRACTS[5042]].sort()).toEqual(
      [
        "0x0000000000001fF3684f28c67538d4D072C22734", // 0x AllowanceHolder
        "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", // KyberSwap
        "0x4cd00e387622c35bddb9b4c962c136462338bc31", // Relay depository
        "0xccc88a9d1b4ed6b0eaba998850414b24f1c315be", // Relay approval proxy
        "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f", // Relay router
        "0x5567954cd026cebfe486062cb75848e0f1c12e58", // Relay v3.2 approval proxy
        "0x0729e2a4716d9f7dd17858d5d504426d228697f7", // Relay v3.2 router
        "0xE791A2669bef779Ff7A4A9CF789F8Ee2CA20a32c", // Across periphery (Arc)
        "0x9b4A302A548c7e313c2b74C461db7b84d3074A84", // Across SpokePool
        "0xEC000769a73b70e16f361a442292500b3BCf4A85", // Eco portal
        "0xe226e4825cb215abafad98fdd400583eab6a594f", // Layerswap depository
        "0x20f6ee51340adeed01a59b0e65cb3703f3dc860c", // Fly Trade
        "0x4E3bcCE28cAf98A143Fd8BD9e4875ccAb3E7bBE0", // OKX router
        "0x2B9899bC46Bf0eE094225995f4bD496d42f261Af", // OKX approvals
        "0x5fA58e4E89c85B8d678Ade970bD6afD4311aF17E", // Garden USDC
        "0x89b6612A2121BFBd1c2Dc593504AbE4e5d5E9296", // Garden cirBTC
        "0x52A1BC20F2B78461D7a03c32f6c7388D4587980f", // Fynd router
      ].map((a) => a.toLowerCase()).sort()
    );
  });

  it("knows Arc's own Across periphery there, not the one other chains use (no code at it on Arc)", () => {
    const { execution, intent } = fixture("5042->8453 swap+bridge across");
    expect(() => checkExecution(execution, intent)).not.toThrow();
    const e = execution as Tx;
    e.transaction.to = "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4";
    e.calls![e.calls!.length - 1].to = e.transaction.to;
    refuses(e, intent, /contract RAVN doesn't route through/);
  });

  // Relay builds token sells through its v3.2 proxy and coin sells through its v3.2 router since
  // 2026-10-25/26; 0.3.0–0.4.8 refused them (the "relay v3.2" fixtures are its builds). Linea has its own pair.
  it("knows Relay's v3.2 proxy and router on every chain, and Linea's own pair on Linea only", () => {
    const v32 = [
      "0x5567954cd026cebfe486062cb75848e0f1c12e58", // proxy
      "0x0729e2a4716d9f7dd17858d5d504426d228697f7", // router
      "0xe4dfbd5e6784db1058124e2c87554c0591f0fb7b", // Linea's proxy
      "0x6328ea02d28131e58b28e55c6258258a30d90e05", // Linea's router
    ];
    for (const [chain, list] of Object.entries(KNOWN_CONTRACTS)) {
      expect(v32.map((a) => list.includes(a)), chain).toEqual(chain === "59144" ? [false, false, true, true] : [true, true, false, false]);
    }
  });

  it("accepts Route's RouteEntry on Robinhood Chain only", () => {
    const entry = "0x15dbb64b42eabe52a6ddc377e966f408756815be";
    expect(Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(entry))).toEqual(["4663"]);
  });

  it("holds a Route swap to the token and amount being swapped (a standing allowance to RouteEntry would cover more)", () => {
    // The order's words: 0 tokenIn, 2 amountIn. An ETH sell names the coin as the zero address.
    const usdg = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
    for (const [name, i, value, message] of [
      ["4663 usdg->uhi routefun (route token fee)", 2, word(10_000_001n), /takes more than the swap's amount/],
      ["4663 usdg->uhi routefun (route token fee)", 0, word(ATTACKER), /token other than the one being swapped/],
      ["4663 eth->usdg routefun (route weth fee)", 0, word(usdg), /token other than the one being swapped/],
    ] as const) {
      const { execution, intent } = fixture(name);
      const e = execution as Tx;
      const data = e.transaction.data!;
      e.transaction.data = data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
      e.calls!.find((c) => c.to === e.transaction.to)!.data = e.transaction.data;
      refuses(e, intent, message);
    }
    // RouteEntry's other functions, 0x's exec included, are refused.
    for (const sel of ["0xdeadbeef", "0x2213bc0b"]) {
      const { execution, intent } = fixture("4663 usdg->uhi routefun (route token fee)");
      const e = execution as Tx;
      e.transaction.data = sel + e.transaction.data!.slice(10);
      e.calls![1].data = e.transaction.data;
      refuses(e, intent, /call to Route isn't a swap/);
    }
  });
});

describe("checkExecution: Metric's router", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const ROUTER = "0x02201e6f13c41506c7bb635d7543f98826229ab7";
  const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
  // exactInput's words after the selector: 0 the tuple's offset (one word), so the tuple starts at
  // word 1; its word 0 the tokens array's offset from there, word 4 amountIn.
  const setWord = (data: string, i: number, value: string) => data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
  const tokensAt = (data: string) => 1 + Number(BigInt(`0x${data.slice(10 + 64, 10 + 128)}`) / 32n);
  const swapCall = (e: Tx) => e.calls!.find((c) => c.to.toLowerCase() === ROUTER)!;
  const tampered = (name: string, edit: (data: string) => string, value?: string) => {
    const { execution, intent } = fixture(name);
    const e = execution as Tx;
    e.transaction.data = edit(e.transaction.data!);
    swapCall(e).data = e.transaction.data;
    if (value !== undefined) e.transaction.value = swapCall(e).value = value;
    return { e, intent };
  };

  it("accepts Metric's router on Robinhood Chain only", () => {
    expect(Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(ROUTER))).toEqual(["4663"]);
  });

  it("holds a Metric swap to the token and amount being swapped (a standing allowance to the router would cover more)", () => {
    const token = "4663 usdg->nvda metric (metric token fee)";
    let t = tampered(token, (d) => setWord(d, 5, word(10_000_001n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered(token, (d) => setWord(d, tokensAt(d) + 1, word(ATTACKER)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
    // An ETH sell names Robinhood's WETH, never another token, and pays it with the coin it sends.
    const coin = "4663 eth->usdg metric (metric weth fee)";
    t = tampered(coin, (d) => setWord(d, tokensAt(d) + 1, word(USDG)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
    t = tampered(coin, (d) => d, "1");
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
    t = tampered(coin, (d) => setWord(d, 5, word(1n)));
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
  });

  it("reads the swap inside an ETH payout's multicall, and refuses anything else to the router", () => {
    const unwrap = "4663 usdg->eth metric (metric unwrap, token fee)";
    const { execution } = fixture(unwrap);
    const data = (execution as Tx).transaction.data!;
    // multicall(bytes[]): the array at word 1, its length, two offsets, then each call's length and bytes.
    const inner = (k: number) => {
      const item = 2 + Number(BigInt(`0x${data.slice(10 + 64 * (2 + k), 10 + 64 * (3 + k))}`) / 32n);
      const length = Number(BigInt(`0x${data.slice(10 + 64 * item, 10 + 64 * (item + 1))}`));
      return { start: 10 + 64 * (item + 1), length };
    };
    const swap = inner(0);
    const exact = data.slice(swap.start, swap.start + 2 * swap.length);
    // The inner exactInput's amountIn raised: refused as from a lone exactInput.
    const raised = "0x" + exact.slice(0, 8 + 64 * 5) + word(10_000_001n) + exact.slice(8 + 64 * 6);
    let t = tampered(unwrap, (d) => d.slice(0, swap.start) + raised.slice(2) + d.slice(swap.start + 2 * swap.length));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    // The unwrap swapped for a second exactInput: two pulls, refused.
    const second = inner(1);
    const twice = exact.slice(0, 2 * second.length).padEnd(2 * second.length, "0");
    t = tampered(unwrap, (d) => d.slice(0, second.start) + twice + d.slice(second.start + 2 * second.length));
    refuses(t.e, t.intent, /call to Metric isn't a swap/);
    // Other router functions (sweepToken, refundETH, selfPermit, externalSwap) are refused.
    for (const sel of ["0xdf2ab5bb", "0x12210e8a", "0xf3995c67", "0xdeadbeef"]) {
      t = tampered(unwrap, (d) => sel + d.slice(10));
      refuses(t.e, t.intent, /call to Metric isn't a swap/);
    }
  });
});

describe("checkExecution: Fynd's router", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const BASE_ROUTER = "0xd374c00614f95492d816b5957e3797ce3f0c445c";
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const setWord = (data: string, i: number, value: string) => data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
  const tampered = (name: string, edit: (data: string) => string, value?: string) => {
    const { execution, intent } = fixture(name);
    const e = execution as Tx;
    e.transaction.data = edit(e.transaction.data!);
    const call = e.calls!.find((c) => c.to.toLowerCase() === BASE_ROUTER)!;
    call.data = e.transaction.data;
    if (value !== undefined) e.transaction.value = call.value = value;
    return { e, intent };
  };
  const TOKEN = "8453 usdc->weth fynd (client fee in the output)";
  const COIN = "8453 eth->usdc fynd (coin sell)";

  it("knows one router per chain, on Fynd's eight chains only", () => {
    const routers: Record<number, string> = {
      1: "0xe41c726421007e133a59365432fe886a73b45126",
      8453: BASE_ROUTER,
      42161: "0x1b82e8c16ce8e17535c9b6b8ad107f61b0b192b5",
      56: "0xee7ece626064bda1c6afdb8a281afe44eabd3242",
      137: "0x4db0b661dc706f7e09e54273028b22f61f8f94c2",
      130: "0x556dff14e4a42259ebce4fa087323c1047e9a55a",
      4663: "0x6f460540b03651d2ad0ec28f777e4a0480a756a5",
      5042: "0x52a1bc20f2b78461d7a03c32f6c7388d4587980f",
    };
    for (const [chain, router] of Object.entries(routers)) {
      expect(Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(router)), chain).toEqual([chain]);
    }
  });

  it("refuses the routers Fynd replaced on 16 Nov", () => {
    const { execution, intent } = fixture(TOKEN);
    const e = execution as Tx;
    const old = "0xaba5b53b03eafad1c5fc8bd5fc765fc85bb3de67";
    e.transaction.to = old;
    for (const c of e.calls!) if (c.to.toLowerCase() === BASE_ROUTER) c.to = old;
    refuses(e, intent, /goes to a contract RAVN doesn.t route through/);
    for (const replaced of [
      "0x1644d2477f809cc2c71bccfd6dc9497e3f83210d", "0x924f147c50ea59f5180a26031a8b65b2aa1e81cd", "0x7f3d12bbafb8955e51b3ab9588b34c8ad95bda4e",
      "0xbd4e6011f03355c2a377fd9af939322a7d0a1bc1", "0xcba5574597ad00ea250fd106dab4fc7461949635", "0x09215a470bd585e59eb3f4b612fbd2678131ff9e",
      "0x72c452506a551c7fe069f1f66beb671ac58909e9", old,
    ]) {
      expect(Object.values(KNOWN_CONTRACTS).some((list) => list.includes(replaced)), replaced).toBe(false);
    }
  });

  it("holds a Fynd swap to the token and amount being swapped (a standing allowance to the router would cover more)", () => {
    let t = tampered(TOKEN, (d) => setWord(d, 0, word(500_000_001n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered(TOKEN, (d) => setWord(d, 1, word(ATTACKER)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
  });

  it("an ETH sell names the coin and its amount is exactly the coin sent", () => {
    let t = tampered(COIN, (d) => setWord(d, 1, word(USDC)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
    t = tampered(COIN, (d) => d, "1");
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
    t = tampered(COIN, (d) => setWord(d, 0, word(1n)));
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
  });

  it("refuses anything else to the router: the vault entrypoints, Permit2's, a withdrawal", () => {
    // splitSwapUsingVault, sequentialSwapUsingVault, splitSwapPermit2, withdraw(address,uint256)
    for (const sel of ["0xdeadbeef", "0xf3fef3a3", "0x00000000"]) {
      const t = tampered(TOKEN, (d) => sel + d.slice(10));
      refuses(t.e, t.intent, /call to Fynd isn't a swap/);
    }
  });
});

describe("checkExecution: FlowRouter's router", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const ROUTER = "0x8ad60fae44dd6aafd8a98b7f25ead026013efdf2";
  const setWord = (data: string, i: number, value: string) => data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
  const tampered = (name: string, edit: (data: string) => string, value?: string) => {
    const { execution, intent } = fixture(name);
    const e = execution as Tx;
    e.transaction.data = edit(e.transaction.data!);
    const call = e.calls!.find((c) => c.to.toLowerCase() === ROUTER)!;
    call.data = e.transaction.data;
    if (value !== undefined) e.transaction.value = call.value = value;
    return { e, intent };
  };
  const TOKEN = "4663 usdg->nvda flowrouter (fee in the token)";
  const COIN = "4663 eth->usdg flowrouter (coin sell, WETH fee)";

  it("knows the router on Robinhood Chain only", () => {
    expect(Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(ROUTER))).toEqual(["4663"]);
  });

  it("holds a FlowRouter swap to the token and amount being swapped (a standing allowance to the router would cover more)", () => {
    let t = tampered(TOKEN, (d) => setWord(d, 1, word(100_000_001n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered(TOKEN, (d) => setWord(d, 0, word(ATTACKER)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
  });

  it("refuses an amount of 0, which the router reads as the sender's whole balance", () => {
    const t = tampered(TOKEN, (d) => setWord(d, 1, word(0n)));
    refuses(t.e, t.intent, /take the whole balance/);
  });

  it("an ETH sell names the coin as the zero address and its amount is exactly the coin sent", () => {
    let t = tampered(COIN, (d) => setWord(d, 0, word("0x5fc5360d0400a0fd4f2af552add042d716f1d168")));
    refuses(t.e, t.intent, /token other than the one being swapped/);
    t = tampered(COIN, (d) => d, "1");
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
    t = tampered(COIN, (d) => setWord(d, 1, word(1n)));
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
  });

  it("refuses anything else to the router: its Permit2 swap, a withdrawal", () => {
    // swapPermit2(...), transferRouterFunds(address[],uint256[],address)
    for (const sel of ["0x56fda29b", "0x174da621", "0xdeadbeef", "0x00000000"]) {
      const t = tampered(TOKEN, (d) => sel + d.slice(10));
      refuses(t.e, t.intent, /call to FlowRouter isn't a swap/);
    }
  });
});

describe("checkExecution: Mancer's router and allowance target", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const ROUTER = "0xa62858659c83095eb5e702f0af6a7bb7f370b3e7";
  const ALLOWANCE = "0x4c16269006db0dd87e6ae3c8a014b2807aa2e388";
  const FLOWROUTER = "0x8ad60fae44dd6aafd8a98b7f25ead026013efdf2";
  // execute(Plan): word 0 is the plan's offset (0x20), so its tokenIn is word 1 and its amountIn word 3.
  const TOKEN_IN = 1;
  const AMOUNT_IN = 3;
  const setWord = (data: string, i: number, value: string) => data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
  const tampered = (name: string, edit: (data: string) => string, value?: string) => {
    const { execution, intent } = fixture(name);
    const e = execution as Tx;
    e.transaction.data = edit(e.transaction.data!);
    const call = e.calls!.find((c) => c.to.toLowerCase() === ROUTER)!;
    call.data = e.transaction.data;
    if (value !== undefined) e.transaction.value = call.value = value;
    return { e, intent };
  };
  // Points the swap (and its entry in calls) at another contract, keeping its calldata.
  const retargeted = (name: string, to: string) => {
    const { execution, intent } = fixture(name);
    const e = execution as Tx;
    e.calls!.find((c) => c.to.toLowerCase() === ROUTER)!.to = to;
    e.transaction.to = to;
    return { e, intent };
  };
  const TOKEN = "4663 usdg->tsla mancer (fee in the token)";
  const COIN = "4663 eth->usdg mancer (coin sell, WETH fee)";

  it("knows the router on Robinhood Chain only, as a target, with its allowance target as its spender", () => {
    expect(Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(ROUTER))).toEqual(["4663"]);
    expect(Object.values(KNOWN_CONTRACTS).some((list) => list.includes(ALLOWANCE))).toBe(false);
    expect(separateSpender(4663, ROUTER)).toBe(ALLOWANCE);
    expect(separateSpender(8453, ROUTER)).toBeUndefined();
  });

  it("holds a Mancer swap to the token and amount being swapped (a standing allowance to its allowance target would cover more)", () => {
    let t = tampered(TOKEN, (d) => setWord(d, AMOUNT_IN, word(100_000_001n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered(TOKEN, (d) => setWord(d, TOKEN_IN, word(ATTACKER)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
    t = tampered(TOKEN, (d) => setWord(d, AMOUNT_IN, word(0n)));
    refuses(t.e, t.intent, /takes no amount/);
  });

  it("an ETH sell names the coin as the zero address and its amount is exactly the coin sent", () => {
    let t = tampered(COIN, (d) => setWord(d, TOKEN_IN, word("0x0bd7d308f8e1639fab988df18a8011f41eacad73")));
    refuses(t.e, t.intent, /token other than the one being swapped/);
    t = tampered(COIN, (d) => d, "1");
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
    t = tampered(COIN, (d) => setWord(d, AMOUNT_IN, word(1n)));
    refuses(t.e, t.intent, /amount isn't the coin it sends/);
  });

  it("refuses anything else to the router: the SDK's swap and swapVia, its owner's rescue and pause", () => {
    // swap(Swap) 0xd2d97328 and swapVia(SwapVia) 0x413a816b (@blockhash/mancer-sdk 0.2.4's router ABI);
    // rescue(address,address) 0x4fdf5d1d and setPaused(bool) 0x16c38b3c (MancerRouter.sol on Sourcify).
    for (const sel of ["0xd2d97328", "0x413a816b", "0x4fdf5d1d", "0x16c38b3c", "0xdeadbeef"]) {
      const t = tampered(TOKEN, (d) => sel + d.slice(10));
      refuses(t.e, t.intent, /call to Mancer isn't an execute/);
    }
  });

  it("refuses a swap sent to the allowance target, and an approval to it beside another venue's swap", () => {
    let t = retargeted(COIN, ALLOWANCE);
    refuses(t.e, t.intent, /goes to a contract RAVN doesn't route through/);
    // A real FlowRouter swap whose approval names Mancer's allowance target instead of FlowRouter's router.
    const { execution, intent } = fixture("4663 usdg->nvda flowrouter (fee in the token)");
    const e = execution as Tx;
    e.approval!.data = approve(ALLOWANCE, BigInt(e.approval!.amount));
    e.approval!.spender = ALLOWANCE;
    e.calls![0] = { ...e.calls![0], data: e.approval!.data };
    expect(e.transaction.to?.toLowerCase()).toBe(FLOWROUTER);
    refuses(e, intent, /approval is for a contract the swap doesn't call/);
  });

  it("refuses an approval to the router itself, which runs venue calldata as itself", () => {
    const { execution, intent } = fixture(TOKEN);
    const e = execution as Tx;
    e.approval!.data = approve(ROUTER, 99_750_000n);
    e.approval!.spender = ROUTER;
    e.calls![0] = { ...e.calls![0], data: e.approval!.data };
    refuses(e, intent, /router anyone can call/);
  });

  it("refuses the allowance target as a spender off Robinhood Chain", () => {
    const { execution, intent } = fixture(TOKEN);
    const e = execution as Tx;
    for (const x of [e.approval!, e.transaction, e.fee!.transaction!, ...e.calls!]) x.chainId = 8453;
    refuses(e, { ...intent, inputChainId: 8453 }, /spender RAVN doesn't route through|contract RAVN doesn't route through/);
  });

  it("refuses the allowance target in a signature-only execution, where no call to the router uses it", () => {
    // Relay's EIP-3009 signature moved to Robinhood Chain, with an approval to the allowance target beside it.
    const { execution, intent } = fixture("8453 xchain token relay");
    const e = execution as Extract<ExecutionDTO, { executionType: "SIGNATURE" }>;
    const typed = e.typedData as { domain: { chainId: number } };
    typed.domain.chainId = 4663;
    const signed = { ...intent, inputChainId: 4663 };
    expect(() => checkExecution(e, signed)).not.toThrow();
    e.approval = { to: intent.inputToken, data: approve(ALLOWANCE, 100_000_000n), value: "0", chainId: 4663, spender: ALLOWANCE, amount: "100000000" };
    refuses(e, signed, /Mancer's allowance target with no call to Mancer's router/);
  });
});

describe("checkExecution: Velora's Augustus v6.2", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const AUGUSTUS = "0x6a000f20005980200259b80c5102003040001068";
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const WETH = "0x4200000000000000000000000000000000000006";
  const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  const USER = "0x03508bb71268bba25ecacc8f620e01866650532c";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const SWAP = "(address srcToken, address destToken, uint256 fromAmount, uint256 toAmount, uint256 quotedAmount, bytes32 metadata, address beneficiary";
  const ABI = parseAbi([
    `function swapExactAmountIn(address executor, ${SWAP}) swapData, uint256 partnerAndFee, bytes permit, bytes executorData) payable`,
    `function swapExactAmountInOnUniswapV2(${SWAP}, bytes pools) uniData, uint256 partnerAndFee, bytes permit) payable`,
    `function swapExactAmountInOnUniswapV3(${SWAP}, bytes pools) uniData, uint256 partnerAndFee, bytes permit) payable`,
    "function swapExactAmountInOnCurveV1((uint256 curveData, uint256 curveAssets, address srcToken, address destToken, uint256 fromAmount, uint256 toAmount, uint256 quotedAmount, bytes32 metadata, address beneficiary) curveV1Data, uint256 partnerAndFee, bytes permit) payable",
    "function swapExactAmountInOnCurveV2((uint256 curveData, uint256 i, uint256 j, address poolAddress, address srcToken, address destToken, uint256 fromAmount, uint256 toAmount, uint256 quotedAmount, bytes32 metadata, address beneficiary) curveV2Data, uint256 partnerAndFee, bytes permit) payable",
    "function swapExactAmountOut(address executor, (address srcToken, address destToken, uint256 fromAmount, uint256 toAmount, uint256 quotedAmount, bytes32 metadata, address beneficiary) swapData, uint256 partnerAndFee, bytes permit, bytes executorData) payable",
  ]);
  // Base's USDC/WETH 0.01% pool as Augustus encodes it: direction bit and token0 (WETH), token1 (USDC), fee. Direction 0
  // sells token1, the USDC (the canary's own pool, 2026-11-28).
  const pool = (direction: 0 | 1, token0 = WETH, token1 = USDC) =>
    `0x${(BigInt(direction) << 255n | BigInt(token0)).toString(16).padStart(64, "0")}${word(token1)}${word(100n)}` as `0x${string}`;
  type Terms = { src?: string; amount?: bigint; beneficiary?: string; fee?: bigint; permit?: `0x${string}`; pools?: `0x${string}` };
  const swapData = (t: Terms) => ({
    srcToken: (t.src ?? USDC) as `0x${string}`,
    destToken: WETH as `0x${string}`,
    fromAmount: t.amount ?? 5_000_000n,
    toAmount: 1n,
    quotedAmount: 1n,
    metadata: `0x${"00".repeat(32)}` as `0x${string}`,
    beneficiary: (t.beneficiary ?? ZERO) as `0x${string}`,
  });
  const calldata = (method: string, t: Terms = {}): string => {
    const fee = t.fee ?? 0n;
    const permit = t.permit ?? "0x";
    const s = swapData(t);
    if (method === "swapExactAmountIn" || method === "swapExactAmountOut") {
      return encodeFunctionData({ abi: ABI, functionName: method, args: [ATTACKER, s, fee, permit, "0x"] });
    }
    if (method === "swapExactAmountInOnUniswapV2" || method === "swapExactAmountInOnUniswapV3") {
      return encodeFunctionData({ abi: ABI, functionName: method, args: [{ ...s, pools: t.pools ?? pool(0) }, fee, permit] });
    }
    if (method === "swapExactAmountInOnCurveV1") {
      return encodeFunctionData({ abi: ABI, functionName: method, args: [{ curveData: 0n, curveAssets: 0n, ...s }, fee, permit] });
    }
    return encodeFunctionData({ abi: ABI, functionName: "swapExactAmountInOnCurveV2", args: [{ curveData: 0n, i: 0n, j: 1n, poolAddress: ATTACKER, ...s }, fee, permit] });
  };
  const intent: SwapIntent = { inputChainId: 8453, inputToken: USDC, inputAmount: "5000000", userAddress: USER };
  const coin: SwapIntent = { ...intent, inputToken: NATIVE, inputAmount: "2000000000000000" };
  const sell = (data: string, value = "0", chainId = 8453): Tx => ({
    executionType: "TRANSACTION",
    quoteToken: "qt",
    ...(value === "0" ? { approval: { to: USDC, data: approve(AUGUSTUS, 5_000_000n), value: "0", chainId, spender: AUGUSTUS, amount: "5000000" } } : {}),
    transaction: { to: AUGUSTUS, data, value, chainId },
  }) as Tx;
  const METHODS = ["swapExactAmountIn", "swapExactAmountInOnUniswapV2", "swapExactAmountInOnUniswapV3", "swapExactAmountInOnCurveV1", "swapExactAmountInOnCurveV2"];
  const feeTerms = (partner: string, flags: bigint, bps: bigint) => (BigInt(partner) << 96n) | flags | bps;

  it("knows Augustus on Velora's nine chains, as a target and a spender, and its five sells by their selectors", () => {
    expect(Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(AUGUSTUS)).sort()).toEqual(["1", "10", "130", "137", "42161", "43114", "4663", "56", "8453"]);
    expect(METHODS.map((m) => calldata(m).slice(0, 10))).toEqual(["0xe3ead59e", "0xe8bb3b6c", "0x876a02f6", "0x1a01c532", "0xe37ed256"]);
  });

  it.each(METHODS)("accepts a %s sell of the token, for the amount, to the user, with RAVN's fee", (method) => {
    expect(() => checkExecution(sell(calldata(method, { fee: feeTerms(FEE_WALLET, 1n << 91n, 25n) })), intent)).not.toThrow();
    expect(() => checkExecution(sell(calldata(method, { beneficiary: USER })), intent)).not.toThrow();
  });

  it.each(METHODS)("holds a %s sell to the token and amount being swapped (a standing allowance to Augustus would cover more)", (method) => {
    refuses(sell(calldata(method, { amount: 5_000_001n })), intent, /takes more than the swap's amount/);
    refuses(sell(calldata(method, { src: ATTACKER })), intent, /token other than the one being swapped/);
    refuses(sell(calldata(method, { amount: 0n })), intent, /takes no amount/);
  });

  it.each(METHODS)("refuses a %s sell with a permit, to someone else, or with a fee or surplus not RAVN's", (method) => {
    refuses(sell(calldata(method, { permit: `0x${"11".repeat(224)}` })), intent, /carries a permit/);
    refuses(sell(calldata(method, { beneficiary: ATTACKER })), intent, /pays an address other than the user/);
    refuses(sell(calldata(method, { fee: feeTerms(ATTACKER, 0n, 25n) })), intent, /partner fee doesn't go to RAVN's fee wallet/);
    refuses(sell(calldata(method, { fee: feeTerms(FEE_WALLET, 0n, 101n) })), intent, /partner fee is more than RAVN's fee may be/);
    for (const bit of [90n, 94n, 95n]) refuses(sell(calldata(method, { fee: feeTerms(ATTACKER, 1n << bit, 0n) })), intent, /hands its surplus to someone/);
  });

  it("holds a UniswapV3 sell's first pool to the token being swapped: its callback pulls that pool's input", () => {
    // Direction 1 sells token0 (WETH here), whatever srcToken says.
    refuses(sell(calldata("swapExactAmountInOnUniswapV3", { pools: pool(1) })), intent, /first pool takes a token other than the one being swapped/);
    refuses(sell(calldata("swapExactAmountInOnUniswapV3", { pools: pool(0, WETH, ATTACKER) })), intent, /first pool takes a token other than the one being swapped/);
    expect(() => checkExecution(sell(calldata("swapExactAmountInOnUniswapV3", { pools: pool(1, USDC, WETH) })), intent)).not.toThrow();
    refuses(sell(calldata("swapExactAmountInOnUniswapV3", { pools: "0x" })), intent, /names no pool/);
  });

  it("a coin sell names 0xEeee… and sends exactly its amount (a real one, and hand-built ones)", () => {
    const { execution, intent: real } = fixture("8453 eth->usdc velora (coin sell)");
    const e = execution as Tx;
    e.transaction.value = "1999999999999999";
    refuses(e, real, /amount isn't the coin it sends/);
    for (const method of METHODS) {
      expect(() => checkExecution(sell(calldata(method, { src: NATIVE, amount: 2_000_000_000_000_000n }), "2000000000000000"), coin)).not.toThrow();
      refuses(sell(calldata(method, { src: WETH, amount: 2_000_000_000_000_000n }), "2000000000000000"), coin, /token other than the one being swapped/);
    }
  });

  it("refuses Augustus's other functions, a buy included", () => {
    refuses(sell(calldata("swapExactAmountOut")), intent, /call to Velora isn't a swap RAVN builds/);
    refuses(sell(`0xdeadbeef${calldata("swapExactAmountIn").slice(10)}`), intent, /call to Velora isn't a swap RAVN builds/);
  });

  it("refuses Augustus on a chain Velora doesn't run on", () => {
    refuses(sell(calldata("swapExactAmountIn"), "0", 59144), { ...intent, inputChainId: 59144 }, /spender RAVN doesn't route through|contract RAVN doesn't route through/);
  });
});

describe("checkExecution: Velora Delta orders", () => {
  type Sig = Extract<ExecutionDTO, { executionType: "SIGNATURE" }>;
  type Order = Record<string, unknown> & { bridge: Record<string, unknown> };
  const DELTA = "0x0000000000bbf5c5fd284e657f01bd000933c96d";
  const SAME = "8453 usdc->weth velora_delta";
  const ACROSS = "42161->8453 usdc velora_delta (Across)";
  const CCTP = "42161->8453 usdc velora_delta (CCTP standard)";
  const FAST = "42161->8453 usdc velora_delta (CCTP fast)";
  const order = (name: string, edit: (o: Order, e: Sig) => void = () => {}) => {
    const { execution, intent } = fixture(name);
    const e = execution as Sig;
    edit((e.typedData as { message: Order }).message, e);
    return { e, intent };
  };
  const data = (...words: (string | bigint)[]) => `0x${words.map(word).join("")}`;

  it("knows the Delta contract on no chain as a transaction target", () => {
    expect(Object.values(KNOWN_CONTRACTS).some((list) => list.includes(DELTA))).toBe(false);
  });

  it("holds an order to the user's own sell of the token and amount", () => {
    let t = order(SAME, (o) => (o.owner = ATTACKER));
    refuses(t.e, t.intent, /order is for another wallet/);
    t = order(SAME, (o) => (o.srcToken = ATTACKER));
    refuses(t.e, t.intent, /sells a token other than the one being swapped/);
    t = order(SAME, (o) => (o.srcAmount = "5000001"));
    refuses(t.e, t.intent, /sells more than the swap's amount/);
    t = order(SAME, (o) => (o.srcAmount = "0"));
    refuses(t.e, t.intent, /sells more than the swap's amount/);
    t = order(SAME, (o) => (o.kind = 1));
    refuses(t.e, t.intent, /isn't a sell/);
    t = order(SAME, (o) => (o.permit = "0x1234"));
    refuses(t.e, t.intent, /carries a permit/);
  });

  it("refuses an order that pays someone else, or a fee or surplus not RAVN's", () => {
    let t = order(SAME, (o) => (o.beneficiary = ATTACKER));
    refuses(t.e, t.intent, /pays someone other than the user/);
    t = order(SAME, (o) => (o.partnerAndFee = ((BigInt(ATTACKER) << 96n) | 25n).toString()));
    refuses(t.e, t.intent, /partner fee doesn't go to RAVN's fee wallet/);
    t = order(SAME, (o) => (o.partnerAndFee = ((BigInt(FEE_WALLET) << 96n) | 101n).toString()));
    refuses(t.e, t.intent, /partner fee is more than RAVN's fee may be/);
    t = order(SAME, (o) => (o.partnerAndFee = ((BigInt(ATTACKER) << 96n) | 256n).toString()));
    refuses(t.e, t.intent, /hands its surplus to someone/);
    t = order(SAME, (o) => (o.partnerAndFee = ((BigInt(FEE_WALLET) << 96n) | 512n | 25n).toString()));
    expect(() => checkExecution(t.e, t.intent)).not.toThrow();
  });

  it("reads only the fields the Delta contract signs", () => {
    let t = order(SAME, (_, e) => (e.typedData as { types: Record<string, unknown[]> }).types.Order.push({ name: "extra", type: "uint256" }));
    refuses(t.e, t.intent, /signs other fields than its kind's/);
    t = order(SAME, (_, e) => ((e.typedData as { types: Record<string, { name: string; type: string }[]> }).types.Bridge[2].type = "bytes32"));
    refuses(t.e, t.intent, /signs other fields than its kind's/);
  });

  it("names the Delta contract as a spender only beside a Delta order, and one order per swap", () => {
    // Relay's EIP-3009 signature, with an approval to the Delta contract beside it.
    const { execution, intent } = fixture("8453 xchain token relay");
    const relay = execution as Sig;
    expect(() => checkExecution(relay, intent)).not.toThrow();
    relay.approval = { to: intent.inputToken, data: approve(DELTA, 100_000_000n), value: "0", chainId: 8453, spender: DELTA, amount: "100000000" };
    refuses(relay, intent, /Delta contract with no Delta order beside it/);
    // A second order as the approval's signature.
    let t = order(SAME, (_, e) => (e.approvalData = structuredClone(e.typedData)));
    refuses(t.e, t.intent, /Delta order came back as the approval's signature/);
    // A transaction may not use it either: it's no contract RAVN calls.
    const swap = fixture("8453 usdc->weth velora");
    const tx = swap.execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
    tx.approval = { ...tx.approval!, data: approve(DELTA, 5_000_000n), spender: DELTA };
    refuses(tx, swap.intent, /approval is for a contract the swap doesn't call/);
    t = order(SAME, (_, e) => (e.approval!.data = approve(DELTA, 5_000_001n)));
    refuses(t.e, t.intent, /approval is for more than the swap's amount/);
  });

  it("refuses a Delta order for a coin sell, off Velora's chains, or on Avalanche", () => {
    let t = order(SAME, (o) => (o.srcToken = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"));
    refuses({ ...t.e, approval: undefined }, { ...t.intent, inputToken: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" }, /Delta order was built for a coin sell/);
    t = order(SAME, (_, e) => {
      (e.typedData as { domain: { chainId: number } }).domain.chainId = 43114;
      e.approval!.chainId = 43114;
    });
    refuses(t.e, { ...t.intent, inputChainId: 43114 }, /spender RAVN doesn't route through/);
  });

  it("holds a one-chain order to one chain", () => {
    let t = order(SAME, (o) => (o.bridge.protocolSelector = "0x2e09f389"));
    refuses(t.e, t.intent, /names a bridge for a swap on one chain/);
    t = order(SAME);
    refuses(t.e, { ...t.intent, outputChainId: 42161 }, /pays out on the swap's input chain/);
  });

  it("holds a bridged order to the swap's output chain and destination", () => {
    let t = order(ACROSS);
    refuses(t.e, { ...t.intent, outputChainId: undefined }, /can't be checked without the swap's output chain/);
    refuses(t.e, { ...t.intent, outputChainId: 10 }, /bridges to a chain other than the swap's/);
    // Zero pays the owner: refused once the destination is someone else.
    refuses(t.e, { ...t.intent, destinationAddress: "0x8c8d7c46219d9205f056f28fee5950ad564d7465" }, /pays an address other than the swap's destination/);
    t = order(ACROSS, (o) => (o.beneficiary = ATTACKER));
    refuses(t.e, t.intent, /pays an address other than the swap's destination/);
    t = order(ACROSS, (o) => (o.bridge.destinationChainId = 10));
    refuses(t.e, t.intent, /bridges to a chain other than the swap's/);
    t = order(ACROSS, (o) => (o.bridge.destinationChainId = 42161));
    refuses(t.e, { ...t.intent, outputChainId: 42161 }, /bridges to a chain other than the swap's/);
  });

  it("takes Across only with no handler and a relayer fee within a quarter", () => {
    let t = order(ACROSS, (o) => (o.bridge.protocolData = data(ATTACKER, 9602n)));
    refuses(t.e, t.intent, /names a handler, which could pay anyone/);
    t = order(ACROSS, (o) => (o.bridge.protocolData = data(0n, BigInt(o.destAmount as string) / 4n + 1n)));
    refuses(t.e, t.intent, /bridge may keep too much/);
    t = order(ACROSS, (o) => (o.bridge.protocolData = `${o.bridge.protocolData}00`));
    refuses(t.e, t.intent, /bridge whose terms this SDK can't read/);
  });

  it("takes CCTP only to the output chain's domain, fast or standard, with Circle's and Velora's fees capped", () => {
    const words = (o: Order) => (o.bridge.protocolData as string).slice(2).match(/.{64}/g)!.map((w) => BigInt(`0x${w}`));
    let t = order(CCTP, (o) => (o.bridge.protocolData = data(3n, ...words(o).slice(1))));
    refuses(t.e, t.intent, /delivers to a chain other than the swap's/);
    t = order(CCTP, (o) => (o.bridge.protocolData = data(6n, 0n, 1500n, 1710n)));
    refuses(t.e, t.intent, /isn't a fast or standard transfer/);
    // Velora's relayer fee (the fourth word) counts with Circle's limit.
    t = order(CCTP, (o) => (o.bridge.protocolData = data(6n, 0n, 2000n, 5_000_001n)));
    refuses(t.e, t.intent, /bridge may keep too much/);
    t = order(CCTP, (o) => (o.bridge.protocolData = data(6n, 5_000_001n, 2000n, 0n)));
    refuses(t.e, t.intent, /bridge may keep too much/);
    t = order(FAST, (o) => (o.bridge.protocolData = data(6n, 2800n, 1000n, BigInt(o.destAmount as string) / 4n)));
    refuses(t.e, t.intent, /bridge may keep too much/);
    t = order(CCTP, (o) => (o.bridge.protocolData = data(6n, 0n, 2000n)));
    refuses(t.e, t.intent, /bridge whose terms this SDK can't read/);
  });

  it("refuses the bridges whose signed terms don't cap their fees (Relay, Mayan, Stargate, any other)", () => {
    for (const sel of ["0x00000000", "0x12345678", "0xdeadbeef"]) {
      const t = order(ACROSS, (o) => (o.bridge.protocolSelector = sel));
      refuses(t.e, t.intent, /bridge whose terms this SDK can't read/);
    }
  });
});

describe("checkExecution: Khalani's deposit", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const DEPOSIT = "0xb280c373f57c9169e009a66496ee556084afad24";
  const NAME = "42161->8453 usdc khalani (Khalani's own build)";
  // Word i after the selector; the payload Khalani signed starts at word 5 (after its length, word 4).
  const setWord = (data: string, i: number, value: string) => data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
  const tampered = (edit: (data: string) => string, value?: string) => {
    const { execution, intent } = fixture(NAME);
    const e = execution as Tx;
    e.transaction.data = edit(e.transaction.data!);
    const call = e.calls!.find((c) => c.to.toLowerCase() === DEPOSIT)!;
    call.data = e.transaction.data;
    if (value !== undefined) e.transaction.value = call.value = value;
    return { e, intent };
  };

  it("passes Khalani's own build, and knows its deposit contracts on its five chains only", () => {
    const { execution, intent } = fixture(NAME);
    expect(() => checkExecution(execution, intent)).not.toThrow();
    const chains = (address: string) => Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(address.toLowerCase()));
    expect(chains(DEPOSIT)).toEqual(["42161"]);
    expect(chains("0xbC60926963dC61F21B10801F90E5BF177279866D")).toEqual(["4663"]);
  });

  it("holds the deposit to the token and amount being swapped", () => {
    let t = tampered((d) => setWord(d, 1, word(10_000_000_001n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered((d) => setWord(d, 1, word(0n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered((d) => setWord(d, 0, word(ATTACKER)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
  });

  it("refuses a deposit paying out anywhere but the destination, or refunding anyone but the signer", () => {
    let t = tampered((d) => setWord(d, 5 + 3, word(ATTACKER)));
    refuses(t.e, t.intent, /pays out to an address other than the swap's destination/);
    t = tampered((d) => setWord(d, 5 + 4, word(ATTACKER)));
    refuses(t.e, t.intent, /refunds an address other than the wallet that signs/);
  });

  it("refuses a coin sent with it, and any other call to the contract", () => {
    let t = tampered((d) => d, "1");
    refuses(t.e, t.intent, /sends the native coin too/);
    for (const sel of ["0xdeadbeef", "0xa9059cbb", "0x00000000"]) {
      t = tampered((d) => sel + d.slice(10));
      refuses(t.e, t.intent, /call to Khalani isn't a deposit/);
    }
  });
});

describe("checkExecution: Transit's station", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const STATION = "0x49aaa987b1a7e9e4ae091dcd8332c39f322d7d28";
  const NAME = "42161->4663 usdg transit (RAVN's own build)";
  // Word i after the selector: the order's route (0–2), offerAmount 3, receiver 4, integratorFee 6.
  const setWord = (data: string, i: number, value: string) => data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
  const tampered = (edit: (data: string) => string, value?: string) => {
    const { execution, intent } = fixture(NAME);
    const e = execution as Tx;
    e.transaction.data = edit(e.transaction.data!);
    const call = e.calls!.find((c) => c.to.toLowerCase() === STATION)!;
    call.data = e.transaction.data;
    if (value !== undefined) e.transaction.value = call.value = value;
    return { e, intent };
  };

  it("passes RAVN's own build, message fee included, and knows the station on Ethereum, Arbitrum and Robinhood only", () => {
    const { execution, intent } = fixture(NAME);
    expect(BigInt((execution as Tx).transaction.value!)).toBeGreaterThan(0n);
    expect(() => checkExecution(execution, intent)).not.toThrow();
    const chains = Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(STATION));
    expect(chains.sort()).toEqual(["1", "42161", "4663"]);
  });

  it("holds the order to the token and amount being swapped", () => {
    let t = tampered((d) => setWord(d, 3, word(10_000_000_001n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered((d) => setWord(d, 3, word(0n)));
    refuses(t.e, t.intent, /takes more than the swap's amount/);
    t = tampered((d) => setWord(d, 1, word(ATTACKER)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
  });

  it("refuses an order paying anyone but the destination, or carrying a fee of its own", () => {
    let t = tampered((d) => setWord(d, 4, word(ATTACKER)));
    refuses(t.e, t.intent, /pays an address other than the swap's destination/);
    t = tampered((d) => setWord(d, 6, word(1n)));
    refuses(t.e, t.intent, /carries a fee of its own/);
  });

  it("caps the coin it sends at a message fee, and refuses any other call to the station", () => {
    let t = tampered((d) => d, "5000000000000001");
    refuses(t.e, t.intent, /message fee is more than any it costs/);
    t = tampered((d) => d.slice(0, 10 + 64 * 5));
    refuses(t.e, t.intent, /cut short/);
    for (const sel of ["0xdeadbeef", "0xa9059cbb", "0x00000000"]) {
      t = tampered((d) => sel + d.slice(10));
      refuses(t.e, t.intent, /call to Transit isn't submitOrder/);
    }
  });

  it("refuses the station where Transit doesn't run (Base): its approval, and the order itself", () => {
    const { execution, intent } = fixture(NAME);
    const e = execution as Tx;
    for (const c of [e.transaction, e.approval!, ...e.calls!]) c.chainId = 8453;
    refuses(e, { ...intent, inputChainId: 8453 }, /The approval names a spender RAVN doesn't route through/);
    const bare = { ...e, approval: undefined, calls: e.calls!.filter((c) => c.to.toLowerCase() === STATION) } as Tx;
    refuses(bare, { ...intent, inputChainId: 8453 }, /The swap goes to a contract RAVN doesn't route through/);
  });

  it("refuses submitOrderWithPermit, and passes a message fee of exactly the cap", () => {
    let t = tampered((d) => "0x8432dc32" + d.slice(10));
    refuses(t.e, t.intent, /call to Transit isn't submitOrder/);
    t = tampered((d) => d, "5000000000000000");
    expect(() => checkExecution(t.e, t.intent)).not.toThrow();
  });

  it("passes RAVN's fee beside the order as every integrator's Transit swap carries it, and refuses more than the swap", () => {
    // The intent is the order plus RAVN's fee (5 bp of 10,000.5 USDG), paid to RAVN's wallet in USDG beside it.
    const withFee = (fee: bigint) => {
      const { execution, intent } = fixture(NAME);
      const e = execution as Tx;
      const usdg = intent.inputToken;
      const transaction = {
        to: usdg,
        data: "0xa9059cbb" + word("0x12d2425fD88c693EDB4dE004E0c747879B7D6933") + word(fee) + "3f79be6a1d3673891446b1a28f32b858",
        value: "0",
        chainId: 42161,
      };
      e.fee = { amount: fee.toString(), address: "0x12d2425fD88c693EDB4dE004E0c747879B7D6933", chainId: 42161, transaction } as Tx["fee"];
      e.calls = [...e.calls!, transaction];
      return { e, intent: { ...intent, inputAmount: (10_000_000_000n + 5_000_000n).toString() } };
    };
    let t = withFee(5_000_000n);
    expect(() => checkExecution(t.e, t.intent)).not.toThrow();
    t = withFee(5_000_001n);
    expect(() => checkExecution(t.e, t.intent)).toThrow();
  });
});

describe("checkExecution: RAVN's fee", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  const withFee = () => fixture("8453 xchain token eco");

  it("refuses a fee to anyone but RAVN's wallet", () => {
    const a = withFee();
    (a.execution as Tx).fee!.address = ATTACKER;
    refuses(a.execution, a.intent, /RAVN's fee wallet/);
    const b = withFee();
    const fee = (b.execution as Tx).fee!;
    fee.transaction!.data = transfer(ATTACKER, BigInt(fee.amount));
    refuses(b.execution, b.intent, /isn't to RAVN's fee wallet/);
  });

  it("refuses a fee above 1% of the swap, or a payment above the stated fee", () => {
    const a = withFee();
    (a.execution as Tx).fee!.amount = (BigInt(a.intent.inputAmount) / 50n).toString();
    refuses(a.execution, a.intent, /more than 1% of the swap/);
    const b = withFee();
    const fee = (b.execution as Tx).fee!;
    fee.transaction!.data = transfer(FEE_WALLET, BigInt(fee.amount) + 1n);
    refuses(b.execution, b.intent, /more than the fee/);
  });

  it("refuses a coin fee carrying calldata beyond a tag (a call into the wallet)", () => {
    const { execution, intent } = fixture("8453 xchain native layerswap");
    (execution as Tx).fee!.transaction!.data = `0xa9059cbb${word(ATTACKER)}${word(1n)}`;
    refuses(execution, intent, /more than a tag/);
  });
});

describe("checkExecution: EVM deposits", () => {
  type Dep = Extract<ExecutionDTO, { executionType: "DEPOSIT" }>;

  it("refuses a deposit plus fee beyond the swap's amount", () => {
    const { execution, intent } = fixture("8453 private token near_intents");
    (execution as Dep).deposit.amount = intent.inputAmount;
    refuses(execution, intent, /come to more than the swap's amount/);
  });

  it("refuses a deposit call that pays someone other than the deposit address", () => {
    const { execution, intent } = fixture("8453 xchain token near_intents");
    const e = execution as Dep;
    e.calls![0].data = transfer(ATTACKER, BigInt(e.deposit.amount));
    refuses(e, intent, /isn't to the deposit address/);
  });

  it("refuses a deposit address that is a venue contract, a token or RAVN's wallet", () => {
    const { execution, intent } = fixture("8453 xchain token near_intents");
    const e = execution as Dep;
    e.deposit.address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    refuses(e, intent, /token, venue contract or RAVN's own wallet/);
    // Relay's v3.2 router, listed here (Base) or not (Linea): anyone can sweep what lands there.
    e.deposit.address = "0x0729e2a4716d9f7dd17858d5d504426d228697f7";
    refuses(e, intent, /deposit hands the user's tokens to a router/);
  });
});

describe("checkExecution: signatures", () => {
  type Sig = Extract<ExecutionDTO, { executionType: "SIGNATURE" }>;
  const message = (e: ExecutionDTO) => (e as Sig).typedData!.message as Record<string, unknown>;

  it("refuses a CoW order paying someone else, selling more, or selling another token", () => {
    const a = fixture("8453 token->native cow");
    message(a.execution).receiver = ATTACKER;
    refuses(a.execution, a.intent, /pays someone other than the user/);
    const b = fixture("8453 token->native cow");
    message(b.execution).sellAmount = (BigInt(b.intent.inputAmount) + 1n).toString();
    refuses(b.execution, b.intent, /sells more than the swap's amount/);
    const c = fixture("8453 token->native cow");
    message(c.execution).sellToken = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";
    refuses(c.execution, c.intent, /sells a token other/);
  });

  it("refuses a Permit2 transfer of more than the amount or of another token", () => {
    const a = fixture("8453 token->native 0x_gasless");
    (message(a.execution).permitted as Record<string, unknown>).amount = MAX.toString();
    refuses(a.execution, a.intent, /Permit2 transfer is for more/);
    const b = fixture("8453 token->native bebop");
    const sig = FIXTURES.find((f) => f.name === "8453 token->native bebop" && f.execution.executionType === "SIGNATURE")!;
    const e = structuredClone(sig.execution) as Sig;
    (e.typedData!.message as { permitted: { token: string } }).permitted.token = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2";
    refuses(e, b.intent, /Permit2 transfer is for another token/);
  });

  it("refuses a token permit to a spender RAVN doesn't use, or unlimited to a non-signature spender", () => {
    const a = fixture("8453 token->native 0x_gasless");
    ((a.execution as Sig).approvalData!.message as Record<string, unknown>).spender = ATTACKER;
    refuses(a.execution, a.intent, /permit names a spender/);
    const b = fixture("8453 token->native 0x_gasless");
    ((b.execution as Sig).approvalData!.message as Record<string, unknown>).spender = "0xccc88a9d1b4ed6b0eaba998850414b24f1c315be";
    refuses(b.execution, b.intent, /permit is for more than the swap's amount/);
  });

  it("refuses an EIP-3009 authorization of more than the amount, or from another wallet", () => {
    const a = fixture("8453 xchain token relay");
    message(a.execution).value = MAX.toString();
    refuses(a.execution, a.intent, /authorization is for more/);
    const b = fixture("8453 xchain token relay");
    message(b.execution).from = ATTACKER;
    refuses(b.execution, b.intent, /another wallet's funds/);
  });

  it("refuses a permit, Permit2 transfer or EIP-3009 authorization a Relay router could collect", () => {
    const permit = fixture("8453 token->native 0x_gasless");
    ((permit.execution as Sig).approvalData!.message as Record<string, unknown>).spender = RELAY_ROUTER;
    refuses(permit.execution, permit.intent, /permit hands the user's tokens to a router/);
    const permit2 = fixture("8453 token->native 0x_gasless");
    message(permit2.execution).spender = RELAY_ROUTER;
    refuses(permit2.execution, permit2.intent, /Permit2 transfer hands the user's tokens to a router/);
    const auth = fixture("8453 xchain token relay");
    message(auth.execution).to = RELAY_ROUTER;
    refuses(auth.execution, auth.intent, /authorization hands the user's tokens to a router/);
  });

  it("refuses a kind of signature it doesn't know, and one for another chain", () => {
    const a = fixture("8453 token->native cow");
    const typed = (a.execution as Sig).typedData! as { primaryType: string; types: Record<string, unknown> };
    typed.primaryType = "PermitBatch";
    refuses(a.execution, a.intent, /sign something other than its primaryType/);
    typed.types.PermitBatch = typed.types.Order;
    delete typed.types.Order;
    refuses(a.execution, a.intent, /kind this SDK doesn't recognise/);
    const b = fixture("8453 token->native cow");
    ((b.execution as Sig).typedData!.domain as Record<string, unknown>).chainId = 1;
    refuses(b.execution, b.intent, /not the swap's chain/);
    ((b.execution as Sig).typedData!.domain as Record<string, unknown>).chainId = null;
    refuses(b.execution, b.intent, /names no chain/);
  });

  it("refuses types that make a wallet sign another struct than primaryType (ethers works it out from types)", () => {
    // Claimed as 0x gasless's one-time Permit2 transfer; ethers would sign an unlimited PermitSingle allowance.
    const { execution, intent } = fixture("8453 token->native 0x_gasless");
    const typed = (execution as Sig).typedData! as { types: Record<string, unknown>; message: Record<string, unknown> };
    typed.types = {
      PermitSingle: [{ name: "details", type: "PermitDetails" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }],
      PermitDetails: [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }],
    };
    typed.message.details = { token: intent.inputToken, amount: MAX.toString(), expiration: "281474976710655", nonce: "0" };
    typed.message.spender = ATTACKER;
    refuses(execution, intent, /sign something other than its primaryType/);
  });

  it("refuses a token's own permit or EIP-3009 authorization signing other fields than the standard's", () => {
    // DAI's Permit of the same name: the check would read owner/value, the wallet sign an unlimited,
    // never-expiring allowance (allowed: true, expiry: 0) that DAI accepts.
    const { execution, intent } = fixture("8453 token->native 0x_gasless");
    const permit = (execution as Sig).approvalData! as { types: Record<string, unknown>; message: Record<string, unknown> };
    permit.types.Permit = [
      { name: "holder", type: "address" },
      { name: "spender", type: "address" },
      { name: "nonce", type: "uint256" },
      { name: "expiry", type: "uint256" },
      { name: "allowed", type: "bool" },
    ];
    Object.assign(permit.message, { holder: intent.userAddress, expiry: 0, allowed: true });
    refuses(execution, intent, /signs other fields than its kind's/);

    // One field whose type spells out the rest of the standard's list: compared joined, it passed.
    const joined = fixture("8453 token->native 0x_gasless");
    const joinedPermit = (joined.execution as Sig).approvalData! as { types: Record<string, unknown> };
    joinedPermit.types.Permit = [{ name: "owner", type: "address,spender:address,value:uint256,nonce:uint256,deadline:uint256" }];
    refuses(joined.execution, joined.intent, /signs other fields than its kind's/);

    const relay = fixture("8453 xchain token relay");
    const auth = (relay.execution as Sig).typedData! as { types: Record<string, { name: string; type: string }[]> };
    auth.types.ReceiveWithAuthorization = auth.types.ReceiveWithAuthorization.map((f) => (f.name === "value" ? { name: "amount", type: "uint256" } : f));
    refuses(relay.execution, relay.intent, /signs other fields than its kind's/);
  });
});

// ---- Solana: a minimal legacy transaction, built here --------------------------------------

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(s: string): number[] {
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c));
  const out: number[] = [];
  for (let i = 0; i < 32; i++) {
    out.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  return out;
}
const le = (v: bigint, n: number) => Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const OTHER = "4z3RbrffSgcYwCx1C85PVMqmVbeUM29QUetScChuqCvU";
const solTransfer = (to: string, lamports: bigint) => ({ program: SYSTEM, accounts: [USER, to], data: [2, 0, 0, 0, ...le(lamports, 8)] });
const tokenIx = (kind: number, accounts: string[], amount = 0n) => ({ program: TOKEN, accounts, data: [kind, ...le(amount, 8)] });

function solanaTx(ixs: { program: string; accounts: string[]; data: number[] }[]): string {
  const keys = [USER];
  for (const ix of ixs) for (const k of [...ix.accounts, ix.program]) if (!keys.includes(k)) keys.push(k);
  const bytes = [1, ...new Array(64).fill(0), 1, 0, 0, keys.length, ...keys.flatMap(b58decode), ...new Array(32).fill(7), ixs.length];
  for (const ix of ixs) bytes.push(keys.indexOf(ix.program), ix.accounts.length, ...ix.accounts.map((a) => keys.indexOf(a)), ix.data.length, ...ix.data);
  return Buffer.from(bytes).toString("base64");
}
const solSwap = (serialized: string): ExecutionDTO => ({ executionType: "TRANSACTION", quoteToken: "qt", transaction: { serialized } });
const SOL_INTENT: SwapIntent = { inputChainId: -2, inputToken: USDC, inputAmount: "100000000", userAddress: USER };
const JUPITER = { program: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", accounts: [USER], data: [1, 2, 3] };

describe("checkExecution: Solana", () => {
  const userUsdc = associatedTokenAddress(USER, USDC, TOKEN)!;

  it("derives associated token accounts the way Solana does", () => {
    // The user's USDC account, as its real transactions name it.
    expect(userUsdc).toBe("FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B");
    expect(Buffer.from(sha256(new TextEncoder().encode("abc"))).toString("hex")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("accepts a venue's swap that keeps within the input token and amount", () => {
    expect(() => checkExecution(solSwap(solanaTx([tokenIx(3, [userUsdc, OTHER, USER], 1_000_000n), JUPITER])), SOL_INTENT)).not.toThrow();
  });

  it("refuses a program RAVN doesn't route through", () => {
    refuses(solSwap(solanaTx([{ program: OTHER, accounts: [USER], data: [0] }])), SOL_INTENT, /program RAVN doesn't route through/);
  });

  it("refuses moving another token, more than the amount, an approval, a change of owner, or closing to someone else", () => {
    const otherAta = associatedTokenAddress(USER, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", TOKEN)!;
    refuses(solSwap(solanaTx([tokenIx(3, [otherAta, OTHER, USER], 1n)])), SOL_INTENT, /token other than the one being swapped/);
    refuses(solSwap(solanaTx([tokenIx(3, [userUsdc, OTHER, USER], 100_000_001n)])), SOL_INTENT, /more of the token than the swap's amount/);
    refuses(solSwap(solanaTx([tokenIx(4, [userUsdc, OTHER, USER], 1n)])), SOL_INTENT, /an approval, a change of owner, a burn/);
    refuses(solSwap(solanaTx([{ program: TOKEN, accounts: [userUsdc, USER], data: [6, 2, 1, ...b58decode(OTHER)] }])), SOL_INTENT, /an approval, a change of owner/);
    refuses(solSwap(solanaTx([tokenIx(9, [userUsdc, OTHER, USER])])), SOL_INTENT, /closes the user's account to someone else/);
  });

  it("refuses SOL beyond rent on a token sell, and handing the user's account to a program", () => {
    refuses(solSwap(solanaTx([solTransfer(OTHER, 100_000_000n)])), SOL_INTENT, /more SOL than its account rent/);
    refuses(solSwap(solanaTx([{ program: SYSTEM, accounts: [USER], data: [1, 0, 0, 0, ...b58decode(OTHER)] }])), SOL_INTENT, /hands the user's account to a program/);
  });

  it("holds a deposit RAVN built to exactly the deposit and RAVN's fee", () => {
    const sol: SwapIntent = { ...SOL_INTENT, inputToken: "So11111111111111111111111111111111111111112", inputAmount: "500000000" };
    const deposit = (ixs: ReturnType<typeof solTransfer>[]): ExecutionDTO => ({
      executionType: "DEPOSIT",
      quoteToken: "qt",
      statusRef: OTHER,
      deposit: { address: OTHER, amount: "497500000", chainId: -2, transaction: solanaTx(ixs) },
      fee: { amount: "2500000", address: "4pQtttNDe8kdQjhJ22LA2Tqnen9smPjoJj7HM3X8ZNYf", chainId: -2 },
    });
    const fee = solTransfer("4pQtttNDe8kdQjhJ22LA2Tqnen9smPjoJj7HM3X8ZNYf", 2_500_000n);
    expect(() => checkExecution(deposit([solTransfer(OTHER, 497_500_000n), fee]), sol)).not.toThrow();
    refuses(deposit([solTransfer(OTHER, 497_500_000n), fee, solTransfer(USDC, 1n)]), sol, /to someone other than the deposit or RAVN's fee/);
    refuses(deposit([solTransfer(OTHER, 400_000_000n), fee]), sol, /doesn't pay the deposit exactly its amount/);
    // Kamino's vault calls are read, not listed, but a deposit still calls nothing beside the token, system and memo programs.
    const kamino = { program: "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd", accounts: [USER], data: [0xf2, 0x23, 0xc6, 0x89, 0x52, 0xe1, 0xf2, 0xb6, ...le(1n, 8)] };
    refuses(deposit([solTransfer(OTHER, 497_500_000n), fee, kamino]), sol, /calls a program besides the token, system and memo programs/);
  });
});

describe("checkExecution: Sunrise's stock buys (version-1 Solana transactions)", () => {
  // The $100 buy: Sunrise's open (the user's USDC into the order), the solver's NVDA to the user (a Token-2022
  // transferChecked on the solver's authority), Sunrise's fill. Signers: the user (fee payer), the order account,
  // the solver. web3.js can't re-encode v1, so each case edits the bytes in place: an instruction's accounts and
  // data, its header (program, account count, data length) and the message's compute budget are contiguous runs.
  const FILLED = "-2 usdc->nvda sunrise (v1, the solver's fill in the same transaction)";
  // Accounts [the solver's NVDA, NVDA, the order's NVDA account, the solver], then transferChecked's data.
  const SOLVER_TRANSFER = "060b0402" + "0caa610b000000000006";
  const SOLVER_HEADER = "0d040a00"; // Token-2022 (key 13), 4 accounts, 10 bytes of data
  const BUDGET = "dc78000000000000801a0600"; // priority fee 30,940 lamports, compute limit 400,000
  const hex = (v: bigint, n: number) => Buffer.from(le(v, n)).toString("hex");
  const edited = (...edits: [string, string][]) => {
    const f = fixture(FILLED);
    const tx = (f.execution as { transaction: { serialized: string } }).transaction;
    let bytes = Buffer.from(tx.serialized, "base64").toString("hex");
    for (const [from, to] of edits) {
      const at = bytes.indexOf(from);
      expect(at >= 0 && at % 2 === 0 && bytes.indexOf(from, at + 1) === -1).toBe(true);
      bytes = bytes.slice(0, at) + to + bytes.slice(at + from.length);
    }
    tx.serialized = Buffer.from(bytes, "hex").toString("base64");
    return f;
  };

  it("holds the user to signing it: a buy built for another wallet is refused", () => {
    const f = fixture(FILLED);
    refuses(f.execution, { ...f.intent, userAddress: OTHER }, /isn't signed by the user's wallet/);
  });

  it("refuses the solver's transfer turned into one the user signs, and the user's USDC beyond the amount", () => {
    const user = edited([SOLVER_TRANSFER, "060b0400" + "0caa610b000000000006"]);
    refuses(user.execution, user.intent, /token other than the one being swapped/);
    // The user's own USDC account, USDC, the user's authority: 100 USDC and 1 unit.
    const usdc = edited([SOLVER_TRANSFER, "07120400" + "0c" + hex(100_000_001n, 8) + "06"]);
    refuses(usdc.execution, usdc.intent, /more of the token than the swap's amount/);
  });

  it("refuses an approval, a change of owner, a program RAVN doesn't route through, a durable nonce", () => {
    for (const kind of ["04", "06"]) {
      const f = edited([SOLVER_TRANSFER, "060b0402" + kind + "aa610b000000000006"]);
      refuses(f.execution, f.intent, /an approval, a change of owner/);
    }
    // Key 3 is the user's NVDA account, not a program.
    const unknown = edited([SOLVER_HEADER, "03040a00"]);
    refuses(unknown.execution, unknown.intent, /program RAVN doesn't route through/);
    const nonce = edited([SOLVER_HEADER, "09040a00"], [SOLVER_TRANSFER, "060b0402" + "04000000" + "000000000000"]);
    refuses(nonce.execution, nonce.intent, /System call RAVN's swaps never make/);
  });

  it("reads the priority fee a v1 message sets as a total in lamports", () => {
    const cap = edited([BUDGET, hex(10_000_000n, 8) + "801a0600"]);
    expect(() => checkExecution(cap.execution, cap.intent)).not.toThrow();
    // Read as a price per compute unit, this would be 4,000,001 lamports over its 400,000 units, and pass.
    const over = edited([BUDGET, hex(10_000_001n, 8) + "801a0600"]);
    refuses(over.execution, over.intent, /priority fee is absurdly high/);
  });

  it("refuses a v1 transaction that isn't well formed", () => {
    const f = fixture(FILLED);
    const tx = (f.execution as { transaction: { serialized: string } }).transaction;
    const real = Buffer.from(tx.serialized, "base64");
    tx.serialized = Buffer.concat([real, Buffer.of(0)]).toString("base64");
    refuses(f.execution, f.intent, /signatures don't match its signers/);
    tx.serialized = real.subarray(0, -1).toString("base64");
    refuses(f.execution, f.intent, /signatures don't match its signers/);
    // A compute-budget field this SDK doesn't know, and half of the priority fee's pair of bits.
    for (const mask of ["2f000000", "0e000000"]) {
      const g = edited(["8103010b0f000000", "8103010b" + mask]);
      refuses(g.execution, g.intent, /compute budget is malformed/);
    }
    // An account index past the 20 keys the message lists.
    const past = edited([SOLVER_TRANSFER, "140b0402" + "0caa610b000000000006"]);
    refuses(past.execution, past.intent, /names an account it doesn't list/);
    const v2 = edited(["8103010b0f000000", "8203010b0f000000"]);
    refuses(v2.execution, v2.intent, /of a version this SDK can't read/);
  });

  it("refuses a v1 transaction longer than v1 allows, whose bytes an older reader takes for another transaction", () => {
    // A legacy message: 5 SOL and 1,000 USDC from the user to a stranger.
    const userUsdc = associatedTokenAddress(USER, USDC, TOKEN)!;
    const drain = Buffer.from(solanaTx([solTransfer(OTHER, 5_000_000_000n), tokenIx(3, [userUsdc, OTHER, USER], 1_000_000_000n)]), "base64").subarray(65);
    // "81 80 00": v1 with 128 signers, no instructions; or a legacy signature count of 1, its message at byte 67.
    const both = Buffer.alloc(42 + 128 * 32 + 128 * 64);
    both.set([0x81, 0x80, 0x00]);
    both[41] = 128;
    both.set(drain, 67);
    both.set(b58decode(USER), 42 + 32 * Math.ceil((67 + drain.length - 42) / 32)); // the user among v1's signers
    const legacy = Transaction.from(both);
    expect([legacy.instructions.length, legacy.feePayer?.toBase58()]).toEqual([2, USER]);
    refuses(solSwap(both.toString("base64")), SOL_INTENT, /longer than a version-1 transaction may be/);
  });
});

describe("checkExecution: Kamino Earn deposits and withdraws", () => {
  const KAMINO = [
    "-2 usdc->kv-alusdc kamino (deposit)",
    "-2 usdc->kv-alusdc kamino (deposit with its minimum shares)",
    "-2 kv-alusdc->usdc kamino (withdraw from the vault's cash)",
    "-2 kv-alusdc->usdc kamino (withdraw from its lending markets)",
    "-2 kv-alusdc->usdc kamino (withdraw of every share, its account closed)",
    "-2 kv-alusdc->usdc kamino (withdraw of every share with RAVN's fee, its account closed)",
  ];

  it("refuses the same transaction with Kamino's vault program swapped for another", () => {
    const kvault = Buffer.from(b58decode("KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd"));
    for (const name of KAMINO) {
      const f = fixture(name);
      const tx = (f.execution as { transaction: { serialized: string } }).transaction;
      const bytes = Buffer.from(tx.serialized, "base64");
      const at = bytes.indexOf(kvault);
      expect(at > 0 && bytes.indexOf(kvault, at + 1) === -1).toBe(true);
      Buffer.from(b58decode(OTHER)).copy(bytes, at);
      tx.serialized = bytes.toString("base64");
      refuses(f.execution, f.intent, /program RAVN doesn't route through/);
    }
  });

  it("holds a withdraw's fee to the shares being sold", () => {
    const f = fixture("-2 kv-alusdc->usdc kamino (withdraw from the vault's cash)");
    refuses(f.execution, { ...f.intent, inputToken: USDC }, /token other than the one being swapped/);
  });

  // A fixture with its Kamino call (`at`) edited, written back by web3.js.
  const KVAULT = "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd";
  const edited = (name: string, edit: (ixs: MessageCompiledInstruction[], at: number, staticKeys: number, message: MessageV0) => void) => {
    const f = fixture(name);
    const t = (f.execution as { transaction: { serialized: string } }).transaction;
    const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
    const { compiledInstructions: ixs, staticAccountKeys: keys } = tx.message;
    edit(ixs, ixs.findIndex((ix) => keys[ix.programIdIndex].toBase58() === KVAULT), keys.length, tx.message as MessageV0);
    t.serialized = Buffer.from(tx.serialize()).toString("base64");
    return f;
  };
  const stated = (ix: MessageCompiledInstruction) => Buffer.from(ix.data).readBigUInt64LE(8);
  const withAmount = (ix: MessageCompiledInstruction, n: bigint) => {
    const data = Buffer.from(ix.data);
    data.writeBigUInt64LE(n, 8);
    ix.data = data;
  };

  it("reads Kamino's call: the amount it states counts toward the swap's, and one unit more is refused", () => {
    for (const name of KAMINO) {
      expect(edited(name, () => {}).execution).toEqual(fixture(name).execution);
      const f = edited(name, (ixs, at) => withAmount(ixs[at], stated(ixs[at]) + 1n));
      refuses(f.execution, f.intent, /more of the token than the swap's amount/);
    }
  });

  it("refuses a Kamino call RAVN's swaps never make, or one for someone other than the user", () => {
    for (const name of KAMINO) {
      const call = edited(name, (ixs, at) => {
        ixs[at].data = Buffer.concat([Buffer.alloc(8), Buffer.from(ixs[at].data).subarray(8)]);
      });
      refuses(call.execution, call.intent, /Kamino vault call RAVN's swaps never make/);
      const someone = edited(name, (ixs, at) => {
        ixs[at].accountKeyIndexes[0] = ixs[at].accountKeyIndexes[2];
      });
      refuses(someone.execution, someone.intent, /Kamino vault call for someone other than the user/);
    }
  });

  it("refuses a Kamino call taking from any account but the user's own for the token being swapped", () => {
    for (const name of KAMINO) {
      // A deposit takes from account 6 (the user's USDC), a withdraw burns from 7 (the user's shares).
      const from = name.includes("deposit") ? 6 : 7;
      const swaps = [
        (ix: MessageCompiledInstruction) => ix.accountKeyIndexes[2], // the vault's
        (ix: MessageCompiledInstruction) => ix.accountKeyIndexes[from === 6 ? 7 : 5], // the user's, for the other token
        (_: MessageCompiledInstruction, staticKeys: number) => staticKeys, // one from a lookup table: unnamed without an RPC
      ];
      for (const swap of swaps) {
        const f = edited(name, (ixs, at, staticKeys) => {
          ixs[at].accountKeyIndexes[from] = swap(ixs[at], staticKeys);
        });
        refuses(f.execution, f.intent, /Kamino vault call takes from an account other than the user's own/);
      }
    }
  });

  it("holds the vault to one RAVN lists: loaded from entry 1 of that vault's own lookup table, or named", () => {
    for (const name of KAMINO) {
      // RAVN's builds load the vault (account 1) from Allez USDC's own table, entry 1; any listed vault's table there passes.
      for (const { table } of KAMINO_VAULTS.values()) {
        const f = edited(name, (_, __, ___, m) => {
          m.addressTableLookups[0].accountKey = new PublicKey(table);
        });
        expect(() => checkExecution(f.execution, f.intent)).not.toThrow();
      }
      const refusals = [
        // The same transaction with the vault loaded from another table (an attacker's own vault at its entry 1).
        edited(name, (_, __, ___, m) => {
          m.addressTableLookups[0].accountKey = new PublicKey(OTHER);
        }),
        // From another entry of the vault's own table.
        edited(name, (_, __, ___, m) => {
          const w = m.addressTableLookups[0].writableIndexes;
          w[w.indexOf(1)] = 0;
        }),
        // Named, but not a vault RAVN lists (the call's account 2).
        edited(name, (ixs, at) => {
          ixs[at].accountKeyIndexes[1] = ixs[at].accountKeyIndexes[2];
        }),
      ];
      for (const f of refusals) refuses(f.execution, f.intent, /Kamino vault call is into a vault RAVN doesn't list/);
      // Named and listed passes.
      const named = edited(name, (ixs, at, _, m) => {
        m.staticAccountKeys[ixs[at].accountKeyIndexes[2]] = new PublicKey([...KAMINO_VAULTS.keys()][0]);
        ixs[at].accountKeyIndexes[1] = ixs[at].accountKeyIndexes[2];
      });
      expect(() => checkExecution(named.execution, named.intent)).not.toThrow();
    }
  });

  it("reads the vault's lookup across several tables: every table's writable entries first, then every read-only one", () => {
    for (const name of KAMINO) {
      // An attacker's table ahead of the vault's own, its entry 1 loaded read-only: every loaded account's place shifts.
      const twoTables = (account1: (staticKeys: number, writable: number) => number | undefined) =>
        edited(name, (ixs, at, staticKeys, m) => {
          const writable = m.addressTableLookups[0].writableIndexes.length;
          m.addressTableLookups.unshift({ accountKey: new PublicKey(OTHER), writableIndexes: [7], readonlyIndexes: [1] });
          for (const ix of ixs) ix.accountKeyIndexes = ix.accountKeyIndexes.map((i) => (i < staticKeys ? i : i < staticKeys + writable ? i + 1 : i + 2));
          const moved = account1(staticKeys, writable);
          if (moved !== undefined) ixs[at].accountKeyIndexes[1] = moved;
        });
      const kept = twoTables(() => undefined);
      expect(() => checkExecution(kept.execution, kept.intent)).not.toThrow();
      for (const f of [twoTables((s) => s), twoTables((s, w) => s + 1 + w)]) {
        refuses(f.execution, f.intent, /Kamino vault call is into a vault RAVN doesn't list/);
      }
    }
  });

  it("reads Allez SOL, whose token is wrapped SOL: native SOL in and out, each held to the swap and to the vault", () => {
    const deposits = ["-2 sol->kv-alsol kamino (deposit)", "-2 sol->kv-alsol kamino (deposit, with a fee)"];
    const withdraws = ["-2 kv-alsol->sol kamino (withdraw from the vault's cash)", "-2 kv-alsol->sol kamino (withdraw from the vault's cash, with a fee)"];
    for (const name of [...deposits, ...withdraws]) {
      const unlisted = edited(name, (_, __, ___, m) => (m.addressTableLookups[0].accountKey = new PublicKey(OTHER)));
      refuses(unlisted.execution, unlisted.intent, /Kamino vault call is into a vault RAVN doesn't list/);
    }
    for (const name of deposits) {
      // The deposit's SOL counts with the fee and the accounts' rent; past the 0.02 SOL of rent allowed beside it, refused.
      const over = edited(name, (ixs, at) => withAmount(ixs[at], BigInt(fixture(name).intent.inputAmount) + 20_000_001n));
      refuses(over.execution, over.intent, /more SOL than the swap and its account rent/);
      const other = edited(name, (ixs, at) => (ixs[at].accountKeyIndexes[6] = ixs[at].accountKeyIndexes[7]));
      refuses(other.execution, other.intent, /Kamino vault call takes from an account other than the user's own/);
    }
    for (const name of withdraws) {
      const over = edited(name, (ixs, at) => withAmount(ixs[at], stated(ixs[at]) + 1n));
      refuses(over.execution, over.intent, /more of the token than the swap's amount/);
    }
  });

  it("adds up several withdraw calls (Kamino splits a large one across its markets): the swap's shares pass, one more doesn't", () => {
    const split = (extra: bigint) =>
      edited("-2 kv-alusdc->usdc kamino (withdraw from its lending markets)", (ixs, at) => {
        const second = { ...ixs[at], accountKeyIndexes: [...ixs[at].accountKeyIndexes] };
        withAmount(second, stated(ixs[at]) - 1_000_000n + extra);
        withAmount(ixs[at], 1_000_000n);
        ixs.splice(at + 1, 0, second);
      });
    const f = split(0n);
    expect(() => checkExecution(f.execution, f.intent)).not.toThrow();
    const over = split(1n);
    refuses(over.execution, over.intent, /more of the token than the swap's amount/);
  });

  it("refuses a withdraw of every share that closes the emptied share account to someone else", () => {
    const f = fixture("-2 kv-alusdc->usdc kamino (withdraw of every share, its account closed)");
    const tx = (f.execution as { transaction: { serialized: string } }).transaction;
    const bytes = Buffer.from(tx.serialized, "base64");
    // The last instruction, CloseAccount: its destination and owner are the user (key 0), then its one byte of data.
    const close = Buffer.from([0, 0, 1, 9]);
    const at = bytes.indexOf(close);
    expect(at > 0 && bytes.indexOf(close, at + 1) === -1).toBe(true);
    bytes[at] = 2; // destination: key 2, the vault's own USDC account
    tx.serialized = bytes.toString("base64");
    refuses(f.execution, f.intent, /closes the user's account to someone else/);
  });
});

describe("checkExecution: Kamino deposits from any token, paid by Jupiter's swap just before", () => {
  const SWAPPED = [
    "-2 sol->kv-alusdc kamino (jupiter's swap, then the deposit)",
    "-2 sol->kv-stkusdc kamino (jupiter's swap, then the deposit, with a fee)",
    "-2 jup->kv-usdc kamino (jupiter's swap, then the deposit)",
    "-2 jup->kv-re7usdc kamino (jupiter's swap, then the deposit, with a fee)",
    "-2 bonk->kv-stkusdc kamino (jupiter's swap, then the deposit)",
    // Into Allez SOL: Jupiter pays the user's wrapped-SOL account, which RAVN closes back to the user after the deposit.
    "-2 jup->kv-alsol kamino (jupiter's swap, then the deposit)",
    "-2 jup->kv-alsol kamino (jupiter's swap, then the deposit, with a fee)",
  ];
  const JUP = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  const KVAULT = "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd";
  const SWAP_PAID = /Kamino deposit takes more of the vault's token than a Jupiter swap just before it is sure to pay in/;
  // A fixture with its Jupiter swap (`swap`) and Kamino deposit (`deposit`) edited, written back by web3.js.
  const edited = (name: string, edit: (ixs: MessageCompiledInstruction[], swap: number, deposit: number, m: MessageV0) => void) => {
    const f = fixture(name);
    const t = (f.execution as { transaction: { serialized: string } }).transaction;
    const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
    const m = tx.message as MessageV0;
    const at = (program: string) => m.compiledInstructions.findIndex((ix) => m.staticAccountKeys[ix.programIdIndex].toBase58() === program);
    edit(m.compiledInstructions, at(JUP), at(KVAULT), m);
    t.serialized = Buffer.from(tx.serialize()).toString("base64");
    return f;
  };
  const write = (ix: MessageCompiledInstruction, change: (d: Buffer) => void) => {
    const d = Buffer.from(ix.data);
    change(d);
    ix.data = d;
  };
  // `key` added to the message's named keys (read-only), every lookup-table account's place moved one on: its index.
  const name = (ixs: MessageCompiledInstruction[], m: MessageV0, key: string) => {
    const named = m.staticAccountKeys.length;
    m.staticAccountKeys.push(new PublicKey(key));
    m.header.numReadonlyUnsignedAccounts += 1;
    for (const ix of ixs) ix.accountKeyIndexes = ix.accountKeyIndexes.map((i) => (i < named ? i : i + 1));
    return named;
  };
  // A call to another venue RAVN routes through (OKX's).
  const venueCall = (ixs: MessageCompiledInstruction[], m: MessageV0): MessageCompiledInstruction => ({
    programIdIndex: name(ixs, m, "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH"),
    accountKeyIndexes: [],
    data: new Uint8Array(),
  });
  const floor = (d: Buffer, args = 8) => (d.readBigUInt64LE(args + 8) * BigInt(10_000 - d.readUInt16LE(args + 16))) / 10_000n;

  it("reads RAVN's builds: each deposit is its swap's floor, and the swap sells the rest of the input after the fee", () => {
    for (const name of SWAPPED) {
      edited(name, (ixs, swap, deposit) => {
        expect(Buffer.from(ixs[deposit].data).readBigUInt64LE(8)).toBe(floor(Buffer.from(ixs[swap].data)));
      });
    }
  });

  it("counts what the swap sells toward the swap's amount", () => {
    for (const name of SWAPPED) {
      const over = (extra: bigint) =>
        edited(name, (ixs, swap) => write(ixs[swap], (d) => d.writeBigUInt64LE(BigInt(fixture(name).intent.inputAmount) + extra, 8)));
      // Selling SOL, the budget also holds 0.02 SOL of account rent.
      const f = over(20_000_001n);
      refuses(f.execution, f.intent, /more (SOL than the swap and its account rent|of the token than the swap's amount)/);
      if (name.startsWith("-2 sol")) continue;
      const one = edited(name, (ixs, swap) => write(ixs[swap], (d) => d.writeBigUInt64LE(d.readBigUInt64LE(8) + 1n, 8)));
      refuses(one.execution, one.intent, /more of the token than the swap's amount/);
    }
  });

  it("refuses a deposit its swap isn't sure to pay: elsewhere, for less, after it, or not Jupiter's plain swap", () => {
    const cases: [string, (ixs: MessageCompiledInstruction[], swap: number, deposit: number, m: MessageV0) => void][] = [
      ["the swap pays another account", (ixs, s) => (ixs[s].accountKeyIndexes[2] = ixs[s].accountKeyIndexes[1])],
      ["route_v2's override set", (ixs, s) => (ixs[s].accountKeyIndexes[7] = ixs[s].accountKeyIndexes[2])],
      ["one unit over the floor", (ixs, _, d) => write(ixs[d], (b) => b.writeBigUInt64LE(b.readBigUInt64LE(8) + 1n, 8))],
      ["a looser slippage", (ixs, s) => write(ixs[s], (b) => b.writeUInt16LE(b.readUInt16LE(24) + 1, 24))],
      ["Jupiter's platform fee", (ixs, s) => write(ixs[s], (b) => b.writeUInt16LE(1, 26))],
      ["Jupiter's positive-slippage fee", (ixs, s) => write(ixs[s], (b) => b.writeUInt16LE(1, 28))],
      ["another Jupiter call", (ixs, s) => write(ixs[s], (b) => b.fill(0, 0, 8))],
      ["another Jupiter call between", (ixs, s, d) => ixs.splice(d, 0, { ...ixs[s], data: Buffer.alloc(8) })],
      ["another venue's call between", (ixs, _, d, m) => ixs.splice(d, 0, venueCall(ixs, m))],
      ["the swap after the deposit", (ixs, s, d) => ixs.splice(d, 0, ...ixs.splice(s, 1))],
      ["two deposits off one swap", (ixs, _, d) => ixs.splice(d + 1, 0, { ...ixs[d] })],
      ["a named mint that isn't the vault's", (ixs, s) => (ixs[s].accountKeyIndexes[4] = ixs[s].accountKeyIndexes[0])],
      ["a swap signed by someone else", (ixs, s, d) => (ixs[s].accountKeyIndexes[0] = ixs[d].accountKeyIndexes[7])],
      ["a swap selling from another account", (ixs, s, d) => (ixs[s].accountKeyIndexes[1] = ixs[d].accountKeyIndexes[7])],
    ];
    for (const name of SWAPPED) {
      for (const [why, edit] of cases) {
        const f = edited(name, edit);
        expect(() => checkExecution(f.execution, f.intent), `${name}: ${why}`).toThrow(SWAP_PAID);
      }
      // The same venue call before the swap is no matter.
      const earlier = edited(name, (ixs, s, _, m) => ixs.splice(s, 0, venueCall(ixs, m)));
      expect(() => checkExecution(earlier.execution, earlier.intent)).not.toThrow();
      // A deposit from any other account, and into a vault RAVN doesn't list, are refused as before.
      const other = edited(name, (ixs, _, d) => (ixs[d].accountKeyIndexes[6] = ixs[d].accountKeyIndexes[7]));
      refuses(other.execution, other.intent, /Kamino vault call takes from an account other than the user's own/);
      const unlisted = edited(name, (_, __, ___, m) => (m.addressTableLookups[0].accountKey = new PublicKey(OTHER)));
      refuses(unlisted.execution, unlisted.intent, /Kamino vault call is into a vault RAVN doesn't list/);
    }
  });

  it("reads shared_accounts_route_v2 too: the user at 1, the account it pays at 5, its amounts a byte later", () => {
    // RAVN's route_v2, rewritten as Jupiter's shared-accounts swap (its accounts and arguments moved, its route unchanged).
    const shared = (name: string, change: (ixs: MessageCompiledInstruction[], s: number, args: Buffer) => void = () => {}) =>
      edited(name, (ixs, s) => {
        const r = ixs[s].accountKeyIndexes;
        ixs[s].accountKeyIndexes = [r[9], r[0], r[1], r[8], r[8], r[2], r[3], r[4], r[5], r[6], r[8], r[9], ...r.slice(10)];
        const d = Buffer.concat([Buffer.from("d19853937cfed8e9", "hex"), Buffer.from([0]), Buffer.from(ixs[s].data).subarray(8)]);
        change(ixs, s, d);
        ixs[s].data = d;
      });
    for (const name of SWAPPED) {
      const f = shared(name);
      expect(() => checkExecution(f.execution, f.intent)).not.toThrow();
      for (const change of [
        (ixs: MessageCompiledInstruction[], s: number) => (ixs[s].accountKeyIndexes[5] = ixs[s].accountKeyIndexes[2]),
        (ixs: MessageCompiledInstruction[], s: number) => (ixs[s].accountKeyIndexes[1] = ixs[s].accountKeyIndexes[5]),
        (_: MessageCompiledInstruction[], __: number, d: Buffer) => d.writeUInt16LE(d.readUInt16LE(25) + 1, 25),
        (_: MessageCompiledInstruction[], __: number, d: Buffer) => d.writeUInt16LE(1, 27),
        (_: MessageCompiledInstruction[], __: number, d: Buffer) => d.writeUInt16LE(1, 29),
        (ixs: MessageCompiledInstruction[], s: number) => (ixs[s].accountKeyIndexes[7] = ixs[s].accountKeyIndexes[1]),
      ]) {
        const bad = shared(name, change);
        refuses(bad.execution, bad.intent, SWAP_PAID);
      }
    }
  });
});

describe("checkExecution: RAVN's guard after a Kamino withdraw, the user's vault-token account sent to itself", () => {
  // The withdraw pays what the vault has; the guard, a TransferChecked of what the account held plus what the swap sells,
  // fails if it paid short (the token program checks the balance before a transfer to itself returns).
  const GUARDED = [
    "-2 kv-alusdc->jup kamino (the withdraw, then jupiter's swap)",
    "-2 kv-stkusdc->sol kamino (the withdraw, then jupiter's swap, with a fee)",
    "-2 kv-alsol->usdc kamino (the withdraw, then jupiter's swap)",
    "-2 kv-alsol->bonk kamino (the withdraw, then jupiter's swap, with a fee)",
    "-2 kv-stkusdc->bonk kamino (the withdraw, then jupiter's swap)",
    // Kamino's `withdraw` drawing on the vault's lending markets past its idle cash (its reserve accounts after account 11).
    "-2 kv-alusdc->sol kamino (a withdraw drawing on its lending markets, then jupiter's swap)",
    "-2 kv-stkusdc->sol kamino (a withdraw drawing on its lending markets, then jupiter's swap, with a fee)",
  ];
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const KVAULT = "KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd";
  type Ix = MessageCompiledInstruction;
  // A fixture with its guard edited (`guard`, the withdraw's place `w`), written back by web3.js.
  const guarded = (name: string, edit: (guard: Ix, ixs: Ix[], w: number) => void) => {
    const f = fixture(name);
    const t = (f.execution as { transaction: { serialized: string } }).transaction;
    const tx = VersionedTransaction.deserialize(Buffer.from(t.serialized, "base64"));
    const { compiledInstructions: ixs, staticAccountKeys: keys } = tx.message;
    const program = (ix: Ix) => keys[ix.programIdIndex].toBase58();
    const guard = ixs.filter((ix) => program(ix) === TOKEN && ix.data[0] === 12 && ix.accountKeyIndexes[0] === ix.accountKeyIndexes[2]);
    expect(guard.length).toBe(1);
    edit(guard[0], ixs, ixs.findIndex((ix) => program(ix) === KVAULT));
    t.serialized = Buffer.from(tx.serialize()).toString("base64");
    return f;
  };

  it("refuses one that moves anything, or isn't on the user's own account for a listed vault's token", () => {
    for (const name of GUARDED) {
      const other = /moves a token other than the one being swapped/;
      for (const [why, edit, refusal] of [
        // The withdraw's account 7 is the user's share account, 2 the vault's global config: neither is the guard's.
        ["sent to another of the user's accounts", (g, ixs, w) => (g.accountKeyIndexes[2] = ixs[w].accountKeyIndexes[7]), other],
        ["sent to someone else's", (g, ixs, w) => (g.accountKeyIndexes[2] = ixs[w].accountKeyIndexes[2]), other],
        ["a named mint that isn't the vault's", (g, ixs, w) => (g.accountKeyIndexes[1] = ixs[w].accountKeyIndexes[0]), other],
        [
          "a plain Transfer to itself",
          (g) => {
            g.accountKeyIndexes = [g.accountKeyIndexes[0], g.accountKeyIndexes[0], g.accountKeyIndexes[3]];
            g.data = Buffer.concat([Buffer.from([3]), Buffer.from(g.data).subarray(1, 9)]);
          },
          other,
        ],
        // The user's share account (the input's) sent to itself counts like any transfer of the input.
        [
          "the input's account sent to itself",
          (g, ixs, w) => (g.accountKeyIndexes[0] = g.accountKeyIndexes[2] = ixs[w].accountKeyIndexes[7]),
          /more of the token than the swap's amount/,
        ],
      ] as [string, (g: Ix, ixs: Ix[], w: number) => void, RegExp][]) {
        const f = guarded(name, edit);
        expect(() => checkExecution(f.execution, f.intent), `${name}: ${why}`).toThrow(refusal);
      }
    }
  });
});

// ---- Bitcoin: a minimal PSBT, built here ---------------------------------------------------

const BTC_USER = "bc1qj2qrg8qrpnpw70cd99z90j6h0pzhscgmt0c78g";
const BTC_DEPOSIT = "bc1qjzfhpj264xxnyx922l0mjt5wvhqw9xm3yyecrz";
const BTC_FEE = "bc1qe8px5j4l6sexjzgs7a4khwt9tmhrzfgf3nuzsa";
// P2WPKH script of a bc1q address, decoded with the SDK's own rules' expectations in mind.
function p2wpkh(address: string): number[] {
  const CH = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const data = [...address.slice(address.lastIndexOf("1") + 1, -6)].map((c) => CH.indexOf(c)).slice(1);
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const d of data) {
    acc = ((acc << 5) | d) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return [0, 20, ...out];
}
function psbt(inputs: { value: bigint; owner: string; extra?: number[] }[], outputs: { value: bigint; to: string }[]): string {
  const varint = (n: number) => [n];
  const tx = [2, 0, 0, 0, ...varint(inputs.length)];
  inputs.forEach((_, i) => tx.push(...new Array(32).fill(i + 1), 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff));
  tx.push(...varint(outputs.length));
  for (const o of outputs) tx.push(...le(o.value, 8), ...varint(p2wpkh(o.to).length), ...p2wpkh(o.to));
  tx.push(0, 0, 0, 0);
  const bytes = [0x70, 0x73, 0x62, 0x74, 0xff, 1, 0, ...varint(tx.length), ...tx, 0];
  for (const i of inputs) {
    const utxo = [...le(i.value, 8), ...varint(22), ...p2wpkh(i.owner)];
    bytes.push(1, 1, ...varint(utxo.length), ...utxo, ...(i.extra ?? []), 0);
  }
  for (let k = 0; k < outputs.length; k++) bytes.push(0);
  return Buffer.from(bytes).toString("base64");
}

// Layerswap from Bitcoin: its PSBT pays Layerswap's pinned Taproot wallet with the swap's memo beside it.
describe("checkExecution: Layerswap's Bitcoin PSBT (TRANSACTION, posted back through RAVN)", () => {
  const LAYERSWAP = [0x51, 0x20, ...Buffer.from("f9ba507bc8114718a0e16d70a22059162f24a7996ac4d1db1f26330c91c761de", "hex")];
  const memo = (text: string) => [0x6a, text.length, ...Buffer.from(text)];
  // psbt() with raw output scripts: Taproot and OP_RETURN outputs are not p2wpkh.
  const raw = (outs: { value: bigint; script: number[] }[], owner = BTC_USER) => {
    const tx = [2, 0, 0, 0, 1, ...new Array(32).fill(1), 0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, outs.length];
    for (const o of outs) tx.push(...le(o.value, 8), o.script.length, ...o.script);
    tx.push(0, 0, 0, 0);
    const utxo = [...le(600_000n, 8), 22, ...p2wpkh(owner)];
    const bytes = [0x70, 0x73, 0x62, 0x74, 0xff, 1, 0, ...(tx.length < 0xfd ? [tx.length] : [0xfd, tx.length & 0xff, tx.length >> 8]), ...tx, 0, 1, 1, utxo.length, ...utxo, 0, ...outs.map(() => 0)];
    return Buffer.from(bytes).toString("base64");
  };
  const intent: SwapIntent = { inputChainId: -1, inputToken: "native", inputAmount: "200000", userAddress: BTC_USER };
  const tx = (b64: string, over: Record<string, unknown> = {}): ExecutionDTO =>
    ({ executionType: "TRANSACTION", quoteToken: "qt", statusRef: "swap", transaction: { chainId: -1, psbt: b64 }, submit: { url: "/api/v1/submit-transaction" }, ...over }) as ExecutionDTO;
  // 199,600 to Layerswap and 400 to RAVN: the 200,000 quoted.
  const good = [
    { value: 199_600n, script: LAYERSWAP },
    { value: 0n, script: memo("184e439;") },
    { value: 400n, script: p2wpkh(BTC_FEE) },
    { value: 399_000n, script: p2wpkh(BTC_USER) },
  ];

  it("accepts the payment to Layerswap, its memo, RAVN's fee and change", () => {
    expect(() => checkExecution(tx(raw(good)), intent)).not.toThrow();
    // RAVN takes no fee on it: the payment alone is the amount.
    expect(() => checkExecution(tx(raw([{ value: 200_000n, script: LAYERSWAP }, good[1], { value: 399_400n, script: p2wpkh(BTC_USER) }])), intent)).not.toThrow();
  });

  it("refuses another wallet, a second or missing or odd memo, a paid memo, other amounts, and a shape RAVN wouldn't send", () => {
    const swap = (i: number, o: { value: bigint; script: number[] }) => good.map((g, k) => (k === i ? o : g));
    refuses(tx(raw(swap(0, { value: 199_600n, script: p2wpkh(BTC_DEPOSIT) }))), intent, /neither Layerswap/);
    refuses(tx(raw([...good, { value: 0n, script: memo("1;") }].map((o, k) => (k === 3 ? { ...o, value: 399_000n } : o)))), intent, /one payment to Layerswap with its memo/);
    refuses(tx(raw(good.filter((_, k) => k !== 1))), intent, /one payment to Layerswap with its memo/);
    refuses(tx(raw(swap(1, { value: 0n, script: memo("hello;") }))), intent, /other than a Layerswap memo/);
    refuses(tx(raw(swap(1, { value: 1n, script: memo("184e439;") }))), intent, /other than a Layerswap memo/);
    refuses(tx(raw(swap(0, { value: 199_599n, script: LAYERSWAP }))), intent, /exactly the swap's amount/);
    refuses(tx(raw(swap(2, { value: 2_401n, script: p2wpkh(BTC_FEE) }))), intent, /more than the fee/);
    refuses(tx(raw(good, "bc1qhne88dzltx85lhvc56888hslfxntrjxdrvh3y8")), intent, /aren't the sender's/);
    refuses(tx(raw(good), { submit: undefined }), intent, /without RAVN sending it/);
    refuses(tx(raw(good), { fee: { amount: "400", address: BTC_FEE, chainId: -1 } }), intent, /separate fee/);
    refuses(tx(raw(good), { transaction: { chainId: -2, psbt: raw(good) } }), intent, /chain/);
  });

  it("accepts the PSBT RAVN's own builder makes (199,000 to Layerswap, its memo, 1,000 to RAVN, change), and nothing else", () => {
    // ravn-mvp's prepareBtcSend with Layerswap's memo for sequence 25486393, built 2026-11-19.
    const built =
      "cHNidP8BAK8CAAAAAaqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqAQAAAAD/////BFgJAwAAAAAAIlEg+bpQe8gRRxig4W1woiBZFi8kp5lqxNHbHyYzDJHHYd4AAAAAAAAAAApqCDE4NGU0Mzk76AMAAAAAAAAWABTJwmpKv9QyaQkQ92truWVe7jElCYsWBgAAAAAAFgAUkoA0HAMMwu8/DSlEV8tXeEV4YRsAAAAAAAEBH8AnCQAAAAAAFgAUkoA0HAMMwu8/DSlEV8tXeEV4YRsAAAAAAA==";
    expect(() => checkExecution(tx(built), intent)).not.toThrow();
    refuses(tx(built), { ...intent, inputAmount: "200001" }, /exactly the swap's amount/);
    refuses(tx(built), { ...intent, userAddress: BTC_FEE }, /neither Layerswap|aren't the sender's/);
  });

  it("takes a newer Layerswap wallet only from allowContracts", () => {
    const moved = good.map((o, k) => (k === 0 ? { ...o, script: p2wpkh(BTC_DEPOSIT) } : o));
    refuses(tx(raw(moved)), intent, /neither Layerswap/);
    expect(() => checkExecution(tx(raw(moved)), intent, { allowContracts: { [-1]: [BTC_DEPOSIT] } })).not.toThrow();
  });
});

describe("checkExecution: Lightning invoices", () => {
  // BOLT 11's own example invoice: 2500u, 250,000 sats.
  const SPEC =
    "lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp";
  const synth = (hrp: string) => `${hrp}1p${"q".repeat(300)}`;
  const intent: SwapIntent = { inputChainId: -3, inputToken: "native", inputAmount: "250000", userAddress: "payer@getalby.com" };
  const deposit = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): ExecutionDTO =>
    ({
      executionType: "DEPOSIT",
      quoteToken: "qt",
      statusRef: "breez:q_1:1794992346:8453:0x03508bb71268bba25ecacc8f620e01866650532c:rt",
      deposit: { address: SPEC, amount: "250000", chainId: -3, ...over },
      ...extra,
    }) as ExecutionDTO;

  it("accepts an invoice for the swap's sats, or under them, whatever its case", () => {
    expect(() => checkExecution(deposit(), intent)).not.toThrow();
    // RAVN sizes Breez's invoice up to a sat under the quote.
    expect(() => checkExecution(deposit(), { ...intent, inputAmount: "250001" })).not.toThrow();
    expect(() => checkExecution(deposit({ address: SPEC.toUpperCase() }), intent)).not.toThrow();
    for (const [hrp, sats] of [["lnbc200u", "20000"], ["lnbc312460n", "31246"], ["lnbc25m", "2500000"], ["lnbc2", "200000000"], ["lnbc2500000p", "250"]]) {
      expect(() => checkExecution(deposit({ address: synth(hrp), amount: sats }), { ...intent, inputAmount: sats })).not.toThrow();
    }
  });

  it("refuses another network, no amount, a sub-sat amount, or an amount other than the deposit's", () => {
    for (const address of [synth("lntb2500u"), synth("lntbs2500u"), synth("lnbcrt2500u"), synth("lnbc"), synth("lnbc1500p"), synth("lnbc1n"), "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", `${SPEC}b`]) {
      refuses(deposit({ address }), intent, /isn't a mainnet Lightning invoice with an amount/);
    }
    // An invoice for 0, which a wallet may read as one whose amount the payer chooses.
    for (const hrp of ["lnbc0u", "lnbc0p", "lnbc0"]) {
      refuses(deposit({ address: synth(hrp), amount: "0" }), intent, /isn't a mainnet Lightning invoice with an amount/);
    }
    refuses(deposit({ amount: "249999" }), intent, /different amount than the deposit states/);
    refuses(deposit(), { ...intent, inputAmount: "249999" }, /more than the swap's amount/);
  });

  it("refuses anything beside the invoice, another chain, and anything but a deposit", () => {
    refuses(deposit({}, { fee: { amount: "100", address: "x", chainId: -3 } }), intent, /besides the Lightning invoice/);
    refuses(deposit({}, { calls: [{ to: "0x0000000000000000000000000000000000000001", data: "0x", chainId: -3 }] }), intent, /besides the Lightning invoice/);
    refuses(deposit({ psbt: "cHNidP8=" }), intent, /besides the Lightning invoice/);
    refuses(deposit({ chainId: undefined }), intent, /names no chain/);
    refuses(deposit({ chainId: -1 }), intent, /is for chain -1/);
    refuses({ executionType: "TRANSACTION", quoteToken: "qt", statusRef: "x", transaction: { chainId: -3 } } as unknown as ExecutionDTO, intent, /Only a Lightning invoice/);
    refuses(deposit(), { ...intent, inputToken: "BTC" }, /isn't an address/);
  });
});

describe("checkExecution: Bitcoin PSBTs", () => {
  const intent: SwapIntent = { inputChainId: -1, inputToken: "native", inputAmount: "200000", userAddress: BTC_USER };
  const deposit = (b64: string): ExecutionDTO => ({
    executionType: "DEPOSIT",
    quoteToken: "qt",
    statusRef: BTC_DEPOSIT,
    deposit: { address: BTC_DEPOSIT, amount: "199000", chainId: -1, psbt: b64 },
    fee: { amount: "1000", address: BTC_FEE, chainId: -1 },
  });
  const ins = [{ value: 600_000n, owner: BTC_USER }];
  const good = [
    { value: 199_000n, to: BTC_DEPOSIT },
    { value: 1_000n, to: BTC_FEE },
    { value: 399_000n, to: BTC_USER },
  ];

  it("accepts the deposit, RAVN's fee and change back to the sender", () => {
    expect(() => checkExecution(deposit(psbt(ins, good)), intent)).not.toThrow();
  });

  it("refuses an output to anyone else, a short deposit, change elsewhere, someone else's coins, or an absurd network fee", () => {
    refuses(deposit(psbt(ins, [...good.slice(0, 2), { value: 399_000n, to: "bc1qhne88dzltx85lhvc56888hslfxntrjxdrvh3y8" }])), intent, /neither the deposit/);
    refuses(deposit(psbt(ins, [{ value: 1n, to: BTC_DEPOSIT }, ...good.slice(1)])), intent, /exactly its amount/);
    refuses(deposit(psbt([{ value: 600_000n, owner: "bc1qhne88dzltx85lhvc56888hslfxntrjxdrvh3y8" }], good)), intent, /aren't the sender's/);
    refuses(deposit(psbt([{ value: 5_000_000n, owner: BTC_USER }], good)), intent, /absurdly high/);
  });

  it("checks the real PSBT RAVN built", () => {
    const real = FIXTURES.find((f) => f.name === "-1 psbt private btc->base near_intents")!;
    expect(() => checkExecution(real.execution, real.intent)).not.toThrow();
    expect(() => checkExecution(real.execution, { ...real.intent, userAddress: BTC_DEPOSIT })).toThrow(UnsafeExecutionError);
  });
});

// ---- RavnClient: every execute() is checked ------------------------------------------------

describe("RavnClient.execute runs the check", () => {
  const real = () => fixture("8453 token->native relay");
  const quote = (quoteToken: string, alternatives: string[] = []) => ({ quoteToken, alternatives: alternatives.map((t) => ({ quoteToken: t })) });
  const api = (answers: Record<string, unknown>) => {
    const fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(url).pathname.split("/").pop()!;
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ data: answers[path] }) };
    });
    return fetchImpl as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  };

  it("checks an execution against the quote this client fetched, alternatives included", async () => {
    const { execution, intent } = real();
    const fetchImpl = api({ quote: quote("q1", ["alt"]), execute: execution });
    const client = new RavnClient({ fetch: fetchImpl });
    await client.getQuote({ ...intent, outputChainId: 8453, outputToken: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" });
    await expect(client.execute({ quoteToken: "q1" })).resolves.toEqual(execution);
    await expect(client.execute({ quoteToken: "alt" })).resolves.toEqual(execution);
  });

  it("refuses a tampered answer: nothing to hand to a wallet", async () => {
    const { execution, intent } = real();
    (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).transaction.to = ATTACKER;
    const client = new RavnClient({ fetch: api({ quote: quote("q1"), execute: execution }) });
    await client.getQuote({ ...intent, outputChainId: 8453, outputToken: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" });
    await expect(client.execute({ quoteToken: "q1" })).rejects.toThrow(UnsafeExecutionError);
  });

  it("refuses a quoteToken it didn't fetch before calling the API, and checks it when given the intent", async () => {
    const { execution, intent } = real();
    const fetchImpl = api({ execute: execution });
    const client = new RavnClient({ fetch: fetchImpl });
    await expect(client.execute({ quoteToken: "elsewhere" })).rejects.toThrow(/didn't fetch it/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(client.execute({ quoteToken: "elsewhere" }, { intent })).resolves.toEqual(execution);
    await expect(client.execute({ quoteToken: "elsewhere" }, { intent: { ...intent, inputAmount: "1" } })).rejects.toThrow(UnsafeExecutionError);
  });

  it("guard: false passes answers through unchecked", async () => {
    const { execution } = real();
    (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).transaction.to = ATTACKER;
    const client = new RavnClient({ fetch: api({ execute: execution }), guard: false });
    await expect(client.execute({ quoteToken: "anything" })).resolves.toEqual(execution);
  });

  it("allowContracts admits a venue's new contract", async () => {
    const { execution, intent } = fixture("8453 native->token relay");
    (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).transaction.to = ATTACKER;
    (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).calls![0].to = ATTACKER;
    const client = new RavnClient({ fetch: api({ execute: execution }), guard: { allowContracts: { 8453: [ATTACKER] } } });
    await expect(client.execute({ quoteToken: "x" }, { intent })).resolves.toEqual(execution);
  });
});

// ---- What an independent review broke in the first version, each now refused ---------------

describe("checkExecution: hardened after review", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  type Dep = Extract<ExecutionDTO, { executionType: "DEPOSIT" }>;

  it("refuses a negative amount, which would make a deposit plus fee look smaller", () => {
    const { execution, intent } = fixture("8453 private token near_intents");
    const e = execution as Dep;
    e.deposit.amount = "9000000100000000";
    (e.fee as unknown as { amount: number }).amount = -9_000_000_000_000_000;
    delete e.fee!.transaction;
    e.calls = [{ ...e.calls![0], data: transfer(e.deposit.address, 9_000_000_100_000_000n) }];
    refuses(e, intent, /isn't a whole number/);
  });

  it("leaves a sandbox execution unchecked only when the quote asked for one", () => {
    const { execution, intent } = fixture("8453 token->native relay");
    const e = { ...execution, sandbox: true } as Tx;
    e.transaction.to = ATTACKER;
    refuses(e, intent, /marked this execution as a sandbox one/);
    expect(() => checkExecution(e, { ...intent, sandbox: true })).not.toThrow();
  });

  it("refuses a transaction or approval that names no chain", () => {
    const a = fixture("8453 native->token relay");
    delete (a.execution as Tx).transaction.chainId;
    refuses(a.execution, a.intent, /names no chain/);
    const b = fixture("8453 token->native relay");
    delete (b.execution as Tx).approval!.chainId;
    refuses(b.execution, b.intent, /names no chain/);
  });

  it("refuses approval fields that don't say what the calldata approves", () => {
    const a = fixture("8453 token->native relay");
    (a.execution as Tx).approval!.spender = ATTACKER;
    refuses(a.execution, a.intent, /spender isn't the one its calldata approves/);
    const b = fixture("8453 token->native relay");
    (b.execution as Tx).approval!.amount = MAX.toString();
    refuses(b.execution, b.intent, /amount isn't the one its calldata approves/);
    const c = fixture("8453 token->native relay");
    (c.execution as Tx).approval!.unlimitedRecommended = true;
    refuses(c.execution, c.intent, /unlimited approval is recommended/);
  });

  it("refuses RAVN's fee on top of approving the whole amount", () => {
    const { execution, intent } = fixture("8453 xchain token eco");
    const e = execution as Tx;
    e.approval!.data = approve("0xEC000769a73b70e16f361a442292500b3BCf4A85", BigInt(intent.inputAmount));
    e.approval!.amount = intent.inputAmount;
    e.calls![0].data = e.approval!.data;
    refuses(e, intent, /take more of the token than the swap's amount/);
  });

  it("refuses an order on a chain with no CoW, whatever it claims", () => {
    const { execution, intent } = fixture("8453 token->native cow");
    const e = execution as Extract<ExecutionDTO, { executionType: "SIGNATURE" }>;
    delete e.approval;
    e.typedData!.domain = { chainId: 10 };
    refuses(e, { ...intent, inputChainId: 10 }, /names no contract/);
  });

  it("refuses an intent naming a token by symbol, which it can't hold RAVN to", () => {
    const { execution, intent } = fixture("8453 token->native relay");
    refuses(execution, { ...intent, inputToken: "USDC" }, /isn't an address/);
  });

  it("holds a SOL sell to one budget for SOL and wrapped SOL", () => {
    const sol: SwapIntent = { ...SOL_INTENT, inputToken: "So11111111111111111111111111111111111111112", inputAmount: "500000000" };
    const wsol = associatedTokenAddress(USER, "So11111111111111111111111111111111111111112", TOKEN)!;
    const wrap = solTransfer(wsol, 500_000_000n);
    expect(() => checkExecution(solSwap(solanaTx([wrap, JUPITER])), sol)).not.toThrow();
    refuses(solSwap(solanaTx([solTransfer(OTHER, 500_000_000n), tokenIx(3, [wsol, OTHER, USER], 500_000_000n)])), sol, /more SOL than the swap/);
  });

  it("refuses paying RAVN more than its fee on Solana, and a durable nonce", () => {
    const ravnUsdc = associatedTokenAddress("4pQtttNDe8kdQjhJ22LA2Tqnen9smPjoJj7HM3X8ZNYf", USDC, TOKEN)!;
    const userUsdc = associatedTokenAddress(USER, USDC, TOKEN)!;
    refuses(solSwap(solanaTx([tokenIx(3, [userUsdc, ravnUsdc, USER], 2_000_000n)])), SOL_INTENT, /pays RAVN more than its fee/);
    refuses(solSwap(solanaTx([{ program: SYSTEM, accounts: [OTHER, SYSTEM, USER], data: [4, 0, 0, 0] }, JUPITER])), SOL_INTENT, /System call RAVN's swaps never make/);
  });

  it("refuses a PSBT asking for a signature that doesn't cover every output, or repeating a key", () => {
    const intent: SwapIntent = { inputChainId: -1, inputToken: "native", inputAmount: "200000", userAddress: BTC_USER };
    const deposit = (b64: string): ExecutionDTO => ({
      executionType: "DEPOSIT",
      quoteToken: "qt",
      statusRef: BTC_DEPOSIT,
      deposit: { address: BTC_DEPOSIT, amount: "199000", chainId: -1, psbt: b64 },
      fee: { amount: "1000", address: BTC_FEE, chainId: -1 },
    });
    const outs = [
      { value: 199_000n, to: BTC_DEPOSIT },
      { value: 1_000n, to: BTC_FEE },
      { value: 399_000n, to: BTC_USER },
    ];
    const sighash = (t: number) => [1, 3, 4, t, 0, 0, 0];
    expect(() => checkExecution(deposit(psbt([{ value: 600_000n, owner: BTC_USER, extra: sighash(1) }], outs)), intent)).not.toThrow();
    refuses(deposit(psbt([{ value: 600_000n, owner: BTC_USER, extra: sighash(2) }], outs)), intent, /doesn't cover every output/);
    refuses(deposit(psbt([{ value: 600_000n, owner: BTC_USER, extra: [...sighash(1), ...sighash(1)] }], outs)), intent, /repeats a key/);
  });
});

describe("RavnClient: a quoteToken RAVN returns for two requests", () => {
  it("can't be executed against either", async () => {
    const { execution, intent } = fixture("8453 token->native relay");
    const answers = [{ quoteToken: "T", alternatives: [] }, { quoteToken: "other", alternatives: [{ quoteToken: "T" }] }];
    const fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(url).pathname.split("/").pop()!;
      const data = path === "quote" ? answers.shift() : execution;
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ data }) };
    });
    const client = new RavnClient({ fetch: fetchImpl as unknown as typeof fetch });
    const base = { ...intent, outputChainId: 8453, outputToken: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" };
    await client.getQuote(base);
    await client.getQuote({ ...base, inputAmount: "1" });
    await expect(client.execute({ quoteToken: "T" })).rejects.toThrow(/two different quote requests/);
  });
});

describe("hardened after the second review", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;

  it("refuses an approval for a contract the swap doesn't call", () => {
    const { execution, intent } = fixture("8453 token->native relay");
    const e = execution as Tx;
    e.approval!.data = approve("0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", 100_000_000n);
    e.approval!.spender = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
    e.calls![0].data = e.approval!.data;
    refuses(e, intent, /contract the swap doesn't call/);
  });

  it("refuses a chain id given as a string", () => {
    const { execution, intent } = fixture("8453 native->token relay");
    (execution as Tx).transaction.chainId = "8453" as unknown as number;
    refuses(execution, intent, /gives its chain as string, not a number/);
  });

  it("refuses a PSBT signature-type entry with a longer key", () => {
    const intent: SwapIntent = { inputChainId: -1, inputToken: "native", inputAmount: "200000", userAddress: BTC_USER };
    const outs = [
      { value: 200_000n, to: BTC_DEPOSIT },
      { value: 399_000n, to: BTC_USER },
    ];
    const b64 = psbt([{ value: 600_000n, owner: BTC_USER, extra: [2, 3, 0, 4, 2, 0, 0, 0] }], outs);
    refuses({ executionType: "DEPOSIT", quoteToken: "qt", statusRef: "r", deposit: { address: BTC_DEPOSIT, amount: "200000", chainId: -1, psbt: b64 } }, intent, /malformed signature-type/);
  });
});

describe("RavnClient: a flood of alternatives can't make it forget a quote", () => {
  it("still refuses a token it saw for another request after the memory is flushed", async () => {
    const { execution, intent } = fixture("8453 token->native relay");
    const junk = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ quoteToken: `${tag}${i}` }));
    const answers: unknown[] = [{ quoteToken: "T", alternatives: [] }];
    // Enough answers, each at the per-answer cap, to push T out of the intent memory.
    for (let k = 0; k < 20; k++) answers.push({ quoteToken: `q${k}`, alternatives: junk(1_001, `j${k}_`) });
    answers.push({ quoteToken: "again", alternatives: [{ quoteToken: "T" }] });
    const fetchImpl = vi.fn(async (url: string) => {
      const path = new URL(url).pathname.split("/").pop()!;
      const data = path === "quote" ? answers.shift() : execution;
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ data }) };
    });
    const client = new RavnClient({ fetch: fetchImpl as unknown as typeof fetch });
    const base = { ...intent, outputChainId: 8453, outputToken: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE" };
    await client.getQuote(base);
    for (let k = 0; k < 21; k++) await client.getQuote({ ...base, inputAmount: "1" });
    await expect(client.execute({ quoteToken: "T" })).rejects.toThrow(/two different quote requests/);
    // Past the per-answer cap a token isn't remembered at all, so it can't be executed unchecked.
    await expect(client.execute({ quoteToken: "j0_1000" })).rejects.toThrow(/didn't fetch it/);
  });
});

describe("checkExecution: Chainflip's vault swap", () => {
  const COIN = "1->bitcoin eth chainflip vault (Chainflip's own encoding)";
  const TOKEN = "1->bitcoin usdc chainflip vault (Chainflip's own encoding)";
  // The destination rides as the address text, so its own hex is what a tamper edits.
  const DEST_HEX = Buffer.from("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", "utf8").toString("hex");

  const edited = (name: string, edit: (data: string) => string, value?: string) => {
    const { execution, intent } = fixture(name);
    const tx = (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).transaction!;
    tx.data = edit(tx.data!);
    if (value !== undefined) tx.value = value;
    const calls = (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).calls;
    if (calls) calls[calls.length - 1] = { ...calls[calls.length - 1], data: tx.data!, value: tx.value ?? "0" };
    return { e: execution, intent };
  };

  const EVM_DEST = "1->42161 eth chainflip vault, evm destination (Chainflip's own encoding)";

  it("accepts an EVM destination, which rides as 20 raw bytes rather than text", () => {
    const { execution, intent } = fixture(EVM_DEST);
    expect(() => checkExecution(execution, intent)).not.toThrow();
    // And it is really the destination being read: flip its last byte.
    const t = edited(EVM_DEST, (d) => {
      const dest = intent.destinationAddress!.replace(/^0x/, "").toLowerCase();
      expect(d).toContain(dest);
      return d.replace(dest, `${dest.slice(0, -2)}ff`);
    });
    refuses(t.e, t.intent, /pays out to an address other than the swap's destination/);
  });

  it("accepts Chainflip's own encoding, coin and token alike", () => {
    for (const name of [COIN, TOKEN]) {
      const { execution, intent } = fixture(name);
      expect(() => checkExecution(execution, intent)).not.toThrow();
    }
  });

  it("refuses a payout to any address but the swap's destination, in every form it reads", () => {
    for (const name of [COIN, TOKEN]) {
      // Last character of the Bitcoin address: "4" → "5".
      const t = edited(name, (d) => d.replace(DEST_HEX, DEST_HEX.slice(0, -2) + "35"));
      refuses(t.e, t.intent, /pays out to an address other than the swap's destination/);
    }
    // A legacy Bitcoin address rides as its text: change its last character, "y" to "x".
    const p2sh = Buffer.from(fixture(P2SH).intent.destinationAddress!, "utf8").toString("hex");
    const legacy = edited(P2SH, (d) => {
      expect(d).toContain(p2sh);
      return d.replace(p2sh, `${p2sh.slice(0, -2)}78`);
    });
    refuses(legacy.e, legacy.intent, /pays out to an address other than the swap's destination/);

    // A Solana address rides as its 32 raw bytes: flip the last one.
    const decoded = base58Decode32(fixture(SOLANA).intent.destinationAddress!)!;
    const solana = Array.from(decoded, (b) => b.toString(16).padStart(2, "0")).join("");
    const flipped = edited(SOLANA, (d) => {
      expect(d).toContain(solana);
      return d.replace(solana, `${solana.slice(0, -2)}ff`);
    });
    refuses(flipped.e, flipped.intent, /pays out to an address other than the swap's destination/);
  });

  it("reads the destination, not the wallet that signs", () => {
    // A payout to someone other than the signer: mixing the two up would turn nothing else red.
    const { execution, intent } = fixture(PAYS_OTHER);
    expect(intent.destinationAddress).not.toBe(intent.userAddress);
    expect(() => checkExecution(execution, intent)).not.toThrow();
    const t = edited(PAYS_OTHER, (d) => d.replace(intent.destinationAddress!.replace(/^0x/, "").toLowerCase(), intent.userAddress.replace(/^0x/, "").toLowerCase()));
    refuses(t.e, t.intent, /pays out to an address other than the swap's destination/);
  });

  it("refuses sending more of the coin than the swap, or none", () => {
    const more = edited(COIN, (d) => d, "300000000000000001");
    refuses(more.e, more.intent, /sends more than the swap's amount/);
    const none = edited(COIN, (d) => d, "0");
    refuses(none.e, none.intent, /sends none of the coin being swapped/);
  });

  // The terms ride at the end of the call: version(1) | retry_duration(4) | refund_address(20) | min_price(32).
  // The signing wallet's address appears nowhere else in these two calls, so finding it finds the refund.
  const USER_HEX = "742d35cc6634c0532925a3b844bc9e7595f5be21";

  it("refuses a fee beside the swap: the commission in its terms is the fee", () => {
    const { execution, intent } = fixture(COIN);
    (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).fee = {
      address: FEE_WALLET,
      chainId: 1,
      amount: "1000000000000000",
    };
    refuses(execution, intent, /already carries RAVN's fee in its own terms/);
  });

  it("refuses a swap that refunds anyone but the wallet that signs", () => {
    for (const name of [COIN, TOKEN]) {
      const t = edited(name, (d) => {
        expect(d).toContain(USER_HEX);
        return d.replace(USER_HEX, ATTACKER.replace(/^0x/, ""));
      });
      refuses(t.e, t.intent, /refunds an address other than the wallet that signs/);
    }
  });

  it("refuses terms written in a layout it hasn't read", () => {
    const t = edited(COIN, (d) => {
      const at = d.indexOf(USER_HEX);
      return `${d.slice(0, at - 10)}02${d.slice(at - 8)}`;
    });
    refuses(t.e, t.intent, /terms aren't a version RAVN reads/);
  });

  const P2SH = "1->bitcoin eth chainflip vault, p2sh destination (Chainflip's own encoding)";
  const SOLANA = "1->solana eth chainflip vault (Chainflip's own encoding)";
  const PAYS_OTHER = "1->42161 eth chainflip vault, paying someone else (Chainflip's own encoding)";
  const BROKER = "e0574da819208eaf92f4800ca6073b74efb941b94b706f2b41726ac0ad51764f";

  // cfParameters is the call's last `bytes` argument, so rewriting it means rewriting its length word and
  // its padding too — a plain string splice would leave the ABI saying one thing and the bytes another.
  const withTerms = (name: string, rewrite: (terms: string) => string) =>
    edited(name, (d) => {
      const wordAt = (i: number) => d.slice(10 + 64 * i, 10 + 64 * (i + 1));
      const argument = d.slice(0, 10) === "0xdd687345" ? 3 : 5;
      const lengthWord = Number(BigInt(`0x${wordAt(argument)}`) / 32n);
      const at = 10 + 64 * lengthWord;
      const terms = rewrite(d.slice(at + 64, at + 64 + Number(BigInt(`0x${d.slice(at, at + 64)}`)) * 2));
      const padded = terms.padEnd(Math.ceil(terms.length / 64) * 64, "0");
      return d.slice(0, at) + (terms.length / 2).toString(16).padStart(64, "0") + padded;
    });

  it("accepts a swap from Arbitrum, through the other Vault", () => {
    const { execution, intent } = fixture("42161->bitcoin eth chainflip vault (Chainflip's own encoding)");
    expect(() => checkExecution(execution, intent)).not.toThrow();
    // The Vault is pinned per chain: Ethereum's is not Arbitrum's.
    const wrongChain = fixture("42161->bitcoin eth chainflip vault (Chainflip's own encoding)");
    const tx = (wrongChain.execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).transaction!;
    tx.to = "0xf5e10380213880111522dd0efd3dbb45b9f62bcc";
    (wrongChain.execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).calls![0].to = tx.to;
    refuses(wrongChain.execution, wrongChain.intent, /contract RAVN doesn't route through/);
  });

  it("accepts a legacy Bitcoin destination and a Solana one", () => {
    // base58 that fits 32 bytes isn't a Solana address: a P2SH address must still be read as text.
    for (const name of [P2SH, SOLANA]) {
      const { execution, intent } = fixture(name);
      expect(() => checkExecution(execution, intent)).not.toThrow();
    }
  });

  it("refuses a commission paid to a broker other than RAVN's", () => {
    for (const name of [COIN, TOKEN]) {
      const t = edited(name, (d) => {
        expect(d).toContain(BROKER);
        return d.replace(BROKER, `${"ba11".repeat(15)}dead`);
      });
      refuses(t.e, t.intent, /broker other than RAVN's/);
    }
  });

  it("refuses a commission over RAVN's own ceiling, broker's or an affiliate's", () => {
    // The two bytes after the broker account are its commission, little-endian: 101 bps.
    const over = edited(COIN, (d) => d.replace(`${BROKER}0500`, `${BROKER}6500`));
    refuses(over.e, over.intent, /commission is more than RAVN's fee may be/);
    // One affiliate taking 100 bps on top of the broker's 5: a one-entry vec (0x04) of {account u8, bps u8}.
    const affiliated = withTerms(COIN, (t) => `${t.slice(0, -2)}040164`);
    refuses(affiliated.e, affiliated.intent, /commission is more than RAVN's fee may be/);
    // And an affiliate list that promises entries the terms don't carry.
    const truncated = withTerms(COIN, (t) => `${t.slice(0, -2)}0401`);
    refuses(truncated.e, truncated.intent, /cut short before its affiliates/);
  });

  it("refuses a fee hidden between affiliate entries, and any trailing byte at all", () => {
    // Two entries whose second carries 255 bps. Striding as if an entry were three bytes would read the
    // first entry's fee together with the second's account id, and miss the 255 entirely.
    const hidden = withTerms(COIN, (t) => `${t.slice(0, -2)}08070000ff`);
    refuses(hidden.e, hidden.intent, /commission is more than RAVN's fee may be/);
    // And nothing may follow the fields: trailing bytes are what make that kind of misreading possible.
    const trailing = withTerms(COIN, (t) => `${t}0000`);
    refuses(trailing.e, trailing.intent, /carry more than their own fields/);
  });

  it("refuses an affiliate count written in a form it doesn't read", () => {
    for (const header of ["01", "02", "03", "fd"]) {
      const t = withTerms(COIN, (terms) => `${terms.slice(0, -2)}${header}`);
      refuses(t.e, t.intent, /affiliate list isn't one RAVN reads/);
    }
  });

  it("accepts terms that name no oracle slippage at all", () => {
    // The only field whose width moves the cursor: Some(u16) is three bytes, None is one.
    const { execution, intent } = fixture(COIN);
    const none = withTerms(COIN, (t) => `${t.slice(0, 116)}00${t.slice(122)}`);
    expect(() => checkExecution(none.e, none.intent)).not.toThrow();
    // ...and the fixture it is derived from really does carry Some, or this proves nothing.
    const tx = (execution as Extract<ExecutionDTO, { executionType: "TRANSACTION" }>).transaction!;
    expect(tx.data!.includes("016400")).toBe(true);
  });

  it("refuses the extras RAVN never asks for: a boost fee, instalments, a refund message", () => {
    // boostFee is the byte before the broker account; the two before it are the dca and oracle options.
    const boosted = edited(COIN, (d) => d.replace(`00${BROKER}`, `ff${BROKER}`));
    refuses(boosted.e, boosted.intent, /boost fee RAVN doesn't ask for/);
    const instalments = edited(COIN, (d) => d.replace(`0000${BROKER}`, `0100${BROKER}`));
    refuses(instalments.e, instalments.intent, /instalments RAVN doesn't ask for/);
    // refundCcmMetadata is the first byte after the 32-byte minPriceX128, which follows the refund address.
    const message = edited(COIN, (d) => {
      const at = d.indexOf(USER_HEX) + 40 + 64;
      return `${d.slice(0, at)}01${d.slice(at + 2)}`;
    });
    refuses(message.e, message.intent, /refund message RAVN doesn't ask for/);
  });

  it("refuses terms too short to hold a refund address", () => {
    const t = edited(COIN, (d) => {
      const at = d.indexOf(USER_HEX);
      const length = (5).toString(16).padStart(64, "0");
      return `${d.slice(0, at - 74)}${length}0105000000${"0".repeat(54)}`;
    });
    refuses(t.e, t.intent, /terms are cut short/);
  });

  it("refuses a token swap that takes more than the swap, or another token", () => {
    const setWord = (data: string, i: number, value: string) =>
      data.slice(0, 10 + 64 * i) + value.replace(/^0x/, "").toLowerCase().padStart(64, "0") + data.slice(10 + 64 * (i + 1));
    const more = edited(TOKEN, (d) => setWord(d, 4, (1000000001n).toString(16)));
    refuses(more.e, more.intent, /takes more than the swap's amount/);
    const other = edited(TOKEN, (d) => setWord(d, 3, ATTACKER));
    refuses(other.e, other.intent, /token other than the one being swapped/);
    const none = edited(TOKEN, (d) => setWord(d, 4, "0"));
    refuses(none.e, none.intent, /takes none of the token being swapped/);
  });

  it("refuses any other call to the Vault", () => {
    const t = edited(COIN, (d) => `0xdeadbeef${d.slice(10)}`);
    refuses(t.e, t.intent, /call to Chainflip isn't a vault swap/);
  });

  it("refuses the coin call on a token sell and the token call on a coin sell", () => {
    const coinOnToken = edited(TOKEN, (d) => `0xdd687345${d.slice(10)}`);
    refuses(coinOnToken.e, coinOnToken.intent, /vault swap of the coin was built for a token sell/);
    const tokenOnCoin = edited(COIN, (d) => `0x04fc7da0${d.slice(10)}`);
    refuses(tokenOnCoin.e, tokenOnCoin.intent, /vault swap of a token was built for a coin sell/);
  });

  it("refuses a destination whose bytes run past the end of the call", () => {
    const t = edited(COIN, (d) => d.slice(0, 10 + 64 * 4) + "f".repeat(64) + d.slice(10 + 64 * 5));
    refuses(t.e, t.intent, /runs past the end of the call/);
  });
});

describe("checkExecution: Circle's CCTP burn", () => {
  type Tx = Extract<ExecutionDTO, { executionType: "TRANSACTION" }>;
  // RAVN's two delivered canary burns (2026-11-20), as RAVN's CCTP venue builds them.
  const BURNS = JSON.parse(readFileSync(new URL("./guard-cctp.fixtures.json", import.meta.url), "utf8")) as Record<"evm" | "sol", { from: string; data: string }>;
  const MESSENGER = "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d";
  const POLYGON_USDC = "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359";
  const EVM_DEST = "0x7584014c7731ec9178fd007f200fc91692a73bae"; // the Relay deposit address it minted to
  const SOL_DEST = "9wCMkhXUzW291dNMHPAchvrYa8NP7F7vvF463sD1KcoF"; // owner of the USDC account it minted to
  const setWord = (data: string, i: number, value: string) => data.slice(0, 10 + 64 * i) + value + data.slice(10 + 64 * (i + 1));
  const build = (kind: "evm" | "sol", edit: (data: string) => string = (d) => d, intentEdit: Partial<SwapIntent> = {}) => {
    const amount = kind === "evm" ? 1_000_000n : 2_000_000n;
    const data = edit(BURNS[kind].data);
    const execution = {
      executionType: "TRANSACTION",
      quoteToken: "qt",
      approval: { to: POLYGON_USDC, data: `0x095ea7b3${word(MESSENGER)}${word(amount)}`, value: "0", chainId: 137, spender: MESSENGER, amount: amount.toString() },
      transaction: { to: MESSENGER, data, value: "0", chainId: 137 },
    } as unknown as Tx;
    const intent: SwapIntent = {
      inputChainId: 137,
      inputToken: POLYGON_USDC,
      inputAmount: amount.toString(),
      userAddress: BURNS[kind].from,
      destinationAddress: kind === "evm" ? EVM_DEST : SOL_DEST,
      outputChainId: kind === "evm" ? 8453 : -2,
      ...intentEdit,
    };
    return { e: execution, intent };
  };

  it("passes both delivered canary burns, and knows TokenMessengerV2 only on the five source chains", () => {
    for (const kind of ["evm", "sol"] as const) {
      const { e, intent } = build(kind);
      expect(() => checkExecution(e, intent)).not.toThrow();
    }
    const chains = Object.keys(KNOWN_CONTRACTS).filter((c) => KNOWN_CONTRACTS[Number(c)].includes(MESSENGER));
    expect(chains.sort()).toEqual(["137", "143", "43114", "57073", "999"]);
  });

  it("from Ink (sdk 0.4.37): only a fast burn (finality 1000) passes, and a fast burn from anywhere else is refused", () => {
    const INK_USDC = "0x2d270e6886d130d724215a266106e6832161eaed";
    const fromInk = (finality: bigint) => {
      const t = build("evm", (d) => setWord(setWord(d, 3, word(INK_USDC)), 6, word(finality)), { inputChainId: 57073, inputToken: INK_USDC });
      t.e.transaction.chainId = 57073;
      t.e.approval = { ...t.e.approval!, to: INK_USDC, chainId: 57073 };
      return t;
    };
    let t = fromInk(1000n);
    expect(() => checkExecution(t.e, t.intent)).not.toThrow();
    t = fromInk(2000n);
    refuses(t.e, t.intent, /isn't a fast transfer/);
    t = fromInk(0n);
    refuses(t.e, t.intent, /isn't a fast transfer/);
    // Fee limit: 5 USDC plus 3 bp of the amount from Ink (a $100k fast burn: 2 bp = 20 USDC + delivery), never more.
    const big = (maxFee: bigint) => {
      const amount = 100_000_000_000n;
      const r = build("evm", (d) => setWord(setWord(setWord(setWord(d, 3, word(INK_USDC)), 6, word(1000n)), 0, word(amount)), 5, word(maxFee)), { inputChainId: 57073, inputToken: INK_USDC, inputAmount: amount.toString() });
      r.e.transaction.chainId = 57073;
      r.e.approval = { ...r.e.approval!, to: INK_USDC, chainId: 57073, data: `0x095ea7b3${word(MESSENGER)}${word(amount)}`, amount: amount.toString() };
      return r;
    };
    t = big(35_000_000n); // 5 + 30
    expect(() => checkExecution(t.e, t.intent)).not.toThrow();
    t = big(35_000_001n);
    refuses(t.e, t.intent, /lets Circle keep too much/);
    // Standard burns keep 5 USDC: 5.000001 from Polygon is refused.
    t = build("evm", (d) => setWord(setWord(setWord(d, 0, word(100_000_000_000n)), 5, word(5_000_001n)), 6, word(2000n)), { inputAmount: "100000000000" });
    t.e.approval = { ...t.e.approval!, data: `0x095ea7b3${word(MESSENGER)}${word(100_000_000_000n)}`, amount: "100000000000" };
    refuses(t.e, t.intent, /lets Circle keep too much/);
    // A fast burn from Polygon (where RAVN burns standard) is refused.
    t = build("evm", (d) => setWord(d, 6, word(1000n)));
    refuses(t.e, t.intent, /isn't a standard transfer/);
  });

  it("refuses it from a chain RAVN's venue doesn't burn on", () => {
    const { e, intent } = build("evm");
    e.transaction.chainId = 8453;
    e.approval!.chainId = 8453;
    refuses(e, { ...intent, inputChainId: 8453, inputToken: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }, /contract RAVN doesn't route through|token other than/);
  });

  it("holds the burn to the swap's token and amount", () => {
    let t = build("evm", (d) => setWord(d, 0, word(1_000_001n)));
    refuses(t.e, t.intent, /burn takes more than the swap's amount/);
    t = build("evm", (d) => setWord(d, 0, word(0n)));
    refuses(t.e, t.intent, /burn takes more than the swap's amount/);
    t = build("evm", (d) => setWord(d, 3, word(ATTACKER)));
    refuses(t.e, t.intent, /token other than the one being swapped/);
  });

  it("holds it to the swap's destination chain, and refuses without one", () => {
    let t = build("evm", (d) => setWord(d, 1, word(3n)));
    refuses(t.e, t.intent, /delivers to a chain other than the swap's/);
    t = build("evm", undefined, { outputChainId: undefined });
    refuses(t.e, t.intent, /without the swap's output chain/);
    t = build("evm", undefined, { outputChainId: 137 });
    refuses(t.e, t.intent, /isn't one a CCTP burn delivers to/);
    t = build("evm", undefined, { outputChainId: 56 });
    refuses(t.e, t.intent, /isn't one a CCTP burn delivers to/);
  });

  it("into Ink (domain 21, sdk 0.4.36): the burn passes when it names Ink, and is refused when it names another chain", () => {
    // The canary burn re-pointed at Ink: domain word 21, the swap quoted for Ink.
    let t = build("evm", (d) => setWord(d, 1, word(21n)), { outputChainId: 57073 });
    expect(() => checkExecution(t.e, t.intent)).not.toThrow();
    // The swap quoted Ink, the burn delivers to Base (6): refused, and the reverse.
    t = build("evm", undefined, { outputChainId: 57073 });
    refuses(t.e, t.intent, /delivers to a chain other than the swap's/);
    t = build("evm", (d) => setWord(d, 1, word(21n)));
    refuses(t.e, t.intent, /delivers to a chain other than the swap's/);
  });

  it("refuses a mint to anyone but the destination (on Solana, its own USDC account)", () => {
    let t = build("evm", (d) => setWord(d, 2, word(ATTACKER)));
    refuses(t.e, t.intent, /mints to an address other than the swap's destination/);
    t = build("evm", undefined, { destinationAddress: ATTACKER });
    refuses(t.e, t.intent, /mints to an address other than the swap's destination/);
    // The owner's own key instead of its USDC account: Circle would mint to a non-token account.
    t = build("sol", (d) => setWord(d, 2, Array.from(base58Decode32(SOL_DEST)!, (b) => b.toString(16).padStart(2, "0")).join("")));
    refuses(t.e, t.intent, /account other than the destination's USDC account/);
    t = build("sol", undefined, { destinationAddress: "So11111111111111111111111111111111111111112" });
    refuses(t.e, t.intent, /account other than the destination's USDC account/);
  });

  it("refuses a named caller, a fast transfer, or a fee limit over a quarter of the burn", () => {
    let t = build("evm", (d) => setWord(d, 4, word(ATTACKER)));
    refuses(t.e, t.intent, /names a caller/);
    t = build("evm", (d) => setWord(d, 6, word(1000n)));
    refuses(t.e, t.intent, /isn't a standard transfer/);
    t = build("evm", (d) => setWord(d, 5, word(250_001n)));
    refuses(t.e, t.intent, /lets Circle keep too much/);
    t = build("evm", (d) => setWord(d, 5, word(250_000n)));
    expect(() => checkExecution(t.e, t.intent)).not.toThrow();
  });

  it("refuses any hook data but Circle's delivery request for this destination", () => {
    // Version 1 frame (Circle ignored it in RAVN's canary): byte 27 of the hook is the version.
    const hookAt = (d: string) => 10 + 64 * 9; // hook bytes start after the 8 head words and its length word
    let t = build("evm", (d) => d.slice(0, hookAt(d) + 54) + "01" + d.slice(hookAt(d) + 56));
    refuses(t.e, t.intent, /hook data isn't Circle's delivery request/);
    // The Solana account-creation form naming another owner than the destination.
    t = build("sol", (d) => d.slice(0, hookAt(d) + 66) + "00".repeat(32) + d.slice(hookAt(d) + 130));
    refuses(t.e, t.intent, /hook data isn't Circle's delivery request for the destination/);
    // The Solana form into an EVM destination.
    const evm = build("evm");
    const sol = BURNS.sol.data;
    t = build("evm", (d) => d.slice(0, 10 + 64 * 8) + sol.slice(10 + 64 * 8));
    refuses(t.e, { ...evm.intent }, /hook data isn't Circle's delivery request|account other than/);
  });

  it("refuses any other call to TokenMessengerV2, and a coin sent with it", () => {
    for (const sel of ["0x8e0250ee", "0xdeadbeef", "0xa9059cbb"]) {
      const t = build("evm", (d) => sel + d.slice(10));
      refuses(t.e, t.intent, /isn't a burn RAVN builds/);
    }
    const t = build("evm");
    t.e.transaction.value = "1";
    refuses(t.e, t.intent, /sends value|native coin/);
  });
});

// Sunrise's order is read (0.4.49): a buy for the user, from and into the user's own accounts, its amount counted toward
// the swap's, an integrator fee paid only to RAVN within the fee. The real orders of 2026-12-10: 25 bp, $2 of NVDA.
describe("checkExecution: Sunrise's order read (integrator fee, amount, the user's accounts)", () => {
  const FEE = "-2 usdc->nvda sunrise (v1, RAVN's 25 bp integrator fee, filled in it)";
  const TAGGED = "-2 usdc->nvda sunrise (v1, tagged with RAVN's memo, no fee)";
  // In a v1 message each instruction's account indexes run straight into its data: the open instruction's 23 accounts
  // end where its data (Sunrise's open id) begins. Accounts 1 and 9 are the user, the fee payer (key 0).
  const editOpen = (name: string, edit: (b: Buffer, at: { accounts: number; data: number }) => void) => {
    const f = fixture(name);
    const tx = (f.execution as { transaction: { serialized: string } }).transaction;
    const b = Buffer.from(tx.serialized, "base64");
    const data = b.indexOf(Buffer.from("4e2f3af51cf314c6", "hex"));
    const accounts = data - 23;
    expect(data > 0 && b.indexOf(Buffer.from("4e2f3af51cf314c6", "hex"), data + 1) === -1 && b[accounts + 1] === 0 && b[accounts + 9] === 0).toBe(true);
    edit(b, { accounts, data });
    tx.serialized = b.toString("base64");
    return f;
  };
  const swap = (b: Buffer, at: number, i: number, j: number) => ([b[at + i], b[at + j]] = [b[at + j], b[at + i]]);

  it("accepts the order as built, and refuses it for another wallet or a smaller amount", () => {
    const f = editOpen(FEE, () => {});
    expect(() => checkExecution(f.execution, f.intent)).not.toThrow();
    refuses(f.execution, { ...f.intent, userAddress: OTHER }, /isn't signed by the user's wallet/);
    refuses(f.execution, { ...f.intent, inputAmount: "1999999" }, /more of the token than the swap's amount/);
  });

  it("refuses a buy turned into a sell, and an order spending from or paying into accounts not the user's own", () => {
    // Read as a sell (the no-fee buy: a sell names none), it sells the stock it names (NVDA), not the token being swapped (USDC).
    const sell = editOpen(TAGGED, (b, at) => void (b[at.data + 8] = 1));
    refuses(sell.execution, sell.intent, /sells from an account other than the user's own for the token being swapped/);
    // The user's stock account and USDC account swapped (accounts 10 and 11).
    const swapped = editOpen(FEE, (b, at) => swap(b, at.accounts, 10, 11));
    refuses(swapped.execution, swapped.intent, /spends from an account other than the user's own|pays an account other than the user's own/);
    // The buyer (account 9) another key: the order's own account.
    const buyer = editOpen(FEE, (b, at) => void (b[at.accounts + 9] = b[at.accounts + 0]));
    refuses(buyer.execution, buyer.intent, /Sunrise order is for someone other than the user/);
  });

  it("refuses a fee paid to anyone but RAVN, or above the fee", () => {
    // RAVN's fee wallet and its USDC account swapped; its USDC and stock accounts swapped.
    for (const [i, j] of [[16, 17], [17, 18]]) {
      const f = editOpen(FEE, (b, at) => swap(b, at.accounts, i, j));
      refuses(f.execution, f.intent, /pays its fee to someone other than RAVN/);
    }
    // A fee named on an order whose fee accounts aren't RAVN's (the no-fee order, its byte set to 25 bp).
    const unpaid = editOpen(TAGGED, (b, at) => void (b[at.data + 58] = 25));
    refuses(unpaid.execution, unpaid.intent, /pays its fee to someone other than RAVN/);
    // 200 bp of the order's 2 USDC: past the 1% (20,000) a fee may be with no fee stated.
    const over = editOpen(FEE, (b, at) => void (b[at.data + 58] = 200));
    refuses(over.execution, over.intent, /pays RAVN more than its fee/);
    // 100 bp: within it.
    const max = editOpen(FEE, (b, at) => void (b[at.data + 58] = 100));
    expect(() => checkExecution(max.execution, max.intent)).not.toThrow();
  });

  it("refuses an order laid out otherwise: every byte whose meaning isn't known is held, the fee read from its one byte", () => {
    // A fee field wider than byte 58 would read as no fee here and skip the check on who it's paid to: 0 at 58,
    // 30 at 60, the fee accounts the solver's.
    const wider = editOpen(FEE, (b, at) => {
      b[at.data + 58] = 0;
      b[at.data + 60] = 30;
      for (const i of [16, 17, 18]) b[at.accounts + i] = b[at.accounts + 6];
    });
    refuses(wider.execution, wider.intent, /isn't a buy laid out as RAVN's swaps make it/);
    for (const [offset, value] of [[57, 0], [57, 2], [17, 0xe8], [33, 0xe8], [59, 1], [65, 1]] as const) {
      const f = editOpen(FEE, (b, at) => void (b[at.data + offset] = value));
      refuses(f.execution, f.intent, /isn't a buy laid out as RAVN's swaps make it/);
    }
  });

  it("refuses a Sunrise call RAVN's swaps never make: only its open and a solver's fill", () => {
    // The fill's id changed (it names the user too).
    const f = fixture(FEE);
    const tx = (f.execution as { transaction: { serialized: string } }).transaction;
    const b = Buffer.from(tx.serialized, "base64");
    const fill = b.indexOf(Buffer.from("c74b66f729eec29a", "hex"));
    expect(fill > 0).toBe(true);
    b[fill + 7] ^= 1;
    tx.serialized = b.toString("base64");
    refuses(f.execution, f.intent, /makes a Sunrise call RAVN's swaps never make/);
  });

  // Sunrise's sells (0.4.50): real NVDA -> USDC orders of 2026-12-11 for Solana's docs example wallet, filled in them.
  // The order holds 10 / 2 NVDA display-scaled (multiplier band 1.001116–1.001118): the most it takes, raw, is that
  // over the band's low end, each fixture's inputAmount exactly. The 25 bp fee is the solver's own USDC transfer to
  // RAVN's fee wallet, after its fill; the order's byte 58 stays 0.
  const SELL_FEE = "-2 nvda->usdc sunrise (v1, a sell, RAVN's 25 bp integrator fee, filled in it)";
  const SELL = "-2 nvda->usdc sunrise (v1, a sell, no fee, filled in it)";
  const SELL_FILL = Buffer.from("e8a2402f21eb4612", "hex");

  it("accepts a sell as built, and refuses it for another wallet or a smaller amount", () => {
    for (const name of [SELL_FEE, SELL]) {
      const f = editOpen(name, () => {});
      expect(() => checkExecution(f.execution, f.intent)).not.toThrow();
      refuses(f.execution, { ...f.intent, userAddress: OTHER }, /isn't signed by the user's wallet/);
      refuses(f.execution, { ...f.intent, inputAmount: (BigInt(f.intent.inputAmount) - 1n).toString() }, /more of the token than the swap's amount/);
    }
  });

  it("refuses a sell of another token, or from or into accounts not the user's own", () => {
    const usdc = editOpen(SELL_FEE, () => {});
    refuses(usdc.execution, { ...usdc.intent, inputToken: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }, /sells from an account other than the user's own for the token being swapped/);
    // The user's stock account and USDC account swapped (accounts 10 and 11).
    const swapped = editOpen(SELL_FEE, (b, at) => swap(b, at.accounts, 10, 11));
    refuses(swapped.execution, swapped.intent, /sells from an account other than the user's own/);
    // Paid into the solver's USDC account (account 8) instead of the user's (11).
    const paid = editOpen(SELL_FEE, (b, at) => void (b[at.accounts + 11] = b[at.accounts + 8]));
    refuses(paid.execution, paid.intent, /pays an account other than the user's own/);
    // The seller (account 9) another key: the order's own account.
    const seller = editOpen(SELL, (b, at) => void (b[at.accounts + 9] = b[at.accounts + 0]));
    refuses(seller.execution, seller.intent, /Sunrise order is for someone other than the user/);
  });

  it("refuses a sell laid out otherwise, naming a fee, or with a band that takes more", () => {
    for (const [offset, value] of [[58, 25], [57, 0], [17, 0xe8], [33, 0xe8], [59, 1], [65, 1]] as const) {
      const f = editOpen(SELL_FEE, (b, at) => void (b[at.data + offset] = value));
      refuses(f.execution, f.intent, /isn't a sell laid out as RAVN's swaps make it/);
    }
    // The band's low end 0, or above its high end.
    const zero = editOpen(SELL, (b, at) => void b.fill(0, at.data + 41, at.data + 49));
    refuses(zero.execution, zero.intent, /isn't a sell laid out as RAVN's swaps make it/);
    const inverted = editOpen(SELL, (b, at) => {
      const low = Buffer.from(b.subarray(at.data + 41, at.data + 49));
      b.copy(b, at.data + 41, at.data + 49, at.data + 57);
      low.copy(b, at.data + 49);
    });
    const view = (f: typeof inverted) => Buffer.from((f.execution as { transaction: { serialized: string } }).transaction.serialized, "base64");
    expect(view(inverted).readDoubleLE(view(inverted).indexOf(Buffer.from("4e2f3af51cf314c6", "hex")) + 41)).toBeGreaterThan(1.0011170);
    refuses(inverted.execution, inverted.intent, /isn't a sell laid out as RAVN's swaps make it/);
    // A lower low end (its top byte cleared: a tiny multiplier) takes far more than the swap's amount.
    const lower = editOpen(SELL, (b, at) => void (b[at.data + 48] = 0x3e));
    refuses(lower.execution, lower.intent, /more of the token than the swap's amount/);
  });

  it("allows a sell's fill only after a sell", () => {
    // The buy's fill given the sell's id.
    const f = fixture(FEE);
    const tx = (f.execution as { transaction: { serialized: string } }).transaction;
    const b = Buffer.from(tx.serialized, "base64");
    const fill = b.indexOf(Buffer.from("c74b66f729eec29a", "hex"));
    expect(fill > 0).toBe(true);
    SELL_FILL.copy(b, fill);
    tx.serialized = b.toString("base64");
    refuses(f.execution, f.intent, /makes a Sunrise call RAVN's swaps never make/);
    // A sell's fill with another id.
    const s = fixture(SELL_FEE);
    const stx = (s.execution as { transaction: { serialized: string } }).transaction;
    const sb = Buffer.from(stx.serialized, "base64");
    const sfill = sb.indexOf(SELL_FILL);
    expect(sfill > 0).toBe(true);
    sb[sfill + 7] ^= 1;
    stx.serialized = sb.toString("base64");
    refuses(s.execution, s.intent, /makes a Sunrise call RAVN's swaps never make/);
  });

  it("refuses a sell's fill naming an account its order doesn't, and a band too small to bound what's taken", () => {
    // The fill's 26 accounts sit just before its id; its 13th is the user's USDC account (the open's 11th). Swapped for
    // a key the open doesn't name (nor Sunrise's or Memo's program: the fill's 18th and 24th).
    const f = editOpen(SELL_FEE, (b, at) => {
      const fill = b.indexOf(SELL_FILL) - 26;
      const opened = new Set(b.subarray(at.accounts, at.accounts + 23));
      const known = [...opened, b[fill + 18], b[fill + 24]];
      const other = [...Array(Math.max(...known)).keys()].find((k) => !known.includes(k));
      expect(b[fill + 13]).toBe(b[at.accounts + 11]);
      expect(other).toBeDefined();
      b[fill + 13] = other!;
    });
    refuses(f.execution, f.intent, /Sunrise fill names an account its order doesn't/);
    // The band's low end the smallest double: the scaled amount over it isn't a number of units.
    const tiny = editOpen(SELL, (b, at) => void b.writeDoubleLE(5e-324, at.data + 41));
    refuses(tiny.execution, tiny.intent, /isn't a sell laid out as RAVN's swaps make it/);
  });
});
