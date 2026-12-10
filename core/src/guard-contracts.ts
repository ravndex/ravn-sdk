/**
 * The contracts RAVN's venues use, per chain: the only transaction targets and spenders the guard
 * (./guard.ts) lets through. Built 2026-10-21 from every transaction and approval RAVN's /v1/execute
 * returned across its chains and venues, and from each venue's own API or SDK for what that sweep
 * couldn't reach (KyberSwap's /routes, OKX's /swap, Across's /chains, Garden's /assets, THORChain's
 * inbound addresses, Mayan's SDK). A venue that moves to a new contract is refused until this list
 * knows it: RAVN's server runs this same check on what it hands out and alerts on a refusal, and
 * GuardOptions.allowContracts covers the gap meanwhile. Arc (5042) added 2026-10-21 from the same kind of
 * sweep: 33 builds across Relay, Across, Eco, 0x Swap/Gasless, KyberSwap, Fly and OKX, plus Garden's /assets.
 * Route's RouteEntry (Robinhood) added 2026-10-25 from Route's own builds; Metric's SimpleRouter
 * (Robinhood) added 2026-10-25 from RAVN's own builds for it. Relay's v3.2 proxy and router added
 * 2026-11-09 from Relay's own builds and /chains. Elysium (99901) added 2026-11-09, each with code there:
 * 0x's AllowanceHolder (0x's own Elysium config), KyberSwap's router (its live quote) and Relay's
 * (checked against its other chains' before Relay listed Elysium). OKX's there added 2026-11-09 from
 * its /supported/chain and /swap: the approval contract's code and owner match OKX's on Arc and Base,
 * the router is OKX's HyperEVM one but for its own addresses, and 4/4 builds ran on Elysium.
 * Nordstern's there added 2026-11-10 from its /chains: the same functions and constants as its guard on
 * Base, rebuilt (a revert message's typo fixed), and its swaps there pay the wallet they name.
 * Fly's there added 2026-11-12 once Fly listed Elysium: its builds there call the same address, whose
 * code is byte-for-byte its contract's on Base and HyperEVM, and they ran on Elysium paying what they quoted.
 * Fynd's routers added 2026-11-06 from Fynd's Router Registry, each matching its GET /v1/{chain}/info,
 * and RAVN's own builds for them; moved 2026-11-22 to the routers Fynd redeployed on 16 Nov (the registry and
 * GET /v1/{chain}/info name them), the old ones dropped. FlowRouter's router (Robinhood) added 2026-11-09 from its docs, its
 * GET /v1/health and RAVN's own builds for it. Khalani's deposit contracts (Ethereum, Arbitrum, Base, Polygon,
 * Robinhood) added 2026-11-13 from its orders' deposit steps, confirmed by Khalani. Chainflip's Vault
 * (Ethereum, Arbitrum) added 2026-11-16 from Chainflip's own `encodeVaultSwapData`, matching its mainnet
 * chain spec (chainflip-backend berghain.rs `eth_vault_address` / `arb_vault_address`) and its deployed
 * Vault.sol. Note the same Arbitrum address is Chainflip's BSC Vault: a BNB-origin Chainflip swap would
 * need its own entry here, and is refused until it has one. Paxos Labs' Transit station (Ethereum, Arbitrum,
 * Robinhood) added 2026-11-22 from its quote API's `transaction.to`, the same address on all three: verified on
 * Sourcify on Ethereum and Arbitrum (TransitStation.sol); Robinhood's bytecode is the same but for its immutables
 * (LayerZero endpoint and endpoint id). Mancer's router and allowance target (Robinhood) added 2026-11-25 from its
 * docs, its GET /health and RAVN's own builds for it: the router verified on Sourcify (MancerRouter.sol, exact match), the
 * allowance target deployed by its constructor from that source (the router's allowanceTarget() names it, its router() the router).
 * Velora's Augustus v6.2 (9 chains) and Delta contract (8) added 2026-11-28 from Velora's own docs and API (/prices names
 * Augustus, /v2/delta/prices names Delta as the spender) and RAVN's own builds for each: Augustus verified on Sourcify
 * (AugustusV6.sol; Avalanche's its own build of the same five swap methods), Delta's code the same on all eight.
 * CoW on Robinhood Chain added 2026-12-03 (CoW live there since 2026-11-30): its settlement and vault relayer at their one
 * address, each with code there (16,165 and 4,590 bytes, as on Ink), CoW's docs listing Robinhood for both, and RAVN's own
 * build of a USDG → NVDA order there.
 */

const ETHEREUM = 1;
const OPTIMISM = 10;
const BNB = 56;
const UNICHAIN = 130;
const POLYGON = 137;
const MONAD = 143;
const ZKSYNC = 324;
const WORLD_CHAIN = 480;
const HYPEREVM = 999;
const TEMPO = 4217;
const ARC = 5042;
const ROBINHOOD = 4663;
const BASE = 8453;
const ARBITRUM = 42161;
const AVALANCHE = 43114;
const LINEA = 59144;

const ALL = [ETHEREUM, OPTIMISM, BNB, UNICHAIN, POLYGON, MONAD, ZKSYNC, WORLD_CHAIN, HYPEREVM, TEMPO, ARC, ROBINHOOD, BASE, ARBITRUM, AVALANCHE, LINEA];
// zkSync derives contract addresses differently, so a venue's one-address-everywhere contract isn't there.
const NOT_ZKSYNC = ALL.filter((c) => c !== ZKSYNC);
// Outside ALL: most family entries' venues don't serve it, so each that does names it on purpose.
const ELYSIUM = 99901;
// Kraken's Ink (OP Stack), outside ALL too. Added 2026-11-19, each with code there: 0x's AllowanceHolder,
// Relay's five, Layerswap's depository and Nordstern's guard byte-identical to Base's (Relay's depository and
// v3.2 proxy but for the chain id and its signing domain, each owned as on Base); Across's SpokePool from
// its /api/chains, its periphery as on Base but for the chain id; OKX's pair from its /swap and
// /supported/chain, the approval contract byte-identical to OKX's on HyperEVM, both owned as on Base.
const INK = 57073;

const PERMIT2_CANONICAL = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const COW_CHAINS = [ETHEREUM, ARBITRUM, BASE, POLYGON, LINEA, AVALANCHE, BNB, ROBINHOOD];
const COW_VAULT_RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";

/** Permit2, per chain (zkSync's is its own deployment). */
export const PERMIT2: Record<number, string> = {
  ...Object.fromEntries(NOT_ZKSYNC.map((c) => [c, PERMIT2_CANONICAL])),
  [ZKSYNC]: "0x0000000000225e31D15943971F47aD3022F714Fa",
};

/** CoW Protocol's settlement contract: the verifyingContract of the orders it asks users to sign. */
export const COW_SETTLEMENT: Record<number, string> = Object.fromEntries(COW_CHAINS.map((c) => [c, "0x9008D19f58AAbD9eD0D60971565AA8510560ab41"]));

/**
 * Spenders that move a token only against the user's own signature for each transfer (Permit2, CoW's
 * vault relayer), so an approval to them beyond the swap's amount grants nothing by itself. The
 * signatures are what the guard bounds.
 */
export function signatureGatedSpenders(chainId: number): Set<string> {
  return new Set([PERMIT2[chainId], COW_CHAINS.includes(chainId) ? COW_VAULT_RELAYER : undefined].filter((a): a is string => !!a).map((a) => a.toLowerCase()));
}

/** WETH that mints to another address in one call (depositTo): RAVN's coin fee on these chains. */
export const WETH_FEE_MINTERS: Record<number, string> = {
  [ROBINHOOD]: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
  [ARBITRUM]: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
  // Elysium's WHYPE (2026-11-09: depositTo with RAVN's tag mints exactly the fee to it, 58k gas).
  [ELYSIUM]: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
};

/** Hinkal.sol, the same address on every chain Hinkal runs on (its GET /contract-addresses, 2026-10-21):
 * a private swap's deposit. Known only to a TRANSACTION, as its target and approval spender, and then
 * only calling prooflessDeposit: not in KNOWN_CONTRACTS, which signatures may also name. */
export const HINKAL = "0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4";
export const HINKAL_CHAINS: readonly number[] = [ETHEREUM, BASE, ARBITRUM, POLYGON, BNB, ROBINHOOD];

/** Route's RouteEntry on Robinhood Chain (route.fun, 2026-10-25; verified on Sourcify): every Route
 * swap calls it and its approval names it. The guard reads the token and amount its swap pulls. */
export const ROUTE_ENTRY = "0x15dBb64b42EABe52A6ddc377e966F408756815BE";

/** Metric's MetricOmmSimpleRouter (metric.xyz; the same address on every chain Metric runs on), raced
 * on Robinhood Chain only: every Metric swap calls it and its approval names it. The guard reads the
 * token and amount its swap pulls. An ETH sell pays WETH (Robinhood's, below) with the coin sent. */
export const METRIC_ROUTER = "0x02201E6f13c41506c7Bb635d7543F98826229aB7";
export const METRIC_WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";

/** Fynd's router (TychoRouter) per chain, from its Router Registry (Propeller Heads' deployment_registry.json,
 * redeployed 2026-11-16, read 2026-11-22): every Fynd swap calls it and its approval names it. The guard reads the
 * token and amount its swap pulls. Only the current router: a replaced one is refused. Fynd can replace one with
 * no notice (16 Nov: every chain, the same day). */
export const FYND_ROUTERS: Record<number, string> = {
  [ETHEREUM]: "0xe41c726421007e133a59365432fE886a73B45126",
  [BASE]: "0xd374c00614f95492D816b5957E3797ce3f0c445C",
  [ARBITRUM]: "0x1B82e8C16Ce8E17535C9B6b8AD107f61b0b192B5",
  [BNB]: "0xEe7eCe626064BDA1c6aFDb8A281afe44Eabd3242",
  [POLYGON]: "0x4dB0B661dc706f7e09e54273028B22f61f8F94C2",
  [UNICHAIN]: "0x556dff14e4A42259ebCE4fa087323c1047e9a55A",
  [ROBINHOOD]: "0x6F460540B03651d2Ad0ec28f777e4A0480A756a5",
  [ARC]: "0x52A1BC20F2B78461D7a03c32f6c7388D4587980f",
};

/** FlowRouter's router (flowrouter.xyz), Robinhood Chain only: every FlowRouter swap calls it and its
 * approval names it (the executor it hands the route to is never called or approved by the user). Not
 * upgradeable. The guard reads the token and amount its swap pulls. */
export const FLOWROUTER = "0x8Ad60fAE44DD6aaFD8A98B7f25EaD026013efdF2";

/** Mancer's router (mancer.xyz), Robinhood Chain only: every Mancer swap is one execute(Plan) to it, which pulls the
 * plan's amountIn of its tokenIn from the sender once, through MANCER_ALLOWANCE_TARGET. It runs venue calldata as
 * itself, so it is a target only (TARGET_ONLY). The guard reads the token and amount its execute pulls. */
export const MANCER_ROUTER = "0xa62858659C83095Eb5E702f0Af6a7Bb7F370B3e7";
/** What a Mancer swap's approval names: its one function, callable only by the router (immutable), moves funds
 * from the router's caller into the router. A spender only, and only beside a call to the router (separateSpender):
 * never a transaction target, and never in a signature-only execution. */
export const MANCER_ALLOWANCE_TARGET = "0x4c16269006dB0DD87e6aE3C8A014B2807Aa2e388";

/** Velora's Augustus v6.2 (velora.xyz, ex-ParaSwap): the same address on every chain Velora runs on. Every Velora Market swap
 * is one call to it, which its approval names; the guard reads the token and amount the call pulls from the sender, its
 * permit, beneficiary and partner fee. */
export const VELORA_AUGUSTUS = "0x6A000F20005980200259B80c5102003040001068";
export const VELORA_CHAINS: readonly number[] = [ETHEREUM, OPTIMISM, BNB, UNICHAIN, POLYGON, ROBINHOOD, BASE, ARBITRUM, AVALANCHE];
/** Velora Delta's contract: where a Delta order (signed typed data, settled by Velora's agents) is verified and the spender
 * its approval names. Not in KNOWN_CONTRACTS: never a transaction target, and a spender only beside a Delta order. It
 * runs modules its owner installs, so an allowance to it is held to the order's amount. */
export const VELORA_DELTA = "0x0000000000bbF5c5Fd284e657F01Bd000933C96D";
export const VELORA_DELTA_CHAINS: readonly number[] = VELORA_CHAINS.filter((c) => c !== AVALANCHE);

/** Khalani's deposit contract per chain: every Khalani order is funded by one deposit call to it, which its
 * approval names. The guard reads the token and amount it pulls and the payout and refund Khalani signed into it. */
export const KHALANI_DEPOSITS: Record<number, string> = {
  [ETHEREUM]: "0x4bACc118f9CEe2f6e9b52AAb317F8b5aaf2503F5",
  [ARBITRUM]: "0xb280C373F57c9169e009a66496EE556084afAd24",
  [BASE]: "0x1A7c327d0f402AEf2eD3D20D1141bD71BA1C317B",
  [POLYGON]: "0x57F1DE920c6F9b749EDB729b43b0FF1878AbeF97",
  [ROBINHOOD]: "0xbC60926963dC61F21B10801F90E5BF177279866D",
};

/** Paxos Labs' Transit station: the same contract on Ethereum, Arbitrum and Robinhood Chain. Every Transit order
 * is one submitOrder call to it, which its approval names: it pulls the order's amount of USDG from the sender,
 * and Paxos Labs pays the receiver the order names on the destination. The guard reads the token, the amount,
 * the receiver and the integrator fee in the order, and caps the coin it sends (LayerZero's message fee). */
export const TRANSIT_STATION = "0x49AAA987b1a7e9E4AE091dcD8332c39F322D7d28";
export const TRANSIT_CHAINS: readonly number[] = [ETHEREUM, ARBITRUM, ROBINHOOD];

/**
 * Circle's CCTP v2 TokenMessengerV2: one address on every EVM chain (its proxy's localMessageTransmitter read
 * on each, 2026-10-21 and 2026-11-20). RAVN's CCTP venue burns USDC through it only from the chains whose
 * standard transfer lands in seconds (RAVN's src/lib/cctp.ts CCTP_VENUE_SOURCES), and from Ink with a fast transfer
 * (CCTP_FAST_SOURCE_CHAINS; Ink's standard one waits ~30 min for Ethereum), so it's known only there.
 * The guard reads every field of the burn: token, amount, destination chain and recipient, caller, finality,
 * fee limit and Circle's delivery request.
 */
export const CCTP_TOKEN_MESSENGER = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d";
export const CCTP_SOURCE_CHAINS: readonly number[] = [POLYGON, AVALANCHE, HYPEREVM, MONAD, INK];
/** Where RAVN's burn is a fast transfer (finality 1000, Circle's fast fee); standard (2000) from every other source. */
export const CCTP_FAST_SOURCE_CHAINS: readonly number[] = [INK];

/** Circle's CCTP domain for each chain RAVN delivers to (developers.circle.com supported-chains table; Solana is -2 here). */
export const CCTP_DOMAINS: Record<number, number> = {
  [ETHEREUM]: 0,
  [AVALANCHE]: 1,
  [OPTIMISM]: 2,
  [ARBITRUM]: 3,
  [-2]: 5,
  [BASE]: 6,
  [POLYGON]: 7,
  [UNICHAIN]: 10,
  [WORLD_CHAIN]: 14,
  [MONAD]: 15,
  [HYPEREVM]: 19,
  [INK]: 21,
  [ARC]: 26,
};

/** Solana's USDC mint: a CCTP mint into Solana goes to the recipient's token account for it. */
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/**
 * Chainflip's Vault per chain. An EVM-origin Chainflip swap is one call to it: `xSwapNative` carrying the
 * coin, or `xSwapToken` pulling the token its approval names. The Vault takes the funds and emits the swap
 * for Chainflip's validators to witness; it holds nothing of the user's afterwards. The guard reads the
 * amount it takes and the destination Chainflip will pay.
 */
export const CHAINFLIP_VAULTS: Record<number, string> = {
  [ETHEREUM]: "0xF5e10380213880111522dd0efD3dbb45b9f62Bcc",
  [ARBITRUM]: "0x79001a5e762f3bEFC8e5871b42F6734e00498920",
};

/**
 * RAVN's own Chainflip broker account (32-byte public key). A vault swap names its broker and commission
 * inside the call the user signs, so the guard pins this: a swap that pays its commission anywhere else is
 * refused. Deposit-channel swaps carry none of this in calldata — it lives on Chainflip's state chain.
 */
export const RAVN_CHAINFLIP_BROKER = "e0574da819208eaf92f4800ca6073b74efb941b94b706f2b41726ac0ad51764f";

/** Where RAVN's own fee is paid, per ecosystem. */
export const RAVN_FEE_WALLETS = {
  evm: "0x12d2425fD88c693EDB4dE004E0c747879B7D6933",
  solana: "4pQtttNDe8kdQjhJ22LA2Tqnen9smPjoJj7HM3X8ZNYf",
  bitcoin: "bc1qe8px5j4l6sexjzgs7a4khwt9tmhrzfgf3nuzsa",
};

/**
 * Relay's routers (v3 and v3.2, and Linea's own of each): they run any list of calls for anyone, so
 * an allowance to one, or a signed transfer it can collect, is anyone's to take. Relay never asks for
 * either (a token sold is approved or authorized to its approval proxy or depository; a coin sold is
 * sent along), so these are transaction targets only: never a spender, a permit's spender, a token
 * authorization's payee, or a deposit address.
 */
export const TARGET_ONLY: ReadonlySet<string> = new Set([
  "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f",
  "0x0729e2a4716d9f7dd17858d5d504426d228697f7",
  "0x9ef6d3c2f60d7b9008d74cab1fc0f899c957c819",
  "0x6328ea02d28131e58b28e55c6258258a30d90e05",
  // Mancer's router: never a spender (its own allowance target is).
  "0xa62858659c83095eb5e702f0af6a7bb7f370b3e7",
]);

// [chains, addresses, venue]: each address is accepted as a transaction target and a spender on those
// chains, but TARGET_ONLY's as targets only. Permit2 and CoW's vault relayer are spenders only
// (signatureGatedSpenders): a transaction to Permit2 could grant an allowance to anyone.
const ENTRIES: [readonly number[], readonly string[], string][] = [
  [[...NOT_ZKSYNC, ELYSIUM, INK], ["0x0000000000001fF3684f28c67538d4D072C22734"], "0x AllowanceHolder"],
  [[ROBINHOOD, ETHEREUM, ARBITRUM, BASE, OPTIMISM, POLYGON, BNB, AVALANCHE, LINEA, UNICHAIN, HYPEREVM, MONAD, ARC, ELYSIUM], ["0x6131B5fae19EA4f9D964eAc0408E4408b66337b5"], "KyberSwap"],
  [[ETHEREUM, POLYGON, ARBITRUM, BASE, BNB, OPTIMISM, ROBINHOOD], ["0xBeb0009ACa35087ce7cCF11637E24dd1Aad3bf2A", "0xbbbbbBB520d69a9775E85b458C58c648259FAD5F"], "Bebop"],
  // Relay: depository, then v3's approval proxy and router, then v3.2's (Relay's /chains, the ones
  // it builds with since 2026-10-25/26: a token sold is approved to and sent through the proxy, a coin
  // sold goes to the router). v3.2 checked 2026-11-09 on each chain here: the same router code, the
  // same proxy code but for its chain id, and the same owner as v3's proxy.
  // Elysium's too (2026-11-09, before Relay's API listed it): routers byte-identical to Base's, the
  // depository owned and allocated as on Base, HyperEVM and Arbitrum, the v3.2 proxy owned as there.
  [
    [...ALL.filter((c) => c !== LINEA), ELYSIUM, INK],
    [
      "0x4cd00e387622c35bddb9b4c962c136462338bc31",
      "0xccc88a9d1b4ed6b0eaba998850414b24f1c315be",
      "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f",
      "0x5567954cd026cebfe486062cb75848e0f1c12e58",
      "0x0729e2a4716d9f7dd17858d5d504426d228697f7",
    ],
    "Relay",
  ],
  [
    [LINEA],
    [
      "0x59916da825d2d2ec1bf878d71c88826f6633ecca",
      "0x8754bc615047de01228a7527b712806a71a8dc9a",
      "0x9ef6d3c2f60d7b9008d74cab1fc0f899c957c819",
      "0xe4dfbd5e6784db1058124e2c87554c0591f0fb7b",
      "0x6328ea02d28131e58b28e55c6258258a30d90e05",
    ],
    "Relay (Linea)",
  ],
  [[...NOT_ZKSYNC.filter((c) => c !== ARC), INK], ["0x97CCDBea4632140639aD5eA9b944aa034eb15fD4"], "Across periphery"],
  // Arc's is its own deployment: no code at 0x97CC… there; Across's Arc swap routes go through this one.
  [[ARC], ["0xE791A2669bef779Ff7A4A9CF789F8Ee2CA20a32c"], "Across periphery (Arc)"],
  [[ZKSYNC], ["0x7c99ced6d8011af8a52488884f7ba2c61b0fa57d"], "Across periphery (zkSync)"],
  // Not on Arc: no code there and Mayan doesn't serve it (a plain CREATE address its deployer could still fill).
  [NOT_ZKSYNC.filter((c) => c !== ARC), ["0x337685fdaB40D39bd02028545a4FfA7D287cC3E2"], "Mayan forwarder"],
  [NOT_ZKSYNC, ["0xEC000769a73b70e16f361a442292500b3BCf4A85"], "Eco portal"],
  [[...ALL, INK], ["0xe226e4825cb215abafad98fdd400583eab6a594f"], "Layerswap depository"],
  [[...NOT_ZKSYNC, ELYSIUM], ["0x20f6ee51340adeed01a59b0e65cb3703f3dc860c"], "Fly Trade"],
  [[ZKSYNC], ["0xc5b20203b6807e742853c96ce7dcfb1e7b201c0a"], "Fly Trade (zkSync)"],
  [[ROBINHOOD], [ROUTE_ENTRY], "Route RouteEntry"],
  [[ROBINHOOD], [METRIC_ROUTER], "Metric SimpleRouter"],
  [[ROBINHOOD], [FLOWROUTER], "FlowRouter router"],
  [[ROBINHOOD], [MANCER_ROUTER], "Mancer router"],
  ...Object.entries(FYND_ROUTERS).map(([chain, router]): [readonly number[], readonly string[], string] => [[Number(chain)], [router], "Fynd router"]),
  ...Object.entries(KHALANI_DEPOSITS).map(([chain, deposit]): [readonly number[], readonly string[], string] => [[Number(chain)], [deposit], "Khalani deposit"]),
  ...Object.entries(CHAINFLIP_VAULTS).map(([chain, vault]): [readonly number[], readonly string[], string] => [[Number(chain)], [vault], "Chainflip Vault"]),
  [CCTP_SOURCE_CHAINS, [CCTP_TOKEN_MESSENGER], "Circle CCTP TokenMessengerV2"],
  [TRANSIT_CHAINS, [TRANSIT_STATION], "Transit station"],
  [VELORA_CHAINS, [VELORA_AUGUSTUS], "Velora Augustus v6.2"],
];

// Across's SpokePool, per chain (GET app.across.to/api/chains).
const ACROSS_SPOKE_POOL: Record<number, string> = {
  [ETHEREUM]: "0x5c7BCd6E7De5423a257D81B442095A1a6ced35C5",
  [OPTIMISM]: "0x6f26Bf09B1C792e3228e5467807a900A503c0281",
  [BNB]: "0x4e8E101924eDE233C13e2D8622DC8aED2872d505",
  [UNICHAIN]: "0x09aea4b2242abC8bb4BB78D537A67a245A7bEC64",
  [POLYGON]: "0x9295ee1d8C5b022Be115A2AD3c30C72E34e7F096",
  [MONAD]: "0xd2ecb3afe598b746F8123CaE365a598DA831A449",
  [ZKSYNC]: "0xE0B015E54d54fc84a6cB9B666099c46adE9335FF",
  [WORLD_CHAIN]: "0x09aea4b2242abC8bb4BB78D537A67a245A7bEC64",
  [HYPEREVM]: "0x35E63eA3eb0fb7A3bc543C71FB66412e1F6B0E04",
  [TEMPO]: "0x2d4710F04Da90184255782d3715224A6C776955D",
  [ARC]: "0x9b4A302A548c7e313c2b74C461db7b84d3074A84",
  [ROBINHOOD]: "0xD29C85F15DF544bA632C9E25829fd29d767d7978",
  [BASE]: "0x09aea4b2242abC8bb4BB78D537A67a245A7bEC64",
  [ARBITRUM]: "0xe35e9842fceaCA96570B734083f4a58e8F7C5f2A",
  [AVALANCHE]: "0xFE9D541c92E4e90437C7152A00244886dE37a658",
  [LINEA]: "0x7E63A5f1a8F0B4d0934B2f2327DAED3F6bb2ee75",
  [INK]: "0xeF684C38F94F48775959ECf2012D7E864ffb9dd4",
};

// Nordstern's guard contract, per chain (as RAVN's adapter pins it).
const NORDSTERN: Record<number, string> = {
  [ROBINHOOD]: "0x603206D6105217DD972E4Ab30676A220CA393346",
  [ETHEREUM]: "0xa929c559E5e6537359680F39CB4E3708E1a14dd1",
  [ARBITRUM]: "0x57f96440f1b1cAD53B40A8924BD540b1279A491c",
  [BASE]: "0xC87De04e2EC1F4282dFF2933A2D58199f688fC3d",
  [OPTIMISM]: "0xa575f37e869e6887564F87c07e2885e08D542C4a",
  [POLYGON]: "0x99bA7d569EA69671B399A7cC488b687515F7EC23",
  [BNB]: "0x1a3304cBef66de00FbE1548CC4C6585aD22FbCFf",
  [AVALANCHE]: "0xa575f37e869e6887564F87c07e2885e08D542C4a",
  [LINEA]: "0x2fF506ed9729580EF8Bf04429614beB1baE5F76D",
  [UNICHAIN]: "0x3FFc2315A992b01dc4B3f79C8EEa1921091Ee24f",
  [WORLD_CHAIN]: "0xC87De04e2EC1F4282dFF2933A2D58199f688fC3d",
  [HYPEREVM]: "0x2fF506ed9729580EF8Bf04429614beB1baE5F76D",
  [MONAD]: "0xC87De04e2EC1F4282dFF2933A2D58199f688fC3d",
  [ELYSIUM]: "0x6af335771d1DdF7dD1501eCC89e978455Fe5c6Dd",
  [INK]: "0xC87De04e2EC1F4282dFF2933A2D58199f688fC3d",
};

// OKX's DEX router (tx.to) and token-approval contract, per chain (OKX's /swap, 2026-10-21).
const OKX: Record<number, [string, string]> = {
  [ETHEREUM]: ["0x8feab81d36e7576107d5de0758c1b839be31b4f6", "0x40aA958dd87FC8305b97f2BA922CDdCa374bcD7f"],
  [OPTIMISM]: ["0x1f5b43127414e36c31ecb5ff5567262997cd24d0", "0x68D6B739D2020067D1e2F713b999dA97E4d54812"],
  [BNB]: ["0x5994814f2c4040b863a0125a45de152a8c2a4dec", "0x2c34A2Fb1d0b4f55de51E1d0bDEfaDDce6b7cDD6"],
  [UNICHAIN]: ["0xe3dab8bf5187f9b4e8e89ff5414d7cf71e2c82e1", "0x2e28281Cf3D58f475cebE27bec4B8a23dFC7782c"],
  [POLYGON]: ["0x3c4829196bfadff4394726b45159aeaac6fcd41c", "0x3B86917369B83a6892f553609F3c2F439C184e31"],
  [MONAD]: ["0xc1c76e784db8d68585fb608ce68fc5dcff14000e", "0xf534A8a1CAD0543Cd6438f7534CA3486c01998d4"],
  [ZKSYNC]: ["0x46eDEcEa0228f04Ab88dC34BE98314863bA40bE0", "0xc67879F4065d3B9fe1C09EE990B891Aa8E3a4c2f"],
  [HYPEREVM]: ["0xb193874f0c77948d2bcfec2efaf8bc65b4c2ca89", "0x56e6983D59bF472Ced0E63966A14d94A3A291589"],
  [ARC]: ["0x4E3bcCE28cAf98A143Fd8BD9e4875ccAb3E7bBE0", "0x2B9899bC46Bf0eE094225995f4bD496d42f261Af"],
  [ROBINHOOD]: ["0x6e2a35a7ad683cf634d91492d73bb7ff774c6919", "0x42170295F1173c9e5874ea9d00c6d137E1a4f53d"],
  [BASE]: ["0x67d03631fe51b741c0c00c4e16eb662ac84381df", "0x57df6092665eb6058DE53939612413ff4B09114E"],
  [ARBITRUM]: ["0x09f94b5fc68e227c323a6fbae3bd98c97fd8c849", "0x70cBb871E8f30Fc8Ce23609E9E0Ea87B6b222F58"],
  [AVALANCHE]: ["0xab96dcfa7a7d669d9bf5918fab8641479973dd0a", "0x40aA958dd87FC8305b97f2BA922CDdCa374bcD7f"],
  [LINEA]: ["0xdfcb0cecc10e78f3f3749f3f3d3ee4047b2c9829", "0x57df6092665eb6058DE53939612413ff4B09114E"],
  [ELYSIUM]: ["0x91Ab9c4B07f479D48b60AEFE8F7E31B3760C88c1", "0xA32f4EC37de04ACcBB6303bC6f8C7056ed1cfefA"],
  [INK]: ["0x8f98a825ac89501afe33299ddb561829a24c0cc4", "0xd72f9Af181A0eB1B8550a00124ECdb71Bb758C89"],
};

// THORChain's router, per chain (inbound_addresses). The vault it pays is in the calldata.
const THORCHAIN_ROUTER: Record<number, string> = {
  [ETHEREUM]: "0xD37BbE5744D730a1d98d8DC97c42F0Ca46aD7146",
  [BNB]: "0xb30ec53f98ff5947ede720d32ac2da7e52a5f56b",
  [BASE]: "0x00dc6100103BC402d490aEE3F9a5560cBd91f1d4",
  [AVALANCHE]: "0x00dc6100103BC402d490aEE3F9a5560cBd91f1d4",
};

// Garden's swap (HTLC) contracts, per chain and asset (GET /v2/assets).
const GARDEN: Record<number, string[]> = {
  [ETHEREUM]: ["0xe35d025d0f0d9492db4700FE8646f7F89150eC04", "0x5fA58e4E89c85B8d678Ade970bD6afD4311aF17E", "0xCF5E5e28848cFe779f7Fb711C57857Cb3b144A19", "0xD781a2abB3FCB9fC0D1Dd85697c237d06b75fe95"],
  [ARBITRUM]: ["0xb5AE9785349186069C48794a763DB39EC756B1cF"],
  [BASE]: ["0xe35d025d0f0d9492db4700FE8646f7F89150eC04", "0x7aE2D05e6fD9F12A9D4bA5C61384F4D0b90843eb", "0x227A436e93AAEf856ed406713F2bc3D110A7b797"],
  [BNB]: ["0xe74784E5A45528fDEcB257477DD6bd31c8ef0761"],
  [HYPEREVM]: ["0xDC74a45e86DEdf1fF7c6dac77e0c2F082f9E4F72"],
  [ROBINHOOD]: ["0x147bf8d6Fa3392D2376ef5F6738F3D2931BdDb49", "0xd8BF1D34AE05B6F631dE898aE9F8f91e08661B59"],
  [TEMPO]: ["0x0289b0da24962121b95400b572d08dbc01bb1281", "0x5fa58e4e89c85b8d678ade970bd6afd4311af17e"],
  [ARC]: ["0x5fA58e4E89c85B8d678Ade970bD6afD4311aF17E", "0x89b6612A2121BFBd1c2Dc593504AbE4e5d5E9296"],
};

/** The contract approved to swap through `router`, where it's a different one (OKX's approval contract, Mancer's allowance target). */
export function separateSpender(chainId: number, router: string): string | undefined {
  if (chainId === ROBINHOOD && router.toLowerCase() === MANCER_ROUTER.toLowerCase()) return MANCER_ALLOWANCE_TARGET.toLowerCase();
  const pair = OKX[chainId];
  return pair && pair[0].toLowerCase() === router.toLowerCase() ? pair[1].toLowerCase() : undefined;
}

function build(): Record<number, readonly string[]> {
  const out: Record<number, Set<string>> = Object.fromEntries([...ALL, ELYSIUM, INK].map((c) => [c, new Set<string>()]));
  const add = (c: number, ...addresses: string[]) => addresses.forEach((a) => out[c]?.add(a.toLowerCase()));
  for (const [chains, addresses] of ENTRIES) for (const c of chains) add(c, ...addresses);
  for (const [c, a] of Object.entries(ACROSS_SPOKE_POOL)) add(Number(c), a);
  for (const [c, a] of Object.entries(NORDSTERN)) add(Number(c), a);
  for (const [c, pair] of Object.entries(OKX)) add(Number(c), ...pair);
  for (const [c, a] of Object.entries(THORCHAIN_ROUTER)) add(Number(c), a);
  for (const [c, list] of Object.entries(GARDEN)) add(Number(c), ...list);
  return Object.fromEntries(Object.entries(out).map(([c, s]) => [c, [...s]]));
}

/** Lowercase venue contracts per EVM chain id. A chain absent here is refused outright. */
export const KNOWN_CONTRACTS: Record<number, readonly string[]> = build();

/**
 * Solana programs RAVN's venues call: Jupiter (its aggregator and RFQ order engine), OKX, 0x, Relay,
 * Mayan (from its SDK, with the Titan and DFlow routers it swaps through), Wormhole/CCTP under
 * Mayan, Garden, and Sunrise's rfq program (a stock buy opens an order the user's USDC goes into; Sunrise's
 * solver fills it, in the same transaction or a later one). System, token, associated-account, compute-budget,
 * memo and Kamino's Earn vault programs are read (guard-solana), not listed.
 */
export const SOLANA_PROGRAMS: ReadonlySet<string> = new Set([
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH",
  "proVF4pMXVaYqmy4NjniPh4pqKNfMmsihgd4wdkCX3u",
  "Sett1erwx2eqT5A8uvu8GBxDFT2W5TNnhirL7hLmb8m",
  "99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2",
  "BLZRi6frs4X4DNLw56V4EXai1b6QVESN1BhHBTYM9VcY",
  "dkpZqrxHFrhziEMQ931GLtfy11nFkCsfMftH9u6QwBU",
  "Gx9rivpS3YR8pBFwMuP6omYqVxunpLvLkNn7ubNyuZZ5",
  "FC4eXxkyrMPTjiYUpp4EAnkmwMbQyZ6NDCh1kfLn6vsf",
  "D8C8iW6zmoKg5TRr8nQ7h14TMWqQX8FiBdj2ju5MF3wa",
  "5VtQHnhs2pfVEr68qQsbTRwKh4JV5GTu9mBHgHFxpHeQ",
  "B96dV3Luxzo6SokJx3xt8i5y8Mb7HRR6Eec8hCjJDT69",
  "DwMLtdtJqJQkHzNcrdTBuWHJByJfgpKBnvFvzyKdy3cU",
  "8QJmxZcEzwuYmCPy6XqgN2sHcYCcFq6AEfBMJZZuLo5a",
  "CCTPmbSD7gX1bxKPAmg77w8oFzNFpaQiQUWD43TKaecd",
  "CCTPiPYPc6AsJuwueEnWgSgucamXDZwBd53dQ11YiKX3",
  "worm2ZoG2kUd4vFXhvjh93UUH596ayRfgQ2MgjNMTth",
  "EtZMZM22ViKMo4r5y4Anovs3wKQ2owUmDpjygnMMcdEX",
  "T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT",
  "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH",
  // Garden's Solana swap programs (SPL tokens, SOL), from its /v2/assets.
  "gdnvdMCHJgnidtU7SL8RkRshHPvDJU1pdfZEpoLvqdU",
  "2bag6xpshpvPe7SJ9nSDLHpxqhEAoHPGpEkjNSv7gxoF",
  // Sunrise's rfq program (sunrise.xyz): Backpack's tokenized stocks bought with USDC.
  "HqJ8ToyS6dqZiaMX51CTm1H6tzi6aVJ7DE4ERnGXzQHG",
]);

/**
 * The Kamino Earn vaults RAVN lists (its Earn catalog), each with its own lookup table (the vault's
 * vault_lookup_table), whose entry 1 is the vault: Kamino's builds load it from there; and the token it holds.
 * Kamino's vaults are permissionless, so a kVault call into any other is refused. A vault RAVN adds to its catalog
 * needs an SDK release first.
 */
const USDC_SOLANA = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
export const KAMINO_VAULTS: ReadonlyMap<string, { table: string; token: string }> = new Map([
  ["DWSXb18xZApz29vnQpgR2m6MynCT7PznaXt7Ut7M7KaP", { table: "GzavHphVhGp9PERAfT3NcQwFesevQD386puHtVtsbq6m", token: USDC_SOLANA }], // RWA USDC
  ["HJFEPRRRLBfJBfSJaC69r3nMYskViL9Yy1QLLAqjvnW", { table: "BgHMQJfd6St3ep9DnE3Us3ZvAYnSGJc9tAk6Gqdptgn4", token: USDC_SOLANA }], // Plume x Re7 USDC
  ["HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E", { table: "9p2oT9J6BojHigd3V5qXzrwsQf4dtgMgLxtrzLVR3rwu", token: USDC_SOLANA }], // Steakhouse USDC
  ["A1USdzqDHmw5oz97AkqAGLxEQZfFjASZFuy4T6Qdvnpo", { table: "3osWgkMSKLEfaKweW8EhuMyS6jqnNc7mzcxWFJrDXH29", token: USDC_SOLANA }], // Allez USDC
  ["A1so1bPD3W1TfeFwboDh8yfAAVaVtcdAYBYCjhg2mJQ", { table: "6F8yCLbmHnU6ZxAx1GVHs2TgDbEag2naeTookJUJTE5n", token: WSOL }], // Allez SOL
]);
