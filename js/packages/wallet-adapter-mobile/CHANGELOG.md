# @solana-mobile/wallet-adapter-mobile

## 3.0.2

### Patch Changes

- 82cb62f: Rebuild with the updated build tooling. No functional changes.
- Updated dependencies [82cb62f]
    - @solana-mobile/mobile-wallet-adapter-protocol@3.0.3
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@3.0.3
    - @solana-mobile/wallet-standard-mobile@0.7.2

## 3.0.1

### Patch Changes

- 2bceaf0: Fix React Native apps resolving the browser build when their Metro config asserts the `browser` condition on every platform, for example by adding it to `resolver.unstable_conditionNames` (a common workaround for axios). Metro picks the first condition in the order a package declares them, and the `exports` maps declared `browser` before `react-native`, so those apps loaded the browser build on Android and failed with "The mobile wallet adapter protocol must be used in a secure context". `react-native` now comes first. Browser bundlers, and Expo's web bundles, don't assert `react-native` and still resolve the browser build. A web bundle built with `@react-native/metro-config`, which asserts `react-native` on every platform, now resolves the React Native build instead.
- 202a6a3: Send `signAndSendTransaction` options to the wallet the way the protocol defines them. `wallet-standard-mobile` spread the Wallet Standard options (`minContextSlot`, `commitment`, `skipPreflight`, `maxRetries`) in camelCase at the top level of the request, where wallets don't look for them, so they were ignored. They are now sent as the protocol's `options` object (`min_context_slot`, `commitment`, `skip_preflight`, `max_retries`), and no `options` object is sent when none are set. `preflightCommitment` has no protocol equivalent and is not sent. `wallet-adapter-mobile`'s `sendTransaction` now also forwards `minContextSlot`, which it dropped.
- 1d6776b: - `connect()` and `autoConnect()` now wait for the wallet connection. They reject with `WalletNotReadyError` when the adapter is not ready (for example, on an unsupported platform) and with `WalletConnectionError` when the wallet connection fails. Previously they resolved before the connection finished, and these errors surfaced only as unhandled rejections.
    - `signTransaction`, `signAllTransactions` and `sendTransaction` no longer throw `Missing signature for public key` for an unsigned legacy transaction before the wallet opens. Legacy transactions are now serialized for the wallet without requiring signatures, since the wallet adds them; versioned transactions are unchanged.
- Updated dependencies [e336b15]
- Updated dependencies [e336b15]
- Updated dependencies [e336b15]
- Updated dependencies [01fd175]
- Updated dependencies [2bceaf0]
- Updated dependencies [cde28e3]
- Updated dependencies [202a6a3]
    - @solana-mobile/wallet-standard-mobile@0.7.1
    - @solana-mobile/mobile-wallet-adapter-protocol@3.0.2
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@3.0.2

## 3.0.0

### Major Changes

- da43b96: Ship ESM only and drop the CommonJS build.

    - The `exports` map now resolves every condition to the ESM build under `lib/esm`. The `lib/cjs` directory is no longer published.
    - `require()` callers need Node 20.19 or later on the 20.x line, or Node 22.12 and later, which load ES modules through `require()` without a flag. Node 21 and 22.0 to 22.11 are not supported. CommonJS consumers such as `@solana/wallet-adapter-react` keep working unchanged on supported versions. Each package declares this range in `engines.node`.
    - React Native (Metro), Vite, webpack and Next.js consumers are unaffected. The `react-native` condition already resolved to a bundler-transpiled entry and now points at `lib/esm/index.native.js`.
    - `@solana-mobile/mobile-wallet-adapter-walletlib` was already ESM only. Its `node` condition is now the `default` condition so every resolver, not only Node, can load it.

### Minor Changes

- c258ef8: Declare `react-native` and `@react-native-async-storage/async-storage` as optional peer dependencies, moving async-storage out of `optionalDependencies` and widening its accepted range to `^1.17.7 || ^2.0.0`, and load async-storage lazily.

    `react-native` was a required peer dependency and async-storage sat in `optionalDependencies`, both of which package managers install by default, so browser-only consumers were pulling the entire React Native toolchain — including `metro` and the transitive advisories it carries — into `node_modules`. Both packages are reached only through the `react-native` export condition, so which code runs where is unchanged; a browser-only install no longer contains `react-native`, `metro`, or async-storage.

    **Action required for React Native consumers that use the default authorization result cache.** If you call `createDefaultAuthorizationResultCache()`, add `@react-native-async-storage/async-storage` to your own app dependencies — it is no longer installed transitively. The release also adds runtime validation: async-storage is now resolved lazily, on first use, and `createDefaultAuthorizationResultCache()` throws a descriptive error when it is missing or unusable (such as when its native module has not been linked) instead of failing silently into an inert cache. Apps that pass their own `authorizationResultCache` never load async-storage and do not need it installed; the lazy `require` sits inside a `try` block, which Metro's default `allowOptionalDependencies` configuration treats as an optional dependency, so their builds keep working without it.

### Patch Changes

- e9f68c2: Support Solana v1 transactions.

    `wallet-standard-mobile`

    - The local wallet now advertises the `supportedTransactionVersions` the connected MWA wallet reports, instead of always `['legacy', 0]`. The remote wallet already did this.
    - A wallet that reports `1` is now advertised as supporting v1 transactions. A wallet that reports only `legacy` is no longer advertised as supporting v0.

    `mobile-wallet-adapter-protocol`

    - `supported_transaction_versions` is typed with `SolanaTransactionVersion` from `@solana/wallet-standard-features` instead of `TransactionVersion` from `@solana/web3.js`, so it includes `1`.
    - Requires `@solana/wallet-standard-features` `^1.5.0` (also bumped in `wallet-standard-mobile` and `wallet-adapter-mobile`).
    - Dropped the unused `@solana/web3.js` devDependency.

- Updated dependencies [da43b96]
- Updated dependencies [f72388e]
- Updated dependencies [c258ef8]
- Updated dependencies [8835782]
- Updated dependencies [16a532e]
- Updated dependencies [e9f68c2]
- Updated dependencies [c258ef8]
- Updated dependencies [50ccaca]
    - @solana-mobile/mobile-wallet-adapter-protocol@3.0.0
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@3.0.0
    - @solana-mobile/wallet-standard-mobile@0.7.0

## 2.3.0

### Minor Changes

- 25296e1: Add support for a new local and remote MWA transport: Nostr Relays!

### Patch Changes

- 0bfe9bf: Migrate the JS package build and typecheck toolchain to TypeScript 6, and update Solana kit dependencies for TypeScript 6 peer compatibility.
- Updated dependencies [0bfe9bf]
- Updated dependencies [25296e1]
    - @solana-mobile/mobile-wallet-adapter-protocol@2.3.0
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@2.3.0
    - @solana-mobile/wallet-standard-mobile@0.6.0

## 2.2.9

### Patch Changes

- c4ffb7a: Prepare the JS packages for a future TypeScript 6 upgrade without changing the current TypeScript version.
- c260601: Share protocol encoding helpers across JS mobile wallet packages.
- Updated dependencies [c4ffb7a]
- Updated dependencies [c260601]
    - @solana-mobile/mobile-wallet-adapter-protocol@2.2.9
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@2.2.9
    - @solana-mobile/wallet-standard-mobile@0.5.3

## 2.2.8

### Patch Changes

- a2e8d0d: Restore ESLint checks in the JS workspace and apply the package source updates needed for lint compliance.

    Add narrow `eslint-disable-next-line` comments in package source where platform requirements or existing runtime behavior conflict with the restored lint rules, while keeping package behavior unchanged.

- Updated dependencies [a2e8d0d]
    - @solana-mobile/mobile-wallet-adapter-protocol@2.2.8
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@2.2.8
    - @solana-mobile/wallet-standard-mobile@0.5.2

## 2.2.7

### Patch Changes

- 7b35afb: Replace the Rollup-based JS package builds with tsdown while preserving the published CJS, ESM, and types output layout.

    Update the generated package metadata step so JS package builds complete cleanly on Node 24.

- 31fc3af: Add a JS workspace `check-types` task and wire it through the published package scripts.

    Update the protocol kit transaction typing used by `signAndSendTransactions`, remove the unused walletlib native module shim, and enable `skipLibCheck` for the workspace typecheck.

- 06dc333: Update the JS packages to the current Solana dependency ranges and refresh the workspace lockfile.

    Raise the protocol kit package to the current `@solana/kit` and transaction libraries, align the web3.js-based packages on `@solana/web3.js` `1.98.4`, and update the wallet-standard dependencies used by the mobile adapters.

- Updated dependencies [a58cb20]
- Updated dependencies [7b35afb]
- Updated dependencies [31fc3af]
- Updated dependencies [06dc333]
    - @solana-mobile/wallet-standard-mobile@0.5.1
    - @solana-mobile/mobile-wallet-adapter-protocol@2.2.7
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@2.2.7

## 2.2.6

### Patch Changes

- 53a2139: Initialize Changeset a publish all and include all unreleased changes made since the last published version
- Updated dependencies [53a2139]
    - @solana-mobile/wallet-standard-mobile@0.5.0
    - @solana-mobile/mobile-wallet-adapter-protocol@2.2.6
    - @solana-mobile/mobile-wallet-adapter-protocol-web3js@2.2.6
