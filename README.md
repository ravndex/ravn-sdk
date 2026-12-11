# RAVN integrator SDK

Four packages, each solving a different integrator's actual problem. None of them own wallet connection or transaction building; RAVN's `/api/v1` already returns exactly what to sign/send:

- **`core/`** (`@ravnexchange/sdk`): typed client for `/api/v1` (quote, execute, submit-signature, submit-transaction, status). Zero dependencies. What wallets and backend services use directly. Also exports `executeAndTrack()`, an optional helper that sequences approval → wait-for-receipt → main tx/signature → RAVN's fee → status polling given your own `sendTransaction`/`waitForReceipt`/`signTypedData` (and, for `broadcastViaRavn` quotes, `signSolanaTransaction` or `signBitcoinPsbt`) functions. Skipping the approval wait is the most common integration bug; this just gets the order right without taking on an RPC dependency. From 0.2.0 it retries failed status calls (honouring `retryAfterSec`), reports every hash through `onProgress` as it happens, takes `signal`/`maxWaitMs`, and once anything is sent rejects only with an `ExecuteAndTrackError` whose `partial` holds every hash, so a swap is never lost. From 0.4.29 the client warns in the console while you build (never when `NODE_ENV` is `production` or `test`) when RAVN's fee wasn't sent beside a swap, or a swap it built goes untracked; `devWarnings: false` turns that off. See [CHANGELOG.md](./CHANGELOG.md).
- **`react/`** (`@ravnexchange/react`): hooks built on `@ravnexchange/sdk` (`useRavnQuote`, `useRavnExecute`, `useRavnStatus`) for dapps building their own swap UI. Handles quote-expiry and status-polling state; still bring your own wallet. Works in React Native too: neither this package nor `@ravnexchange/sdk` touches `window`/`document`/any DOM API, and `@ravnexchange/sdk`'s `fetch` is injectable via `RavnClientConfig.fetch` for RN environments that need a polyfill.
- **`widget-connector/`** (`@ravnexchange/widget-connector`): host-side postMessage bridge for RAVN's embeddable swap widget, so the widget iframe can use the integrator's already-connected wallet instead of asking for a second connection. Two independent wallet lanes, EVM (`wallet:*`) and Solana (`solana:*`): a host can have either, both, or neither connected. No Bitcoin lane: RAVN's BTC flows are walletless (deposit-address based), so there's nothing for a connected Bitcoin wallet to sign. See `widget-connector/src/protocol.ts` for the wire format.
- **`python/`** (`ravnexchange` on PyPI): a Python mirror of `@ravnexchange/sdk`'s scope (quote, execute, submit-signature, submit-transaction, status, tokens, chains), zero runtime dependencies (`urllib.request`, not `requests`). Not an npm workspace member; separate toolchain, separate publish workflow. For a plain non-agent Python backend; an agent that already speaks MCP should use RAVN's MCP server instead, which already covers this and more.

## Status

Real npm workspaces (root `package.json`'s `workspaces` field) plus a per-package `tsc` build (`npm run build`, emitting `dist/`). `.github/workflows/publish-sdk.yml` publishes each of `core`/`react`/`widget-connector` to npm under the `ravnexchange` org on a push to `main` that bumps its `version`, skipping any version already on the registry, using trusted publishing (OIDC) with no stored npm token. Nothing publishes unless typecheck, the full test suite and every package's build pass on that commit first.

`core`'s response types (`QuoteDTO`, `ExecutionDTO`, …) are generated from RAVN's API spec: `core/openapi.json` is a copy of [app.ravn.exchange/openapi.json](https://app.ravn.exchange/openapi.json), and `npm run sync:spec` fetches the live one and regenerates `core/src/generated/openapi.ts` (never edit it; CI's `npm run check:types` fails if it doesn't match the copy). RAVN's API adds fields before the SDK publishes them; `.github/workflows/api-spec-drift.yml` goes red each Monday while the live API's version is ahead of the copy's. Request params stay hand-written in `core/src/types.ts`.

`python/` publishes separately to PyPI via `.github/workflows/publish-python-sdk.yml` on a push that bumps `python/pyproject.toml`'s version, using the same OIDC trusted-publishing model with a different toolchain (`hatchling` + `pypa/gh-action-pypi-publish`), after `python/tests` pass.

The widget iframe page itself, and the rest of RAVN's routing/execution engine, live in RAVN's main application, which is closed source. This repo only carries the client-side pieces an integrator embeds in their own project.

## The check before the wallet (0.3.0+)

`RavnClient.execute()` (and so `executeAndTrack()` and `useRavnExecute`) checks every execution RAVN returns before you can hand it to a wallet, against what your user asked to swap, which the client remembers from your own `getQuote`/`getQuoteStream` request (quote token addresses, not symbols). It throws `UnsafeExecutionError` (`code: "UNSAFE_EXECUTION"`; nothing was sent or signed) unless:

- every EVM transaction names the swap's chain and goes to a contract one of RAVN's venues uses there (0.4.13+: never handing the user's tokens to one of Relay's routers, which run anyone's calls); approvals and signatures touch only the input token, up to the input amount (an unlimited approval only to Permit2 or CoW's vault relayer, which move funds only against the user's own signature); an approval is for the contract the swap calls, and its `spender`/`amount` fields say what its calldata does;
- the native coin sent is at most the input amount, and nothing at all on a token sell; what the swap takes plus RAVN's fee stays within the input amount;
- RAVN's fee goes only to RAVN's own wallet and is at most 1% (on Solana: of what the transaction pays RAVN's fee accounts by name);
- a signature is one of the kinds RAVN's venues use (a CoW order paying the user, a Permit2 one-time transfer, the token's own permit, an EIP-3009 authorization from the user, a Velora Delta order (0.4.41+) paying the user or your destination, across chains only through Across or CCTP with their fees capped), for the input token and at most the amount;
- typed data's `types` make its `primaryType` the one struct a wallet signs (0.4.0+: ethers' `signTypedData` works it out from `types` and ignores `primaryType`), and a token's own permit or EIP-3009 authorization signs exactly the standard's fields (0.4.0+: DAI's `Permit` of the same name signs an unlimited allowance);
- an `AUTHORIZE` step (0.4.0+, Hinkal's private swaps) asks for a `personal_sign` that opens a read-only Hinkal session (never Hinkal's normal mode, whose session key can move funds), or a Hinkal order (`PrivateSendBridge` typed data) for the input token on the input chain, at most the input amount, paying exactly one recipient: your `destinationAddress` (without one, the user's own wallet); the deposit that follows is a transaction calling only Hinkal's `prooflessDeposit`, for the input token and at most the amount; checked even when marked sandbox (RAVN races Hinkal only for a quote sent with `authorizeSteps: true`, 0.4.1+);
- a recovery (`recover`, `recoverStuckFunds`, 0.4.1+) of what a failed Hinkal swap left at Hinkal asks for the same read-only session, then recoveries (`RecoverStuckBridgeBalance` / `WithdrawStuckUtxos`) on a chain Hinkal runs on that send a token back to the wallet that signs them, and nowhere else;
- a Bitcoin PSBT pays exactly the deposit, RAVN's fee and change back to the sender, from the sender's own coins, signed over every output, at a sane network fee;
- a Solana transaction calls only programs RAVN's venues use, its own system and token instructions move at most the input amount of the input token (selling SOL: SOL and wrapped SOL together, plus rent), with no approvals, changes of owner, burns or durable nonces; a deposit RAVN built pays exactly the deposit and RAVN's fee;
- with `guard: { solanaRpcUrl }` (0.3.2+), a Solana transaction is also simulated on your RPC, and refused unless it succeeds there and every transfer out of the user's wallet and token accounts, counted in order, stays within the input token up to the input amount (plus what reached those accounts earlier in the same step, such as a venue's route through the user's own account) and at most 0.02 SOL of account rent beside the network fee (selling SOL: plus the amount); none of the user's token accounts changes hands, closes to someone else or is left with an allowance; and the user's authority is used for no other token, system, stake or loader call;
- an execution marked `sandbox` is left unchecked only when you asked for a sandbox quote.

**What that guarantees.** On EVM chains and Bitcoin, a compromised or tampered RAVN server can't use your integration to empty a wallet: the most at stake is the amount being swapped (plus, on a Transit swap, its LayerZero message fee: at most 0.005 ETH, paid to LayerZero, any excess back to the sender). Two things it can't see: whether the swap pays out fairly once funds are inside a venue's contract (RAVN's server checks each venue's answer for that), and an allowance your user already gave one of those same venue contracts elsewhere, which a crafted call to that contract could use (0x's AllowanceHolder, Route's, Metric's, Fynd's, FlowRouter's, Mancer's, Velora's Augustus, Khalani's, Transit's and Chainflip's Vault amounts are read and capped; others aren't; Khalani's and Chainflip's payout and refund, and Transit's receiver, are also held to your destination and user by name, and a Chainflip swap pays its fee as the broker commission inside its own call, so a fee beside it is refused). Hinkal is such a venue: the check holds its order to your recipient by name, but the bridge call in the order's route, and which order or note a deposit funds, can't be read, so a tampered answer could still pay out up to the swap's amount elsewhere. A bridged Velora Delta order is another: the check holds it to Across or CCTP, to your destination and to the fee limits signed into it, but not the token or amount the bridge delivers (the intent names no output token), and Velora's own cosigner can replace a bridge's terms, so a tampered order could still deliver less, up to the swap's amount. `executeAndTrack()` signs one session and one order per swap; if you sign them yourself, sign no more than that. **On Solana, give it your RPC**: the user signs for every token account they own, and a venue program's own instruction (Jupiter, Relay, Mayan, 0x, OKX, Garden) can't be read from the transaction, so without a simulation a crafted one could move more than the swap. Sunrise's stock orders are read (0.4.49+; sells 0.4.50+): a buy or a sell for your user, from and into their own accounts, its amount within the swap, any fee only to RAVN, laid out as every order has been. Kamino's vault calls are read (0.4.46+): each goes into a vault RAVN lists (0.4.47+) and takes at most the amount it states, from your user's own account for the input token, within the swap, or (0.4.48+) the vault's token that Jupiter's swap just before it is sure to pay in (any token into a vault, the swap's sale counted within the swap); but the check can't tell which venue a quote was for, so a tampered answer could call one of the others instead. Pass your Solana RPC, `new RavnClient({ guard: { solanaRpcUrl } })` (0.3.2+, any provider on Agave 2.3+: Helius, Triton, QuickNode, …), and `execute()` simulates every Solana transaction there before handing it back. That runs those programs and shows every transfer they make, so a compromised RAVN is held to the swap on Solana too, for the SOL and SPL tokens in your user's own accounts, as the chain stands when `execute()` runs. Two limits: the chain can change before the transaction lands, so an amount that depends on a pool's state can come out differently (the input of an exact-out swap, or a venue step that pays into the user's account and spends from it again: if the payment comes up short, the spending draws on what the user already held of that token); and assets other than SOL and SPL tokens in the user's own accounts aren't checked (a lending or LP position in another protocol, a compressed NFT; use of the user's authority over a stake account is refused). It costs one RPC call (~150–400 ms) per Solana execute, and refuses when the simulation fails (a stale quote: fetch a new one) or your RPC can't run it or gives an incomplete answer. Without an RPC, rely on the wallet's simulation (Phantom, Solflare and Backpack show balance changes before signing). **On Lightning** (0.4.39+) there's nothing to sign: the check holds the invoice to a mainnet one whose amount is the deposit's and at most the swap's, with nothing beside it. Whom an invoice pays isn't in it to check (RAVN's server checks the bridge behind it). Your user's wallet preview is always the last word.

For a quoteToken this client didn't fetch (quoted on your server, executed in the browser), pass the intent yourself: `client.execute({ quoteToken }, { intent: { inputChainId, inputToken, inputAmount, userAddress, destinationAddress } })` or `executeAndTrack(client, params, handlers, { intent })`; without it, `execute()` refuses before calling the API. `checkExecution(execution, intent)` is exported for an execution you got another way, and `verifyExecution(execution, intent, { solanaRpcUrl })` for the same with the Solana simulation. If a venue moves to a new contract before your SDK version knows it, its swaps are refused: update the SDK, or add the address meanwhile with `new RavnClient({ guard: { allowContracts: { [chainId]: ["0x…"] } } })`. `guard: false` turns the check off.

## Reading a quote

- **`slippage.noMinimum`**: `true` means the venue enforces no minimum output (today: Rift, which fills at its own best rate once the deposit lands). `slippage.bps` is then not a protection and the user can receive more or less than `output.amount`. Show this before the user sends funds. Alternatives carry the same field. Setting `slippageBps` keeps such venues out of the race; pass `allowNoMinimum: true` (0.1.11+) to let them race beside it.
- **`expired` and `not_found`** are not final: `expired` means a refund is due and the status becomes `refunded` when it lands (Across: hours later; poll about once a minute), `not_found` that the venue has no record of this swap: brief right after sending (Relay indexes seconds behind), otherwise permanent (the fill isn't this quote's swap). RAVN's final states are `success`, `refunded` and `failed`; `unknown` (no tracker) never changes either. `isPollingTerminal`, `executeAndTrack` and `useRavnStatus` keep polling `expired` and `not_found` (0.2.0 / react 0.1.7): bound `executeAndTrack` with `maxWaitMs` or `signal`.
- **Errors**: every failed call throws a `RavnApiError` with `code`, `status` (HTTP; undefined for `NETWORK_ERROR`, no response at all) and `retryAfterSec` (0.2.0+).
- **`venue.logoUrl`**: the venue's logo, the image RAVN's own app shows (on alternatives and `hops` too). Absent when RAVN has none, so keep a fallback.
- **`hops`**: present on 2-hop (`venue.id === "compose"`) and Relay dest-call quotes. The user signs hop 1 only. The stablecoin route also sweeps its leftover through 0x (`0x_swap`), which isn't listed.
- **After `execute()`**: poll `getStatus` with the `quoteToken` that `execute()` returned, not the quote's own (compose rebinds it), and the execution's `statusRef` when present. `executeAndTrack()` does both and returns them.
- **RAVN's fee (`execution.fee`)**: on routes with no fee of their own (Rift, Eco, Layerswap, Mayan plain MCTP, private swaps) or whose own fee RAVN can't prove (Fly Trade's coin sells on Robinhood Chain, Arbitrum and others) your fee is a separate payment, and none is owed to you unless it is paid the way `fee` says (on EVM, its transaction hash reported to `getStatus` as `txHash`). `executeAndTrack()` (0.1.15+) sends a TRANSACTION's `fee.transaction` once the swap confirms (or in the same confirmation via `sendCalls` when execute's `batch` says so: a token fee, or a coin sell's fee minted to RAVN as WETH on Robinhood Chain and Arbitrum) and passes the right `txHash` on every poll, including a two-hop route's hop-1 tx. Its `waitForReceipt` must resolve to the receipt (viem's `waitForTransactionReceipt` and ethers' `wait()` do; from 0.2.0 one resolving to nothing doesn't compile): the fee is sent only when the swap's own receipt says success, never on one that reverted or was cancelled. For a DEPOSIT, `depositFeePayment(execution)` (also on the result as `feePayment`) says what to pay: an EVM transaction, or the extra output / transfer that must go in the same Bitcoin or Solana transaction as the deposit. With `sendDeposit: true` (0.2.4+), `executeAndTrack()` sends a DEPOSIT itself from the ready-to-sign payload RAVN returns, RAVN's fee inside it (EVM `calls`; a Bitcoin `deposit.psbt` via your `sendBitcoinPsbt`; a Solana `deposit.transaction` via your `sendSolanaTransaction`), then tracks it; one it can't send comes back unsent with `depositNotSent` saying why. Turning it on, send a deposit yourself only when `depositNotSent` is set, or the user pays twice. Keep polling RAVN's `getStatus` to a terminal status even when the venue's own tracker (e.g. Rift's API) already says delivered: RAVN books the fee on its own status polls, and an EVM fee only on a poll made after its transaction confirmed. `txHash` must be the on-chain hash (`0x` + 64 hex), never an EIP-5792 batch id or a 4337 userOpHash.

## Embedding the widget

Point the `<iframe>` at `/widget/v1?origin=<your exact page origin>`. The version segment is
part of the contract: a future breaking change ships as `/widget/v2`, so an already-embedded
`v1` iframe keeps working unchanged. `/widget` (no version) always redirects to the latest
version, for quick manual testing only; don't embed that one in production.

```html
<iframe
  src="https://app.ravn.exchange/widget/v1?origin=https://your-site.example"
  sandbox="allow-scripts allow-same-origin allow-forms"
></iframe>
```

- **Keep `allow-same-origin`.** The bridge's trust model depends on the iframe reporting its
  real origin in every `postMessage` it sends. Both sides check `event.origin` against a
  pinned, exact value, not a wildcard. Sandboxing away `allow-same-origin` gives the iframe an
  opaque `"null"` origin and breaks that check, so the widget will never be able to talk to your
  bridge at all.
- **Don't add `allow-top-navigation` or `allow-popups`** unless you have a specific reason to:
  the widget never needs to navigate or open a window; every wallet action is relayed through
  `postMessage`, not a redirect or popup.
- On your own page, a CSP `frame-src` restricted to RAVN's widget origin (rather than `*`) is
  good hygiene: it stops your page from ever framing anything else under that directive by
  accident.
- RAVN's `/widget/*` route intentionally sends no `X-Frame-Options` / `frame-ancestors`
  restriction of its own; the whole point is that any integrator can embed it. Origin trust is
  enforced entirely at the application layer (the `?origin=` parameter plus the bridge's
  origin+source checks on every message), not by browser framing headers.

### Theme, and following your page's light/dark mode

Pass `config` when you create the bridge, and call `updateConfig` when your page's theme changes:

```ts
const bridge = createRavnWidgetBridge({ iframe, widgetOrigin, getWallet, config: { apiKey, appearance: "dark" } });

// later, from your own light/dark toggle
bridge.updateConfig({ appearance: "light" });
```

`updateConfig` merges into the config you already gave (a `light` or `dark` colour object is replaced
whole), and the running widget re-applies its theme without reloading. Only the theme changes live:
`apiKey` and the starting pair (`sellChain`, `sellToken`, `buyChain`, `buyToken`, `amount`) are read
once, when the widget starts. A reloaded iframe starts with the merged config. A field set to
`undefined` is cleared, except `apiKey`, which an update can replace but never clear. A widget that
doesn't know this message ignores it. `RavnWidgetConfig` lists every field the widget reads.

## Examples

Runnable, verified-working code for each package in [`examples/`](./examples): a Node script, a Python script, a React hooks snippet, and a plain-HTML widget embed.

## Playground

[ravndex.github.io/ravn-sdk](https://ravndex.github.io/ravn-sdk/) is a live version of the widget embed: connect a wallet, watch it bridge into the real widget iframe, copy the working code. It shows the bridge with the widget unthemed; try themes in RAVN's [widget playground](https://app.ravn.exchange/widget/playground). What's here is real and verified working, not a mockup.

## API reference

The full OpenAPI spec for `/api/v1` is at [app.ravn.exchange/openapi.json](https://app.ravn.exchange/openapi.json), documented at [docs.ravn.exchange](https://docs.ravn.exchange); what changed and when is at [docs.ravn.exchange/changelog](https://docs.ravn.exchange/changelog).
