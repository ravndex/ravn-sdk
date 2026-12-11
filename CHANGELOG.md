# Changelog

`@ravnexchange/sdk` (core) unless a package is named. Merging a version bump to `main` publishes it
to npm (see `.github/workflows/publish-sdk.yml`).

## @ravnexchange/sdk 0.4.51

Two more Kamino shapes, each in one transaction. Another token into Allez SOL: Jupiter pays wrapped SOL, then the
deposit, then RAVN closes the wrapped-SOL account back to the user. A vault out to another token: Kamino's withdraw,
then Jupiter's swap of what it paid. 0.4.50 and older refuse the first in the check and the simulation, and the
second out of a USDC vault in the simulation.

### Added

- A Kamino deposit into Allez SOL paid by Jupiter's swap, on the same terms as a USDC vault (`checkExecution`). The swap
  pays the user's own wrapped-SOL account, and the deposit takes no more than the swap's floor.
- With `guard.solanaRpcUrl`, Jupiter's swap right after a Kamino withdraw may sell what the withdraw paid into the
  account it sells from, up to the swap's own amount. Nothing the user held before.
- RAVN's guard between the two: the user's own account for a listed vault's token sent to itself (TransferChecked). It
  moves nothing and counts for nothing. RAVN sets it to what the account held plus what the swap sells, so the
  transaction fails if the withdraw pays short (Kamino states no least payout). The check doesn't require it.

## @ravnexchange/sdk 0.4.50

Sunrise's stock sells: a tokenized stock into USDC on Solana, racing the other venues. RAVN's API offers them to this
version and later (and to callers without the JS SDK that opt in); 0.4.43 to 0.4.49 refuse a sell's order, so RAVN
offers them only Sunrise's buys.

### Changed

- The check (`checkExecution`) reads a Sunrise sell too: by and for the user, of the token being swapped from the user's
  own account for it, paid into the user's own account for the token the order names. The order holds the stock's
  display-scaled amount; the most it can take is that over the low end of the multiplier band it names, counted toward
  the swap's amount. A sell names no fee (an integrator's is the solver's own transfer out of what it pays). Its solver's
  fill (a call of its own) is allowed only after a sell, naming only the order's accounts. Every byte whose meaning isn't known is held, as for a buy.

## @ravnexchange/sdk 0.4.49

Sunrise's stock orders for integrators: USDC into Backpack's tokenized stocks on Solana, with your fee. Quote with
`broadcastViaRavn` and `signSolanaV1`; the order comes back as a TRANSACTION with `submit`, which executeAndTrack signs
and posts to RAVN (it is never broadcast). RAVN's API offers these to 0.4.43 and later; this release adds the signer
web3.js can't be (an order is a version-1 transaction, which web3.js 1.x can't re-encode) and reads the order itself.

### Added

- `signSolanaV1` on getQuote's params.
- From `@ravnexchange/sdk/solana`:
  - `solanaHandlers({ …, signRawTransaction })` signs a version-1 transaction's raw bytes and returns the wallet's
    untouched. Without `signRawTransaction` it refuses one before the wallet sees it; it never broadcasts one.
  - `walletStandardRawSigner(wallet, address)` makes that signer from a Wallet Standard wallet
    (`solana:signTransaction`; wallet-adapter's `adapter.wallet`), for the connected account, on mainnet.
  - `signsSolanaV1(wallet)` tells whether the connected wallet signs these orders as RAVN accepts them: a wallet a real
    swap proved (Solflare, Phantom), or with `{ anyWallet: true }` any Wallet Standard wallet that signs transactions
    (wallets can't declare version 1, so only trying tells). Set `signSolanaV1` from it.
  - The wallet's answer to a version-1 transaction must still be version 1, with the same signers and fee payer (the
    user) and the user's signature filled in, or it's refused. It may be longer: a wallet may append checks of its own.

### Changed

- The check (`checkExecution`) reads Sunrise's order instead of only allowing its program by name: a buy, by and for
  the user, from the user's own account for the token being swapped into the user's own account for the stock, the
  amount it takes counted toward the swap's, and any integrator fee it names paid only to RAVN's fee wallet and its
  accounts, within the fee (at most 1% of the amount: the fee is Sunrise's own, so the execution states none). Every
  byte of the order whose meaning isn't known is held to the value every order has had, and Sunrise's only other call
  allowed is a solver's fill. An order breaking any of these is refused, read alone, before any simulation.
- The OpenAPI spec and its types are synced with RAVN's API of 2026-12-11 (`signSolanaV1`, the `kamino` venue).

## @ravnexchange/sdk 0.4.48

Kamino Earn deposits from any Solana token: Jupiter swaps the input into the vault's token, then it goes into the vault,
in one transaction. 0.4.47 and older refuse each one with "The Solana transaction's Kamino vault call takes from an
account other than the user's own for the token being swapped", so RAVN's API offers this only to 0.4.48 and later.

### Added

- The check (`checkExecution`) reads Jupiter's swap (`route_v2` or `shared_accounts_route_v2`) when it's the last venue
  call before a Kamino deposit of another token. It must pay the user's own account for the vault's token, with
  Jupiter's fees off.
- The deposit may take no more from that account than the swap's floor, the least Jupiter pays there or fails.
- One swap pays one deposit.
- What the swap sells counts toward the swap's amount, and must come from the user's own account for the input token.
- With `guard.solanaRpcUrl`, the simulation lets that deposit spend what the swap just paid, up to the deposit's own
  amount, and nothing the user held before.
- Kamino's Allez SOL vault joins the four the check accepts. Its token is wrapped SOL: native SOL goes straight in and
  comes straight out. No swap pays into a SOL vault.

## @ravnexchange/sdk 0.4.47

The wallet check holds Kamino's vault calls to the vaults RAVN lists. 0.4.46 accepted a call into any Kamino vault, and
Kamino's vaults are permissionless: a tampered answer could have sent your user's deposit into a vault someone else made.

### Changed

- A Kamino vault call (`checkExecution`) must go into one of the four vaults in RAVN's Earn catalog: RWA USDC, Plume x
  Re7 USDC, Steakhouse USDC or Allez USDC. RAVN's transactions load the vault from its own lookup table, so the check
  holds that table and that entry to the vault, and needs no RPC to do it. With `guard.solanaRpcUrl`, the simulation also
  checks the vault the RPC loads.
- Any other vault is refused, so a vault RAVN adds to its Earn catalog later needs an SDK release first. So does a vault
  whose lookup table Kamino replaces.

## @ravnexchange/sdk 0.4.46

Kamino Earn (kamino.com) vaults on Solana: a vault's token straight into its shares, or the shares straight back, in one
transaction with RAVN's fee inside. 0.3.0 to 0.4.45 refuse every one with "The Solana transaction calls a program RAVN
doesn't route through", so RAVN's API leaves Kamino out of their quotes.

### Added

- Kamino's Earn vault calls (program `Kvau…FLjd`) in the check (`checkExecution`), read rather than allowed by name: a
  `deposit` or `deposit_with_min_shares_out` (which RAVN sends: the vault itself refuses fewer shares than the quote's
  minimum), `withdraw` or `withdraw_from_available` for the user, taking from the user's own account for the input token
  (USDC into a vault; the vault's shares out of it), its stated amount counted with RAVN's fee toward the swap's. Any
  other Kamino vault call is refused, and so is one for another wallet, from another account or for more.
- This doesn't make your Solana RPC unneeded: the check can't tell which venue a quote was for, so a tampered answer to
  a Kamino quote could call a venue whose instructions aren't read (Jupiter's, Sunrise's, …). `guard.solanaRpcUrl` still
  covers those.

## @ravnexchange/sdk 0.4.45

Types for RAVN's API of 2026-12-09: the final calls of a `call` route, and its revert error.

### Added

- `destinationCall` on `QuoteDTO`, `AlternativeQuoteDTO` and every `ExecutionDTO` (type `DestinationCallDTO`): the
  calls that run on the output chain, `runBy`, `targetCaller`, Relay's signed order (`relayOrder`) and `onFailure`,
  where the money goes if a step fails. Check it before your user signs; on RAVN's own route (`hops`), check
  execute()'s, never the quote's.
- `CALL_REVERTED` in `RavnErrorCode`: a quote whose `call` reverts, with the revert in `details.revertData`.

### Changed

- The response types follow the live spec again: `sunrise` is a venue id and `transit` no longer one, and key signup
  answers 403. Request params still take any venue id.

## @ravnexchange/sdk 0.4.44

The viem add-on (`@ravnexchange/sdk/viem`) gets the wallet open and the swap seen sooner, as RAVN's own app now does.

### Added

- `warmBatchSupport(walletClient, chainId)`: asks the wallet whether it can batch (EIP-5792) while the quote is shown,
  so tapping Swap doesn't wait for the answer (MetaMask took 2.3 s). Call it for a browser-extension wallet; over
  WalletConnect the question is a round trip to the phone. It never switches chain and never throws, and only a yes is
  kept: anything else leaves the question to the swap, as before. A swap tapped while it waits shares the same question.

### Changed

- Receipts and a batch's status are checked at least once a second. viem waits 4 s between checks on Ethereum and on
  any chain defined without a block time (Robinhood Chain, Elysium, HyperEVM, Arc). A faster default is left alone.

## @ravnexchange/sdk 0.4.43

Sunrise (sunrise.xyz): Backpack's tokenized stocks bought with USDC on Solana. A Sunrise order is a version-1 Solana
transaction, which 0.3.0 to 0.4.42 can't read: they refuse every Sunrise order with "The Solana transaction is cut short".
RAVN's server runs this check on every execute, so it needs 0.4.43 before it can offer Sunrise.

### Added

- Version-1 Solana transactions in the check (`checkExecution`) and the simulation (`guard.solanaRpcUrl`). Every rule
  holds as for legacy and v0: the programs called, what the user's own instructions move, no approval, change of owner
  or durable nonce. The priority fee a v1 message sets, a total in lamports, counts toward the 0.01 SOL cap. A malformed
  one is refused: signatures that don't match its signers, an account it doesn't list, a compute-budget field this SDK
  doesn't know, or more than v1's 4,096 bytes (bytes that a web3.js before 1.99 could read as another transaction). An RPC that can't simulate a v1 transaction refuses it, as with any simulation that can't run.
- Sunrise's rfq program (`HqJ8…zQHG`) among the Solana programs RAVN routes through. Like Jupiter's, its instructions
  aren't read: a buy's open instruction moves the user's USDC into the order inside the program, so only the simulation
  sees that amount.

## @ravnexchange/sdk 0.4.42

CoW Protocol on Robinhood Chain (live there since 30 Nov 2026). 0.3.0 to 0.4.41 refuse every CoW swap there: "The approval
names a spender RAVN doesn't route through" when the user still needs to approve CoW's vault relayer, "RAVN asked for a
signature of a kind this SDK doesn't recognise" on the order otherwise. RAVN's API offers CoW on Robinhood Chain only to 0.4.42+, so an older SDK loses that route, never a swap.

### Added

- CoW's settlement (`0x9008…ab41`) as a CoW order's verifying contract on Robinhood Chain, and its vault relayer
  (`0xC92E…0110`) as a spender there that may be approved beyond the amount, as on CoW's other chains: it moves a token only
  against the user's own signed order.

## @ravnexchange/sdk 0.4.41

Velora (velora.xyz, ex-ParaSwap): Market swaps on 9 chains and gasless Delta orders on 8. 0.3.0 to 0.4.40 refuse every
Velora swap: "The approval names a spender RAVN doesn't route through" on a token sell or a Delta order, "The swap goes to a
contract RAVN doesn't route through" on a coin sell. This release knows Velora's Augustus v6.2, verified on Sourcify, and
its Delta contract, and reads a Delta order.

### Added

- Augustus v6.2 (`0x6A00…1068`) in the check (`checkExecution`) on Ethereum, Optimism, BNB Chain, Unichain, Polygon, Robinhood
  Chain, Base, Arbitrum and Avalanche: the contract a Velora Market swap calls and its approval names.
- A Market swap must be one of the five sells RAVN builds (`swapExactAmountIn` and its UniswapV2, UniswapV3, CurveV1 and
  CurveV2 forms; Augustus's other functions are refused). It takes the token being swapped (0xEeee… for a coin sell, with
  exactly the coin sent), more than 0 and at most the swap's amount, so an allowance your user already gave Augustus is held
  to the swap. A UniswapV3 sell's first pool must sell that token too, as its callback pulls the pool's input. No permit; the
  beneficiary is the user or your destination; a partner fee is at most 1%, only to RAVN's fee wallet, with no surplus taken.
- Velora Delta's contract (`0x0000…C96D`, those chains but Avalanche) as the spender a Delta order's approval names: a
  spender only, and only beside a Delta order, never a transaction target.
- A Delta order (`Order` typed data for that contract) as a kind of signature: the user's own sell of the input token, more
  than 0 and at most the amount, signing exactly the contract's fields, no permit, paying the user or your destination, a
  partner fee only to RAVN, at most one order per swap. A bridged one goes to the swap's output chain (pass `outputChainId`
  when you give the intent yourself) and your destination, only through Across with no handler or CCTP to that chain's
  domain, with the bridge's fees capped at a quarter of what goes into it (CCTP: at most 5 USDC, plus 3 bp on a fast
  transfer, Velora's relayer fee included). Any other bridge is refused. What the bridge delivers (its output token and
  decimal scaling) isn't held, as the intent names no output token, and Velora's own cosigner can replace a bridge's terms:
  like Hinkal's bridge call, a tampered order could still deliver less, up to the swap's amount.
- "velora" and "velora_delta" in the generated venue lists.

### Upgrading

- Nothing to change. Update to get Velora's prices once RAVN switches it on.

## @ravnexchange/sdk 0.4.40

Mancer (mancer.xyz) on Robinhood Chain. 0.3.0–0.4.39 refuse every Mancer swap: "The approval names a spender RAVN
doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't route through" on an ETH sell. This
release knows Mancer's router, verified on Sourcify, and the allowance target its constructor deploys.

### Added

- Mancer's router (`0xa628…B3e7`, Robinhood Chain only) in the check (`checkExecution`): the contract a Mancer swap
  calls, and a target only, never a spender (it runs venue calldata as itself).
- Mancer's allowance target (`0x4c16…e388`) as the spender a Mancer swap's approval names: a spender only, and only beside
  a call to Mancer's router (refused in a signature-only execution). Its one function, callable only by the router, moves
  funds from the router's caller into the router.
- A Mancer swap must be one `execute` (its router's other functions are refused), taking the token being swapped (the
  zero address for an ETH sell, with exactly the ETH sent) and more than 0, at most the swap's amount: the router pulls
  that once, through the allowance target, so an allowance your user already gave it is held to the swap.
- "mancer" in the generated venue lists.

### Upgrading

- Nothing to change. Update to get Mancer's Robinhood prices once RAVN switches it on.

## @ravnexchange/sdk 0.4.39

Lightning (chain -3): a payer pays one Lightning invoice and gets a token on an EVM chain, for RAVN's Breez venue.
0.4.38 and older refuse every Lightning swap: "This SDK version doesn't know chain -3: update @ravnexchange/sdk".

### Added

- Lightning in the check (`checkExecution`): a DEPOSIT only, its `deposit.address` a mainnet BOLT11 invoice with an
  amount above zero, that amount in whole sats equal to `deposit.amount` and at most the swap's, and nothing beside it (no fee,
  calls, PSBT or transaction: RAVN's fee on a Lightning swap rides inside the venue's own order). Whom the invoice
  pays isn't in it to check; RAVN's server checks the bridge behind it.
- `executeAndTrack()` with `sendDeposit` hands a Lightning invoice back unsent, saying so in `depositNotSent`, even
  inside the 2 minutes before `deposit.expiresAt` (nothing is sent from here): show `deposit.address` for the payer to
  pay from any Lightning wallet before then, when its price ends.
- -3 in the generated `ChainId` and "breez" in the venue lists. The quote and execute request types still list only
  live chains, so a Lightning quote request types once RAVN lists Lightning there (a later release).

### Upgrading

- Nothing to change.

## @ravnexchange/sdk 0.4.38

Paxos Labs' Transit: USDG between Ethereum, Arbitrum and Robinhood Chain. 0.4.37 and older refuse its swaps: "The
approval names a spender RAVN doesn't route through" (and its order sends ETH, LayerZero's message fee, on a token
sale, which they also refuse).

### Added

- Transit's station in the check (`checkExecution`), with its `submitOrder` read: the token and amount it takes (the
  swap's, within its amount), the receiver (the swap's destination), no fee inside the order (RAVN's goes beside
  it), and the coin it sends held to a message fee (at most 0.005 ETH). Any other call to the station is refused.
- "transit" in the generated types' venue lists.

### Upgrading

- Nothing to change.

## @ravnexchange/sdk 0.4.37

### Added

- The wallet check knows Ink as a source of Circle's CCTP burn, for RAVN's CCTP venue from Ink. From Ink the burn must
  be a fast transfer (finality 1000: Ink's standard one waits ~30 min for Ethereum); from the other four sources it
  stays standard (2000). A fast burn's fee limit may also be 3 bp of the amount above the 5 USDC (Circle's fast fee
  from Ink is 2 bp); still at most a quarter of the burn. Every other check on the burn is unchanged. 0.4.36 refuses a
  burn from Ink, so RAVN's API offers CCTP from Ink only to 0.4.37+.

## @ravnexchange/sdk 0.4.36

### Added

- The wallet check knows Ink as a destination of Circle's CCTP burn (CCTP domain 21), for RAVN's CCTP venue into Ink.
  Every other check on the burn is unchanged. 0.4.35 refuses a burn into Ink ("isn't one a CCTP burn delivers to"), so
  RAVN's API offers CCTP into Ink only to 0.4.36+.

## @ravnexchange/sdk 0.4.35

### Added

- The wallet check knows Circle's CCTP burn, for RAVN's CCTP venue (USDC to USDC from Polygon, Avalanche, HyperEVM and
  Monad). It holds every field of the burn: the swap's USDC within its amount, the destination chain the swap quoted,
  the destination wallet (into Solana, that wallet's USDC account), no named caller, standard finality, Circle's fee
  limit at most a quarter of the burn and 5 USDC, and Circle's delivery request as the only hook data. RAVN offers its
  CCTP routes only to 0.4.35+.
- `SwapIntent.outputChainId`: the chain the swap delivers on. `RavnClient` remembers it for every quote it fetches; pass
  it yourself when you call `checkExecution` directly. A CCTP burn without it is refused.

### Upgrading

- Nothing to change if you use `RavnClient`. If you call `checkExecution` yourself, add `outputChainId`.

## @ravnexchange/sdk 0.4.34

### Changed

- The wallet check knows Fynd's new routers. Fynd replaced its router on every chain RAVN routes it on, on 16 Nov 2026,
  with no notice, and its API now builds every swap to the new one. 0.4.15–0.4.33 refuse those swaps, so RAVN
  offers Fynd only to 0.4.34+. The old routers are refused.

### Upgrading

- Nothing to change: upgrade to get Fynd's routes back.

## @ravnexchange/sdk 0.4.33

### Added

- `@ravnexchange/sdk/bitcoin`: `satsConnectHandlers` and `unisatHandlers` now also return `signBitcoinPsbt`
  for Layerswap from Bitcoin. It signs every input of the PSBT and never broadcasts; RAVN sends it. sats-connect
  returns its signed PSBT as is, and Unisat's signed PSBT is converted from hex to base64.

### Upgrading

- Using these helpers? Spread them into executeAndTrack's handlers and set `signBitcoinPsbt: true` (with
  `broadcastViaRavn: true`) on getQuote; there's no handler to write. Already wrote your own `signBitcoinPsbt`?
  Put it after the spread so yours still wins, or drop it.

## @ravnexchange/sdk 0.4.32

### Added

- `GetQuoteParams.signBitcoinPsbt`: set it, with `broadcastViaRavn`, when your app signs the Bitcoin PSBTs
  RAVN builds (executeAndTrack's `signBitcoinPsbt` handler). RAVN offers Layerswap from Bitcoin only on
  quotes that set it, so an app on 0.4.31+ that never wired the handler isn't handed a route it can't sign.

### Upgrading

- Already passing `signBitcoinPsbt` to executeAndTrack (0.4.31)? Also set `signBitcoinPsbt: true` on getQuote,
  or RAVN stops offering you Layerswap from Bitcoin. Otherwise nothing to change.

## @ravnexchange/sdk 0.4.31

Layerswap from Bitcoin: RAVN builds the payment as a PSBT carrying Layerswap's memo, your user's wallet
signs it, and RAVN sends it. RAVN offers this route only to 0.4.31+ (older versions refuse it before
anything is signed).

### Added

- `signBitcoinPsbt` in `executeAndTrack`'s handlers: sign (don't broadcast) a Bitcoin TRANSACTION's
  `transaction.psbt` and return it signed (PSBT base64, or the signed transaction hex); executeAndTrack
  posts it to `submitTransaction`. Without it, such an execution is refused, never broadcast.
- The check (`checkExecution`) for that PSBT: one payment to Layerswap's pinned Bitcoin wallet, one
  zero-value OP_RETURN carrying a Layerswap memo, at most the quote's fee cap to RAVN's fee wallet,
  the rest back to the sender from the sender's own coins; payment and fee are exactly the quoted
  amount. A newer Layerswap wallet only through `allowContracts[-1]`.

### Upgrading

- Nothing to change unless you quote from Bitcoin with `broadcastViaRavn: true`: then pass
  `signBitcoinPsbt` from a native SegWit (bc1q…) wallet.

## @ravnexchange/sdk 0.4.30

Ink (Kraken's chain, id 57073). 0.3.0–0.4.29 refuse Ink executions with "This SDK version doesn't know
chain 57073"; this release knows the venue contracts RAVN routes through there.

### Added

- Ink in the check (`checkExecution`): 0x AllowanceHolder, Relay's depository, approval proxies and
  routers (the routers as transaction targets only, as everywhere), Across's SpokePool and periphery,
  Layerswap's depository, Nordstern's guard, and OKX's router and approval contract, each with code on
  Ink. Nothing else is accepted there, including contracts other venues use on every other chain.

### Upgrading

- Nothing to change. Update before you offer Ink to your users.

## @ravnexchange/widget-connector 0.1.5

The widget can follow your page's light/dark toggle without reloading.

### Added

- `bridge.updateConfig(config)`: merges `config` into the bridge's config and sends it to the running
  widget as a `bridge:config` message, and the widget re-applies its theme. Only the theme changes live;
  `apiKey` and the starting pair are read once, when the widget starts. A reloaded iframe's handshake
  gets the merged config, `apiKey` included. A field set to `undefined` is cleared, except `apiKey`, which
  an update can replace but never clear. A value `postMessage` can't send, such as a function, throws and
  leaves the config as it was.
- `RavnWidgetConfig` and `RavnWidgetColors`: the fields the widget reads (colours, `appearance`, per-mode
  `light`/`dark` colours, radii, font, starting pair, `apiKey`), typed and documented.

### Upgrading

- Nothing to change: `config` still takes any `Record<string, unknown>`, and the protocol version stays
  "1". A widget that doesn't know `bridge:config` ignores it.

## ravnexchange (Python) 0.1.8

An execute can be asked again without building twice, as in `@ravnexchange/sdk` since 0.2.1. Merging
publishes it to PyPI (`.github/workflows/publish-python-sdk.yml`).

### Added

- `ExecuteParams.idempotencyKey`, sent as the `Idempotency-Key` header (never in the body): any unique
  value per swap attempt, such as `str(uuid.uuid4())`, and a new one for each answer to an `AUTHORIZE` step
  (Hinkal), which is an execute of its own: one key sent with a different request is refused. Calling `execute` again with the same key and
  request within a day returns the first answer instead of building again, so an execute whose answer was
  lost (a network error, a rate limit, `UNAVAILABLE`) is safe to ask again; at a deposit venue that's the
  difference between one deposit address and two. A key that isn't 1-255 printable ASCII characters
  without spaces raises `RavnApiError("INVALID_REQUEST")` before anything is sent. RAVN's partner
  dashboard counts swaps executed without one.

### Upgrading

- Nothing to change; without `idempotencyKey`, `execute` sends what it always has.

## @ravnexchange/sdk 0.4.29

Warnings in the console while you build, for three mistakes RAVN's server can't see from its side. Each one
can cost you the fee your share is paid from, and none of them throws, so they were easy to miss. Quiet when
`process.env.NODE_ENV` is `"production"` or `"test"` (a production build, a jest or vitest run).

### Added

- **RAVN's fee wasn't sent** by `executeAndTrack`: the wallet's receipt for the swap came back empty or failed,
  your user declined the fee's own transaction, or the fee went in a batch the wallet named by an id rather than
  an on-chain hash. Said the moment it happens, with the reason. The swap still runs; `feeError` in the result is
  the same thing, as before. Not said when the fee went out and only its receipt wasn't seen: its hash rides on
  the status polls, which is how RAVN proves it.
- **A fee transaction never reported**: a swap whose fee is a transaction of its own (`execution.fee.transaction`)
  succeeded, and in the 10 minutes after, no status poll for it carried a `txHash`. RAVN keeps such a swap open for
  a poll that brings the fee's hash, so a `useRavnStatus` given `txHash` once the fee confirms is fine. For
  integrations that send swaps themselves rather than through `executeAndTrack`.
- **A swap built and never tracked**: `execute()` answered with a swap, and in the next 10 minutes this client
  made no `getStatus`, `submitSignature` or `submitTransaction` call for its quoteToken. Said once per process.
  Ignore it if you track swaps on your server or with another client. A swap `executeAndTrack` is tracking is
  never warned on, however long the wallet takes, nor one it never sent (declined, stopped, or only its approval
  out); one it hands back unfinished (polling off, a deposit it didn't send, a stop after the swap went out, or a wallet that can't say whether it did) is
  yours to track from then.
- `RavnClientConfig.devWarnings`: `false` turns the warnings off, `true` keeps them on in production and tests too.

### Upgrading

- Nothing to change. Nothing is sent anywhere: the warnings are `console.warn` on your side only, a warning never
  throws into a swap (not even a `console.warn` that throws), and the timers behind them never keep a Node, Bun or
  Deno process alive. A server that doesn't set `NODE_ENV=production` will print them; set it, or pass
  `devWarnings: false`.

## @ravnexchange/sdk 0.4.28

Optional wallet add-ons: ready-made `executeAndTrack` handlers with the checks RAVN's own app makes.
Nothing changes for handlers you write yourself, except a Solana swap when you also pass
`sendSolanaTransaction` (below).

### Added

- `@ravnexchange/sdk/viem` (`viemHandlers`): handlers for a viem wallet client (wagmi's
  `getWalletClient` too). No viem import at runtime. It switches the wallet to the swap's chain and
  reads it back; sends every transaction with a gas limit (RAVN's, else 1.5× an estimate tried 3
  times, refusing with nothing sent if it never estimates); skips an approval the allowance already
  covers; refuses before an approval when the wallet can't also pay the swap's gas ("needs about X
  more ETH"); and puts an approval and the swap in one wallet confirmation (EIP-5792) where the wallet
  and RAVN's `batch` allow it and the batch simulates cleanly, else sends them one by one.
- `@ravnexchange/sdk/solana` (`solanaHandlers`, `simulateOrThrow`, `confirmSolanaBroadcast`):
  simulates each transaction before the wallet sees it, and re-sends a broadcast one every 2 s until
  it lands at `confirmed` (up to 2 minutes), calling it expired only on proof from the finalized
  chain. Pass `VersionedTransaction` from your app's own `@solana/web3.js` (1.87+ or 3.x): the add-on
  never loads it, so your bundle carries one copy, and installing this version never changes yours.
- `@ravnexchange/sdk/bitcoin` (`satsConnectHandlers`, `unisatHandlers`): `sendBitcoinPsbt` for
  Xverse (sats-connect) and Unisat (or a wallet with its signPsbt and pushPsbt). No dependencies.
- `batchApprovals` handler flag: `sendCalls` may resolve `null` ("this wallet can't batch these,
  nothing was sent"), and the calls then go one by one. With it, an approval rides in the swap's
  confirmation even with no fee, where RAVN's `batch` allows. Off by default.
- `preflight(txs)` handler: called with the transactions about to go out one by one (approvals, then
  the swap) before the first is sent; reject to stop with nothing sent.
- `SentUnclearError`: a handler rejecting with it (the wallet took the swap but never said how it
  ended) gets an `ExecuteAndTrackError` (`FAILED`) with every hash in `partial`, the swap's too when
  the error names it, and `partial.sentUnclear`, instead of its own error as if nothing was sent.
- Each add-on is its own import (`@ravnexchange/sdk/viem`, `/solana`, `/bitcoin`). Plain Node ESM
  without a bundler imports `@ravnexchange/sdk/dist/viem.js` (`solana.js`, `bitcoin.js`) instead.

### Changed

- A Solana swap (a TRANSACTION without `submit`) goes to `sendSolanaTransaction` when you pass one,
  instead of `sendTransaction` as `{ serialized }`. Without it, nothing changes.

### Upgrading

- Nothing to do. If you pass `sendSolanaTransaction` (for `sendDeposit`), it now also sends Solana
  swaps: it signs and sends a base64 transaction either way.
- `sendCalls`' type now allows `null`: code that calls a handler object's `sendCalls` itself, typed
  as `ExecuteAndTrackHandlers`, must handle it.

## @ravnexchange/sdk 0.4.26

`executeAndTrack` stops a swap before money is lost: after a failed approval, and before a deposit
too close to its deadline.

### Changed

- An approval whose receipt says it failed stops the swap: it rejects with an `ExecuteAndTrackError`
  (`FAILED`, the approval's hash in `partial.approvalTxHash`) instead of sending a swap that would
  fail and cost gas. A failed `approval.reset` stops it too (its hash in `partial.resetTxHash`; no
  approval is sent). On a signed order, nothing is signed. A receipt that doesn't say (`null`, no
  status) goes on as before.
- With `sendDeposit`, a deposit due by `deposit.expiresAt` isn't sent with under 2 minutes of it
  left, or with an `expiresAt` it can't read: it rejects before anything is sent, where it used to
  be sent, or come back as `depositNotSent` for you to send.
- A Hinkal deposit, with or without `sendDeposit`, isn't sent after 8 minutes of its 10-minute
  window.
- An `ExecuteAndTrackError`'s message starts with "executeAndTrack:" once, not twice.

### Upgrading

- Your handlers are called as before. With `sendDeposit`, a deposit under 2 minutes from its
  deadline now rejects: send nothing, and get a fresh quote.

## @ravnexchange/sdk 0.4.25

Chainflip from Ethereum and Arbitrum will run as a **vault swap** — one call to Chainflip's Vault instead of a
transfer to a deposit address — once RAVN turns it on; this release is what lets a wallet sign one. 0.4.24 and older refuse it: "The swap goes to a contract RAVN doesn't route
through".

### Added

- Chainflip's Vault on Ethereum and Arbitrum in the check (`checkExecution`), with both of its swap calls read:
  `xSwapNative` (the coin it sends, within the swap's amount) and `xSwapToken` (the token and amount it pulls,
  and the approval naming the Vault). Either way two addresses are held: the destination Chainflip will pay,
  and — inside the swap's own terms (`cfParameters`) — where a swap that never fills is refunded, which must
  be the wallet that signs. A vault swap also carries RAVN's commission in those terms, where a deposit channel
  kept it on Chainflip's own chain, so the broker account is pinned to RAVN's and its commission — the broker's
  and every affiliate's together — is held to at most 1%. That commission **is** RAVN's fee on these swaps, so a fee
  paid beside the swap is refused outright: one fee, under one ceiling, never two. The options RAVN never asks for — a refund message,
  instalments, a boost fee — are refused rather than skipped, and nothing may trail the fields it reads. Chainflip carries each chain's address in its own form, so the destination is read
  as 20 raw bytes for an EVM payout, 32 for a Solana one, and the address text for Bitcoin. The terms' version
  byte is pinned, so a layout this version hasn't read is refused rather than misread.

### Upgrading

- Upgrade before RAVN turns vault swaps on, or Chainflip swaps from Ethereum and Arbitrum will be refused on
  0.4.24 and older. Nothing in your own code changes. Chainflip swaps whose SOURCE is Bitcoin or Solana are
  unaffected either way: they keep their deposit channels.

## @ravnexchange/sdk 0.4.24

Khalani, cross-chain stablecoin orders on Ethereum, Arbitrum, Base, Polygon and Robinhood Chain. 0.4.23 and
older refuse its swaps: "The approval names a spender RAVN doesn't route through".

### Added

- Khalani's deposit contracts in the check (`checkExecution`), with its deposit read: the token and amount it
  takes, the payout (the swap's destination) and the refund (the wallet that signs).
- "khalani" in the generated types' venue lists.

### Upgrading

- Nothing to change.

## @ravnexchange/sdk 0.4.23

Fly Trade on Elysium (99901). 0.4.14–0.4.22 refuse Fly's swaps there: "The approval names a spender
RAVN doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't route through"
on a HYPE sell.

### Added

- Fly Trade's contract on Elysium in the check (`checkExecution`).

### Upgrading

- Nothing to change.

## @ravnexchange/sdk 0.4.22

With `call.exactAmount`, your user sends only what the amount takes: `inputAmount` is the most they
send, and the quote's `input.amount` what they send.

### Added

- `inputAmount` on each alternative and streamed price.
- The generated types follow RAVN's API of 2026-11-11.

### Upgrading

- Nothing to change. Show your user `input.amount`, not `inputAmount`, on a call with `exactAmount`.

## @ravnexchange/sdk 0.4.21

Calls after the swap: `getQuote({ ..., call })` ends the swap with a call into a contract on the
output chain, such as a vault deposit for your user, instead of paying the output token to an address.
Only a contract and function RAVN has registered on your key; Relay and Across race it.

### Added

- `GetQuoteParams.call` and the `ContractCall` type: `target`, `data`, `amountAt`, `exactAmount`,
  `leftoverTo`.
- The generated types follow RAVN's API of 2026-11-10.

### Upgrading

- Nothing to change.

## @ravnexchange/sdk 0.4.20

Nordstern on Elysium (99901). 0.4.14–0.4.19 refuse Nordstern's swaps there: "The approval names a
spender RAVN doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't route
through" on a HYPE sell.

### Added

- Nordstern's guard contract on Elysium in the check (`checkExecution`).

### Upgrading

- Nothing to change.

## @ravnexchange/sdk 0.4.19

FlowRouter (flowrouter.xyz) on Robinhood Chain. 0.3.0–0.4.18 refuse every FlowRouter swap: "The approval
names a spender RAVN doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't
route through" on an ETH sell or a token your user already approved. This release knows FlowRouter's
router.

### Added

- FlowRouter's router (`0x8Ad6…fdF2`, Robinhood Chain only) in the check (`checkExecution`): the
  contract a FlowRouter swap calls and the spender its approval names.
- A FlowRouter swap must take the token being swapped (the zero address for an ETH sell, with exactly
  the ETH sent), more than 0 and at most the swap's amount, in its one swap call: the router pulls what
  its call says, and reads 0 as the sender's whole balance. Anything else to the router is refused.
- The API's types list `"flowrouter"` in `onlyVenues`/`excludeVenues` and Elysium (99901) in the
  quote's chains.

### Upgrading

- Nothing to change. Update to get FlowRouter's Robinhood prices once RAVN switches it on.

## @ravnexchange/sdk 0.4.18

OKX on Elysium (99901). 0.4.14–0.4.17 refuse OKX's swaps there: "The approval names a spender RAVN
doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't route through" on a
HYPE sell.

### Added

- OKX's router and approval contract on Elysium in the check (`checkExecution`), each with code there.

### Upgrading

- Nothing to change. Update before you offer Elysium to your users.

## @ravnexchange/sdk 0.4.17

The response types are now generated from RAVN's API spec
([app.ravn.exchange/openapi.json](https://app.ravn.exchange/openapi.json)) instead of copied by
hand, so a field RAVN adds reaches the SDK by regenerating it. Every type keeps exactly its 0.4.16
shape and export name. API changes are listed at [docs.ravn.exchange/changelog](https://docs.ravn.exchange/changelog).

### Changed

- Your editor shows the API's own field descriptions: short, with a link to the guide for the rest.
- Hovers show `ExecutionDTO`'s and `RecoverDTO`'s members, and nested fields (`quote.venue`,
  `quote.input.token`), as their full shape rather than by name, and so do error messages, for
  `QuoteDTO` and the other object types too.
- If you added fields to an SDK type with `declare module "@ravnexchange/sdk"`, they reach that type
  but no longer its uses inside another (`interface VenueDTO { tier?: number }` types `venue.tier`
  on a `VenueDTO`, not `quote.venue.tier`). Extend the type instead.
- Request params (`GetQuoteParams` and the rest) are unchanged: they take any chain or venue id, so
  a new chain or venue needs no upgrade.

## @ravnexchange/sdk 0.4.16

`getQuoteStream` reports a new event, `preview`: an early price from RAVN's own multi-step route, about a
second before its `settled`.

### Added

- `QuoteStreamEvent` `{ type: "preview", venueId, quotes }`. Show it like `settled`; that venue's next
  `preview` or its `settled` replaces it. Like every streamed price, it's a price to show, not to execute.

### Upgrading

- Nothing to change at runtime: older versions ignore the line and miss nothing. If your code switches over
  `QuoteStreamEvent` and checks that every case is handled, add a `preview` case.

## @ravnexchange/sdk 0.4.15

Fynd (docs.fynd.xyz) on eight chains. 0.3.0–0.4.14 refuse every Fynd swap: "The approval names a spender
RAVN doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't route through" on
an ETH sell or a token your user already approved. This release knows Fynd's routers, and RAVN's API offers
Fynd's routes only to this version or later, or to a caller that names `fynd` in `onlyVenues`.

### Added

- Fynd's router on Ethereum, Base, Arbitrum, BNB, Polygon, Unichain, Robinhood Chain and Arc in the check
  (`checkExecution`): the contract a Fynd swap calls and the spender its approval names.
- A Fynd swap must take the token being swapped, at most the swap's amount (an ETH sell: exactly the ETH
  sent): the router pulls what its call says, so an allowance your user already gave it is held to this
  swap. Only its three plain swap calls are let through, not those drawing on a balance in the router.

### Upgrading

- Nothing to change. Update to get Fynd's routes: RAVN's API leaves them out for older versions.

## @ravnexchange/sdk 0.4.14

Elysium (Kinetiq's chain on HyperEVM, id 99901). 0.3.0–0.4.13 refuse Elysium executions with "This SDK
version doesn't know chain 99901"; this release knows the venue contracts RAVN routes through there.

### Added

- Elysium in the check (`checkExecution`): 0x AllowanceHolder, KyberSwap's router, and Relay's
  depository, approval proxies and routers (the routers as transaction targets only, as everywhere),
  each with code on Elysium. Nothing else is accepted there, including contracts other venues use on
  every other chain.
- RAVN's fee on a HYPE sell on Elysium is accepted as WHYPE minted to RAVN's fee wallet (`depositTo`),
  as on Robinhood Chain and Arbitrum.

### Upgrading

- Nothing to change. Update before you offer Elysium to your users.

## @ravnexchange/sdk 0.4.13

Relay's routers run any calls for anyone, so an allowance to one could be taken by anyone. The check
now accepts a Relay router only as the contract a swap calls (a coin sold through Relay), never as the
contract your user's tokens are handed to. Relay never asks for that: a token sold is approved or
authorized to its approval proxy or depository. No real swap changes.

### Changed

- An approval, a token permit, a Permit2 transfer, a USDC-style authorization (EIP-3009) or a deposit
  that names one of Relay's routers is refused ("… hands the user's tokens to a router anyone can
  call"), even if you list the router in `guard.allowContracts`.

## @ravnexchange/sdk 0.4.12

Relay's v3.2 contracts. Relay has built its swaps with them since 25–26 Oct 2026, and every earlier
version with the check (0.3.0 on) refuses those swaps: "The approval names a spender RAVN doesn't route through" when your user sells a
token through Relay, "The swap goes to a contract RAVN doesn't route through" when they sell a coin
(POL, ETH, …) that Relay swaps on the way. Relay bridging the same token still passes.

### Fixed

- Relay's v3.2 approval proxy (`0x5567954cd026cebfe486062cb75848e0f1c12e58`) and router
  (`0x0729e2a4716d9f7dd17858d5d504426d228697f7`) in the check on every chain it knows, and Linea's
  own pair (`0xe4dfbd5e6784db1058124e2c87554c0591f0fb7b`, `0x6328ea02d28131e58b28e55c6258258a30d90e05`)
  on Linea.

### Upgrading

- Nothing else changes. Until you can upgrade, pass the proxy and router for each chain you serve
  (Linea's own pair on Linea) in `new RavnClient({ guard: { allowContracts: { [chainId]: ["0x…", "0x…"] } } })`.

## @ravnexchange/sdk 0.4.8

Every call now says which SDK sent it, so RAVN's partner dashboard will be able to tell you when your
SDK is out of date (a new venue's swaps are refused by a version that doesn't know its contract).

### Added

- An `x-ravn-sdk` header on every request: `@ravnexchange/sdk/0.4.8`. RAVN's API has accepted it
  from browsers since 28 Oct 2026. Nothing else changes.

### Upgrading

- If you call RAVN through your own proxy, pass `x-ravn-sdk` on to RAVN (and `Idempotency-Key`, as
  before): without it your dashboard won't be able to see your SDK version.
- If that proxy is on another origin than your app and lists the headers it allows
  (`Access-Control-Allow-Headers`), add `x-ravn-sdk` there, or the browser refuses every call. Until
  you can, drop the header in your own `fetch` (the SDK hands it a plain object):

  ```ts
  new RavnClient({
    fetch: (url, init) => {
      delete (init?.headers as Record<string, string>)?.["x-ravn-sdk"];
      return fetch(url, init);
    },
  });
  ```

## @ravnexchange/sdk 0.4.7

Metric (metric.xyz) on Robinhood Chain. 0.3.0–0.4.6 refuse every Metric swap: "The approval names a
spender RAVN doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't route
through" on an ETH sell or a token your user already approved. This release knows Metric's router.

### Added

- Metric's MetricOmmSimpleRouter (`0x0220…9aB7`, Robinhood Chain only) in the check
  (`checkExecution`): the contract a Metric swap calls and the spender its approval names.
- A Metric swap must take the token being swapped (Robinhood's WETH for an ETH sell, paid with the
  ETH sent), at most the swap's amount, in one swap call: the router pulls what its call says, so an
  allowance your user already gave it is held to this swap. Only its swap, alone or beside an unwrap
  to ETH, is let through.

## @ravnexchange/sdk 0.4.6

### Added

- **`venue.logoUrl`** on a quote, each alternative, each streamed price and each entry in `hops`:
  the venue's logo, the image RAVN's own app shows for it. Absent when RAVN has none. The new
  `VenueDTO` type names the shape.

## @ravnexchange/sdk 0.4.5

Route (route.fun) on Robinhood Chain. 0.3.0–0.4.4 refuse every Route swap: "The approval names a
spender RAVN doesn't route through" on a token sell, "The swap goes to a contract RAVN doesn't route
through" on an ETH sell or a token your user already approved. This release knows Route's contract.

### Added

- Route's RouteEntry (`0x15dB…15BE`, Robinhood Chain only) in the check (`checkExecution`): the
  contract a Route swap calls and the spender its approval names. Verified on Sourcify.
- A Route swap must take the token being swapped, and at most the swap's amount: RouteEntry pulls
  what its order says, so an allowance your user already gave it is held to this swap.

## @ravnexchange/sdk 0.4.4

### Added

- **`transaction.gasLimit`** on a `TRANSACTION` execution (and `gasLimit` on the swap's entry in
  `calls`): the gas limit to send the swap with, in gas units as a decimal string. RAVN runs the swap
  from your user's wallet (`userAddress`) after its approval and adds 50%, as RAVN's own app does.
  Send it as the limit: ethers (v5 and v6) takes `gasLimit` as is; viem/wagmi need
  `gas: BigInt(tx.gasLimit)`. A wallet left to estimate adds little or no headroom (MetaMask none),
  and a swap whose route costs a bit more by the time it lands runs out of gas. Absent when RAVN
  couldn't measure it (the wallet doesn't hold the input yet, zkSync, Tempo, Monad, a slow node), when
  it's more than a transaction may carry (the block's limit, or 2^24), or when your user couldn't cover
  it and the approval at twice today's gas price: the wallet estimates it then, as before. A Max sell
  of the chain's coin sent with it must leave `gasLimit` × the wallet's max fee unspent.
- `executeAndTrack` hands it to your `sendTransaction` with the rest of the swap (`TxLike.gasLimit`).
  A batch (`sendCalls`, EIP-5792) carries no gas limit, so RAVN marks a swap measured above 400k gas
  as not batchable (`batch: false`), and `executeAndTrack` then sends it on its own.

### Changed

- The wallet check holds `calls` to the swap's `gasLimit` too: each call's must be the field's it
  comes from (none on an approval or a fee).

## ravnexchange (Python) 0.1.7

Hinkal for Python integrators, as in `@ravnexchange/sdk` 0.4.1. Merging publishes it to PyPI
(`.github/workflows/publish-python-sdk.yml`).

### Added

- `GetQuoteParams.authorizeSteps`, and `ExecuteParams.authorization` / `signature` to answer an
  `AUTHORIZE` step. Never sent on their own.
- `RavnClient.recover(params, user_address)` (POST /v1/recover, `RecoverParams`) and
  `recover_stuck_funds(client, status_ref, user_address, sign_message, sign_typed_data,
  switch_chain=None)`, which runs the whole recovery and returns what was sent back (amounts before
  Hinkal's recovery fee). Every answer goes through `check_recovery` first, the TS client's
  `checkRecovery`: a read-only session, or a `RecoverStuckBridgeBalance` / `WithdrawStuckUtxos` on a
  chain Hinkal runs on, of one token, back to `user_address` alone; anything else raises
  `UnsafeExecutionError` before it's signed. Same limits per run: one session, up to 8 recoveries on
  one chain, each kind and token once.
- `check_authorize(execution, intent)`, the TS client's `checkAuthorize`: run it on each `AUTHORIZE`
  step before signing. Step 1 must be a read-only Hinkal session; step 2 a `PrivateSendBridge` order
  in Hinkal's domain on the input chain, for the input token, at most the input amount, paying
  exactly one recipient, your `destinationAddress`. `intent` is the dict you quoted with.
- `check_hinkal_deposit(execution, intent)`, the TS client's check of Hinkal's `TRANSACTION`: run it
  before sending anything. Hinkal's `prooflessDeposit` of the input token alone (the zero address
  for the coin), at most the input amount; on a token sell, `approve()` of that token to Hinkal's
  contract, at most the input amount (and a reset to 0), its `spender`/`amount` fields matching its
  calldata; RAVN's fee only to RAVN's fee wallet, at most 1%; all of it within the input amount;
  `calls` exactly those transactions, in order.
- Also first published here: `onlyVenues` typed, from earlier TS-only releases (it already went
  through as a dict key).

### Fixed

- **Signatures go out as 0x hex.** `execute`, `recover` and `submit_signature` now send a
  `signature` (and `approvalSignature`) given as bytes, or as hex without `0x`, as `0x` hex. With
  eth_account 0.13 / hexbytes 1.x, `.signature.hex()` has no `0x` prefix, and RAVN refused it with
  `INVALID_REQUEST`.

## @ravnexchange/sdk 0.4.3

The check before the wallet reads three typed-data fields more strictly. Each refused answer could
only come from a tampered RAVN response, never from a real venue's: every real fixture still passes.

### Fixed

- **A field list is compared field by field** (a token's own permit or EIP-3009 authorization, and
  Hinkal's recoveries). It was compared as one joined string, so a single field whose type spelled
  out the rest (`{ name: "owner", type: "address,spender:address,…" }`) passed as the standard's
  list.
- **A recovery's `tokenAddress` must be a string.** `String()` of a one-element array is its element,
  so `[address]` passed.
- **A field type that isn't a string names no struct** when finding the struct a wallet signs: a
  missing, `null` or array type (`["Extra"]`) read as a struct of that name (`"undefined"`,
  `"null"`, `"Extra"`), hiding a second root.

## @ravnexchange/sdk 0.4.2

Arc (Circle's chain, id 5042). 0.3.0–0.4.1 refuse Arc executions with "This SDK version doesn't know
chain 5042"; this release knows Arc's venue contracts (2026-10-21): each has code on Arc and is
named by the venue's own API, and every one but Layerswap's and Garden's was also seen in real RAVN
/v1/execute builds on Arc (those two weren't built: building opens an order, and Garden quotes nothing
on Arc yet).

### Added

- Arc in the check (`checkExecution`): Relay (the same depository and routers as elsewhere), Across's Arc
  SpokePool (`0x9b4A…4A84`) and its own Arc periphery (`0xE791…a32c`: the one other chains use,
  `0x97CC…5fD4`, has no code on Arc and is refused there), Eco's portal, 0x AllowanceHolder and Permit2,
  KyberSwap, Fly, OKX (router `0x4E3b…bBE0`, approvals `0x2B98…61Af`), Layerswap's depository and
  Garden's Arc swap contracts. Mayan's forwarder, which has no code on Arc, is refused there.

## @ravnexchange/sdk 0.4.1

Hinkal for SDK users: say you can sign its steps, and get back what a failed Hinkal swap left behind.

### Added

- `GetQuoteParams.authorizeSteps`: your execute flow answers AUTHORIZE steps (`executeAndTrack` does,
  given `signMessage` and `signTypedData`). RAVN races Hinkal on a confidential quote only with it (or
  `onlyVenues` naming `"hinkal"`), so an SDK that can't answer those steps never gets one. Sent as given
  by `getQuote` and `getQuoteStream`.
- **Recovery** of what a failed Hinkal swap left at Hinkal (Hinkal never refunds on its own):
  `client.recover({ statusRef, authorization?, signature? }, { userAddress })` (POST /v1/recover,
  answering `RecoverDTO`: `sign`, `done` or `nothing`), and `recoverStuckFunds(client, { statusRef,
  userAddress }, { signMessage, signTypedData, switchChain? })`, which runs it: the read-only session,
  then each recovery, looking again after each until nothing is left, resolving to what came back.
- **The check covers it** (`checkRecovery`, run by `recover`): the session is read-only, and a recovery
  is `RecoverStuckBridgeBalance` or `WithdrawStuckUtxos` with Hinkal's own fields, in Hinkal's domain on
  a chain Hinkal runs on, of one token, sent back to `userAddress` (from your own wallet connection,
  never a RAVN answer) and nowhere else. `recoverStuckFunds` signs one session and up to 8 recoveries,
  all on one chain, each (kind, chain, token) once: offered one again, it stops with what came back.

### Changed

- `executeAndTrack` counts the deposit's 10 minutes from when the order step (the second AUTHORIZE)
  arrives, when Hinkal priced its route, not from the order's answer: that's the window RAVN holds it to.

## @ravnexchange/sdk 0.4.0, @ravnexchange/react 0.1.9

Private swaps through Hinkal. Before Hinkal's swap can be built, the paying wallet signs twice (a
read-only Hinkal session, then the order), and `execute()` answers each with a new `executionType:
"AUTHORIZE"`. 0.3.x refuses that answer as a type it doesn't know, safely; this release completes the
swap. Signing moves no funds: the deposit transaction that follows does.

### Added

- `AuthorizeDTO`: `{ executionType: "AUTHORIZE", quoteToken, authorization, sign, expiresAt, step, steps }`,
  `sign` being `{ method: "personal_sign", message }` or `{ method: "eth_signTypedData_v4", typedData }`.
  Have the paying wallet sign it, then call `execute()` again with `{ quoteToken, authorization,
  signature }` (and a new `idempotencyKey`) before `expiresAt`, until a TRANSACTION comes back; send that
  within 10 minutes. `ExecuteParams` gains `authorization` and `signature`.
- **The check covers it** (`checkExecution`): the `personal_sign` must be exactly a read-only Hinkal
  session (`Authorize Hinkal session` / `Session ID` / `Public Key`, nothing more; Hinkal's normal mode,
  "This signature can also be used to submit transactions.", is refused: its key can move funds). The
  typed data must be a `PrivateSendBridge` order in Hinkal's own domain (`name: "Hinkal Enclave"` and the
  input chain, no contract), on the input chain, for the input token (the coin as the zero address),
  paying exactly one recipient at most the input amount: your `destinationAddress` (without one, the
  user's own wallet). An AUTHORIZE is checked even when marked sandbox. Not checked: the bridge call in
  the order's route (`quote`), which Hinkal runs as given; as with any venue, what pays out once funds
  are inside it (README, "What that guarantees").
- Hinkal.sol (`0x7cb6…Cfa4`) on Ethereum, Base, Arbitrum, Polygon, BNB Chain and Robinhood Chain, known
  only to a TRANSACTION depositing into it (`prooflessDeposit` of the input token alone, at most the
  input amount, read from the calldata) and to its approval; never to a signature.
- **`executeAndTrack()` signs each step itself**: `signMessage` for the session, `signTypedData` for the
  order (after `switchChain(inputChainId)`, when you pass it), each answer an `execute()` of its own, then
  sends the approval, the deposit and RAVN's fee as for any TRANSACTION. One session and one order per
  swap: a second of either is refused. It refuses to sign or answer a step past its `expiresAt`, and to
  send the approval or the deposit more than 10 minutes after the order was asked for. New optional
  handlers `signMessage(message)` and `switchChain(chainId)`.

### Fixed

- **Typed data whose `types` sign another struct than its `primaryType` is refused**, on every signature
  (SIGNATURE executions too). ethers' `signer.signTypedData(domain, types, value)` ignores `primaryType`
  and signs the struct `types` makes the root, so a tampered answer could pass the check as a one-time
  Permit2 transfer while ethers signed an unlimited Permit2 allowance to anyone. `primaryType` must now
  be the one struct in `types` no other references. Every real answer from RAVN's venues already is.
- **A token's own permit (EIP-2612) or EIP-3009 authorization must sign exactly the standard's fields.**
  The token verifies these itself, and DAI's `Permit` of the same name (`holder, spender, nonce, expiry,
  allowed`) passed as one while signing an unlimited, never-expiring allowance. Every real answer from
  RAVN's venues already signs the standard's fields.

### Changed

- **`client.execute()` returns `ExecutionDTO | AuthorizeDTO`**, and `checkExecution`/`verifyExecution`
  take either. Code that tests `executionType` before reading a type's fields compiles as it is; an
  `else` that assumed DEPOSIT, or passing the answer where an `ExecutionDTO` is required, needs
  `executionType !== "AUTHORIZE"` first.
  `ExecuteAndTrackResult.execution` is still an `ExecutionDTO`, the swap itself.
- **react:** `useRavnExecute` types its answer as whatever the installed SDK's `execute()` returns (from
  0.4.0, an `AuthorizeDTO` too). It still signs nothing: branch on `executionType`.

## @ravnexchange/sdk 0.3.2

On Solana, the check before the wallet can now simulate. Pass your Solana RPC and `execute()` runs every
Solana transaction there before handing it back, so the transfers a venue program's own instruction
would make (Jupiter, Relay, Mayan, 0x, OKX, Garden), which can't be read from the transaction, are
checked too, as the chain stands when `execute()` runs.

### Added

- `RavnClientConfig.guard.solanaRpcUrl` (`GuardOptions`): your Solana RPC (Agave 2.3+). `execute()`
  then simulates each Solana transaction there (one `simulateTransaction` call, ~150–400 ms) and throws
  `UnsafeExecutionError` unless it succeeds and every transfer out of the user's wallet and token
  accounts, counted in order, stays within the input token up to the input amount (plus what reached
  them earlier in the same top-level instruction) and at most 0.02 SOL of rent beside the network fee
  (selling SOL: plus the amount); none of the user's token accounts changes hands, closes to someone
  else or keeps an allowance; and the user's authority is used for no other token, system, stake or
  loader call. It also refuses when the RPC can't simulate or its answer is incomplete. Not covered: an
  amount that depends on a pool's state changing before the transaction lands (an exact-out swap's
  input, or a venue step paying into the user's account and spending from it again, which a shortfall
  would make draw on what the user already held of that token), and assets other than SOL and SPL
  tokens in the user's own accounts (lending or LP positions, compressed NFTs). Off unless you set it:
  without it, nothing changes from 0.3.1.
- `verifyExecution(execution, intent, options)`: `checkExecution` plus that simulation, for an
  execution you got another way.

## @ravnexchange/sdk 0.3.1, @ravnexchange/react 0.1.8

RAVN keys now come as a pair: a public key (`rvn_live_…`) for your app, browsers included, and a
secret key (`rvn_sk_…`) for your server, the only one that changes your fee, payout addresses or
webhook. See the API's Authentication page.

### Changed

- **`RavnClient` refuses a secret key in browser code** (throws at construction when `window` and
  `document` exist): pass your public key there. Servers are unaffected.
- `RavnErrorCode` gains `FORBIDDEN` (403): a public key where the secret key is needed, or a public
  key used from a site outside its allowed origins.
- **react:** `useRavnStatus` stops polling on `FORBIDDEN`, as on `UNAUTHORIZED`: retrying can't fix it.

## @ravnexchange/sdk 0.3.0

`execute()` checks what RAVN returns before it can reach a wallet. On EVM chains and Bitcoin, a
compromised or tampered answer can no longer use your integration to move more than the amount being
swapped (an allowance the user already gave the same venue contract elsewhere excepted). On Solana it
holds transactions to RAVN's venue programs and checks what their system and token instructions move;
a venue program's own instruction isn't read (see the README).

### Added

- **The check** (`checkExecution`, run by `RavnClient.execute`, so by `executeAndTrack` and
  `useRavnExecute` too): every transaction, approval, signature, Solana transaction and Bitcoin PSBT
  is held to the input token on the input chain, at most the input amount, venue contracts and
  programs RAVN routes through (a list per chain in this release), and RAVN's fee at most 1% to RAVN's
  own wallet. Throws `UnsafeExecutionError` (`code: "UNSAFE_EXECUTION"`) before anything is sent or
  signed. See the README's "The check before the wallet".
- `RavnClientConfig.guard`: `{ allowContracts }` to accept a venue's new contract before an SDK
  update, or `false` to turn the check off.
- `execute(params, { intent })` and `ExecuteAndTrackOptions.intent`: what the user asked to swap, for a
  quoteToken this client didn't fetch. Types `SwapIntent`, `GuardOptions`.

### Changed

- **`execute()` refuses a quoteToken this client didn't fetch unless you pass `intent`**, before calling
  the API. Quotes from `getQuote`/`getQuoteStream` (and their alternatives) on the same client are
  remembered, so the usual quote-then-execute flow needs no change. It also refuses a quote whose
  input token was given as a symbol rather than an address, and a quoteToken RAVN returned for two
  different requests.

## @ravnexchange/sdk 0.2.7

Every quote and route says what RAVN counts on it delivering, and each alternative whether RAVN
could have picked it, so you can choose a route the way RAVN does.

### Added

- **`expectedOutputAmount`** on `QuoteDTO`, `AlternativeQuoteDTO` and `PriceDTO`: the output
  RAVN counts on (base units). It equals the output for every quote that holds a minimum; for one
  that doesn't (`slippage.noMinimum`, Rift) it is the output less `slippage.expectedShortfallBps`.
  RAVN ranks on it less gas, so the order `alternatives` arrive in stays the closest match to RAVN's.
  Sorting on `outputAmount` instead can put a no-minimum route on top that RAVN ranked lower.
- **`slippage.expectedShortfallBps`** on `SlippageDTO`: that shortfall in bps, by swap size and
  whether both tokens are on RAVN's list (memes count as unlisted): 5 for a $1k+ swap of listed
  tokens, up to 100 under $100; 0 when the quote holds a minimum.
- **`pickable`** on `AlternativeQuoteDTO` (not `PriceDTO`): false for a preview-only price (while an executable route exists) and for a
  no-minimum route quoting more than 1% above every route that holds one, which RAVN lists but never
  picks. To choose a route yourself, pick among `pickable` ones on `expectedOutputAmount`.

### Upgrading

- The new fields are required on the types, so test fixtures typed as `QuoteDTO`,
  `AlternativeQuoteDTO`, `PriceDTO` or `SlippageDTO` need them added. Nothing else changes.
- The API sends the new fields from the matching ravn-mvp release. A client that validates
  responses strictly against an older copy of `openapi.json` (which sets `additionalProperties:
  false`) must refresh it.

## @ravnexchange/sdk 0.2.6

Show prices while RAVN's race runs. Nothing changes for code that doesn't call the new method.

### Added

- **`RavnClient.getQuoteStream(params, { onEvent, signal })`**: the quote `getQuote` returns, while
  `onEvent` hears each venue's prices as they land (`{ type: "venues", venueIds }`, then
  `{ type: "settled", venueId, quotes }` per venue; `quotes` are `PriceDTO`s, alternatives
  without a quoteToken, for display only). Uses the API's `stream: true`; an answer that isn't
  streamed (an older API, a proxy) is taken as a plain one. Types `PriceDTO`, `QuoteStreamEvent`,
  `QuoteStreamOptions`.

### Changed

- Type docs: `quoteToken` is usually a short id now; past `expiresAt`, execute re-prices the
  same route and goes ahead only if it still meets the minimum shown.

## @ravnexchange/sdk 0.2.5

`executeAndTrack` sends a TRANSACTION's swap and RAVN's fee in one wallet confirmation whenever
RAVN's execute says they may go together (`batch`), not only when the fee is a token.

### Changed

- **The fee batches when `batch` is true** (with a `sendCalls` handler): now also a coin sell's fee
  that RAVN takes as WETH minted to it (Fly Trade on Robinhood Chain and Arbitrum: the coin sent to
  WETH's `depositTo`), which its Transfer log proves inside the batch. One transaction carries the
  swap and the fee; its hash is the swap's `txHash` and `getStatus`'s `txHash` alike.
- **`batch: false` is followed too**: the fee goes as its own transaction after the swap's receipt,
  even a token fee. An execute answer without `batch` (older API) keeps 0.2.4's rule: a token fee
  batches, a coin fee never does.
- Type docs: the WETH fee on `fee` and `DepositFeeDTO`; the ~400k-gas guidance names the swap's call.

## @ravnexchange/sdk 0.2.4

`executeAndTrack` can send a DEPOSIT itself, RAVN's fee inside it, so you never build the fee
payment by hand on any route. Opt-in: without the new option nothing changes.

### Added

- **`ExecuteAndTrackOptions.sendDeposit`**: send a DEPOSIT from the ready-to-sign payload RAVN
  returns (0.2.2), then track it like any swap (polled to a terminal status, `txHash` set):
  - EVM `calls`: in one wallet confirmation through `sendCalls` when `batch` is true, else the
    deposit, its receipt, then RAVN's fee (a deposit that didn't succeed gets no fee). The fee's
    transaction is reported as `getStatus`'s `txHash`, as on a TRANSACTION.
  - Bitcoin `deposit.psbt` (the deposit and RAVN's fee output) through the new handler
    **`sendBitcoinPsbt(psbt)`**: sign, finalize, broadcast, return the txid.
  - Solana `deposit.transaction` (the deposit and RAVN's fee) through the new handler
    **`sendSolanaTransaction(serialized)`**: sign and send, return the signature, within about a
    minute of execute.
  A deposit it can't send comes back exactly as without the option (`feePayment`), with
  **`depositNotSent`** saying why: today a Bitcoin sender that isn't bc1q… (no PSBT), a Solana
  deposit with no RAVN fee (no transaction), a payload RAVN couldn't build in time, calls that
  aren't the deposit then the fee as given, no handler for its chain, or an execution type this
  version doesn't know. A sandbox deposit is never sent: its status is polled like any sandbox swap.
- **Turning it on**: send a deposit yourself only when the result has `depositNotSent`, or the user
  pays twice (a sandbox deposit has neither it nor `txHash`: it's never sent). Your
  `sendBitcoinPsbt` / `sendSolanaTransaction` should reject only when nothing was broadcast.

## @ravnexchange/sdk 0.2.3

`excludeVenues` and `onlyVenues` now cover every venue RAVN routes your funds through
(ravn-mvp #434). Types and docs only: no behaviour change in the client.

### Changed

- **`excludeVenues`**: an excluded venue is used nowhere in the route, including the steps of
  RAVN's multi-step routes (`compose`, and `relay` quotes with `hops`). A multi-step route that
  needs it isn't offered.
- **`onlyVenues`** no longer matches only the quote's `venue.id`: a multi-step route is offered
  only when its own id and every venue in its `hops` are listed, e.g. `["compose", "jupiter",
  "relay"]` or `["relay", "kyberswap"]`. RAVN's stablecoin route also needs `"0x_swap"` beside its
  hops (it sweeps the leftover). `["compose"]` alone now returns `NO_LIQUIDITY`.
- Venues that swap for you may still route through other venues of their own choosing, which
  neither list can reach: Layerswap (a Solana token often goes through Jupiter first), Relay,
  Rift, Across (when it swaps before or after bridging) and Mayan.

### Python (`ravnexchange`)

The same two comments updated in `client.py`; not republished (PyPI 0.1.6 predates `onlyVenues`).

## @ravnexchange/sdk 0.2.2

Executions come ready to sign, so you never build RAVN's fee payment yourself. Types only: no
behaviour change in the client.

### Added

- **`calls` and `batch`** on EVM `TRANSACTION` and `DEPOSIT` executions: every transaction to send,
  in order (`approval.reset`, `approval`, the swap, or the transfer of `deposit.amount` to
  `deposit.address`, then RAVN's fee), as `CallDTO` (`to`, `data`, `value`, `chainId`). Send each once
  the one before has succeeded (stop if one reverts), or all in one atomic wallet batch when `batch`
  is true (simulate first; send them one by one if that fails or the last call needs over ~400k gas).
- **`deposit.psbt`** on a Bitcoin `DEPOSIT` from a native SegWit (bc1q…) address: the deposit, RAVN's
  fee as a second output, and change back to your user's address, as a ready-to-sign PSBT (base64).
  Absent when it can't be built.
- **`deposit.transaction`** on a Solana `DEPOSIT` carrying RAVN's fee: the deposit and the fee as one
  unsigned transaction (base64), to sign and send within a minute.

## @ravnexchange/sdk 0.2.1

`executeAndTrack` can no longer lose a swap to a dropped `execute` answer, and every execution names
the swap RAVN's settlement webhooks are about.

### Added

- **`ExecutionDTO.swapId`**: this swap's id in RAVN's ledger. Settlement webhooks (`swap.settled`,
  `swap.refunded`, `swap.failed`) carry the same `swapId`, now for every final swap and retried
  for about a day. Absent on a sandbox quote.
- **`ExecuteParams.idempotencyKey`**, sent as the `Idempotency-Key` header: calling `execute` again
  with the same key and request (quoteToken and any addresses) within a day returns the first answer instead of building again
  (at a deposit venue, a second deposit address). The same key with another quoteToken or other
  addresses is `INVALID_REQUEST`; a repeat while the first call is still running is `UNAVAILABLE` (retry after
  `retryAfterSec`).
- `executeAndTrack` sends one per call (yours, or a `crypto.randomUUID()`), and so now asks
  `execute` again when its answer was lost (`NETWORK_ERROR`, a 504) or is still being built
  (`UNAVAILABLE`), getting the same execution back: up to 4 tries, so an execute that can't get
  through now fails after ~30 s at the default `pollIntervalMs` instead of at once (`signal` stops it
  sooner). A `BUILD_FAILED` or an unexpected error is never repeated. Without `crypto.randomUUID`
  (Node 18, a page on plain http, React Native), only a rate limit is repeated, as before.
- `execute` refuses an `idempotencyKey` the API would (not 1–255 printable ASCII characters, or with
  a space) with `INVALID_REQUEST`, before sending anything.
- `"UNAVAILABLE"` in `RavnErrorCode` (the API has answered it since 2026-10-17).

## @ravnexchange/sdk 0.2.0, @ravnexchange/react 0.1.7

`executeAndTrack` no longer loses a swap it has sent, and never fails silently.

### Breaking

- **`waitForReceipt` must resolve to the receipt.** It's typed
  `Promise<TransactionReceiptLike | null>` (`{ status, transactionHash }` or ethers v6's
  `{ status, hash }`), so an adapter resolving to nothing no longer compiles: since 0.1.15 such an
  adapter silently never got RAVN's fee sent. viem/wagmi `waitForTransactionReceipt`, ethers v5/v6
  `tx.wait()` / `provider.waitForTransaction` and web3.js receipts fit as they are: return them.
- **Once anything is sent or signed, `executeAndTrack` rejects only with an
  `ExecuteAndTrackError`**: `code` (`"FAILED"`, `"ABORTED"`, `"TIMEOUT"`), `partial` (everything
  sent or signed so far: `quoteToken`, `resetTxHash`, `approvalTxHash`, `txHash`, `statusRef`,
  `statusTxHash`, `feeTxHash`, `signedTransaction`, `signature`, `lastStatus`) and `cause` (the
  error underneath). That includes the wallet declining the swap
  after an approval was sent: read `err.cause` for the wallet's own error. Before anything is sent,
  errors come as before.
- **`expired` and `not_found` are no longer terminal**, matching RAVN's own final states (`success`,
  `refunded`, `failed`; `unknown` still stops: it never changes). `expired`: a refund is due and
  the status turns `refunded` when it lands (Across: hours later); `executeAndTrack` polls it once
  a minute (`expiredPollIntervalMs`), as does `useRavnStatus` (react 0.1.7). `not_found`: the venue
  has no record of this swap, brief right after sending (Relay indexes seconds behind: 0.1.15
  ended most Relay swaps on their first poll), otherwise permanent (the fill isn't this quote's
  swap); polled at the normal interval until `signal` or `maxWaitMs` stops it, like one stuck
  `pending`. Set `maxWaitMs` on a backend.
- **A network failure is a `RavnApiError`** with `code: "NETWORK_ERROR"` and the fetch error as
  `cause`, never a raw `TypeError`.
- **@ravnexchange/react 0.1.7 needs @ravnexchange/sdk >=0.2.0** (peer): with an older sdk,
  `isPollingTerminal` still stops on `expired`.

### Added

- Retries: status polls and `submitTransaction` retry a 429, a 5xx or a network failure (backoff
  doubling from `pollIntervalMs` up to a minute, or the API's `details.retryAfterSec`, up to 8
  attempts). `execute` and `submitSignature` retry only a rate limit: a `BUILD_FAILED` execute
  wants a fresh quote (and a repeat can open a second venue order), and a `BUILD_FAILED` signature
  may already be placed.
- `onProgress({ stage, partial })`: every hash the moment it exists (`reset_sent`, `approval_sent`,
  `swap_signed` with the signed Solana transaction for broadcastViaRavn, `swap_sent` with
  `statusRef`, `fee_sent`) and every status poll (`status`). Persist `partial` to resume tracking
  if the call never returns. A failing `submitTransaction` keeps `partial.signedTransaction` (post
  it again: RAVN never sends it twice) and any `txHash` RAVN's error names; a failing
  `submitSignature` keeps `partial.signature` (the venue may hold the order: check before signing
  a new one). Stage `swap_signed` reports either. A hook that throws or rejects (an async database
  write) is ignored, never an unhandled rejection.
- `signal` (AbortSignal) and `maxWaitMs` options. Abort sends nothing more to the wallet; neither
  withdraws a wallet prompt already open. An execute, allowance read, receipt wait or status call is
  cut off even when the wallet or a custom `fetch` ignores the signal; one that rejects later is
  handled. A submitSignature/submitTransaction already under way is awaited: its answer is the
  swap's only handle.
- `RavnApiError.status` (HTTP status) and `RavnApiError.retryAfterSec`; `code` is typed
  `RavnErrorCode` (the API's codes plus `NETWORK_ERROR`), still open to new strings.
- `getStatus(quoteToken, ref, txHash, { signal })`.
- `GetQuoteParams.timeoutMs`: the quote race's time limit (default 6000, clamped 1000–15000; ravn-mvp
  #418). An API that predates it ignores it.
- With `sendCalls`, a swap's approval joins the batch that already carries a token-paid RAVN fee
  (approve + swap + fee in one confirmation). Only there: `ExecutionDTO` doesn't name its venue,
  and the first-party app never batches THORChain or Bebop, which aren't fee-beside routes.
- Mirrors ravn-mvp's new execute fields: `ApprovalDTO.reset` (`approve(spender, 0)` first, Ethereum
  USDT), sent and confirmed before the approval (first in a batch), its hash as `resetTxHash`;
  `ExecutionDTO.sandbox`: on a sandbox TRANSACTION or SIGNATURE, `executeAndTrack` asks the
  wallet for nothing (no approval, swap, fee or signature: a venue with no sandbox stand-in returns
  its live payload), submits nothing, and polls RAVN's synthetic sandbox status. A sandbox DEPOSIT
  returns like any DEPOSIT (nothing is sent from here either way).
- `QuoteDTO.fee` doc: on NEAR Intents it includes 1Click's own fee (comment only).

### Python (`ravnexchange`)

Unchanged and not republished; see its README's "Parity" section for what it lacks.

## Earlier

- **0.1.15**: `executeAndTrack` sends a TRANSACTION's `fee.transaction` once the swap's own receipt
  says success (batchable via `sendCalls`) and reports its `txHash` on every poll;
  `depositFeePayment()`. Before it, `executeAndTrack` never paid RAVN's fee.
- **0.1.14**: TRANSACTION `fee` (Eco, Layerswap). **0.1.13**: DEPOSIT `fee`, `getStatus` `txHash`.
- **0.1.12**: `RavnClient` works in browsers without a custom fetch. Up to 0.1.11 every browser
  call failed ("Illegal invocation").
- **0.1.11**: `allowNoMinimum`. **0.1.10**: `broadcastViaRavn`, `submitTransaction`.
  **0.1.7–0.1.9**: mirror the /v1 API (noMinimum, hops, execution quoteToken/statusRef,
  request params, status over POST, alternatives' expiresAt).
