---
'@solana-mobile/mobile-wallet-adapter-protocol': minor
'@solana-mobile/mobile-wallet-adapter-protocol-kit': minor
'@solana-mobile/mobile-wallet-adapter-protocol-web3js': minor
'@solana-mobile/mobile-wallet-adapter-walletlib': minor
'@solana-mobile/wallet-adapter-mobile': minor
'@solana-mobile/wallet-standard-mobile': minor
---

Stamp each package's version into its build. Every package now exports `VERSION`, and its entry points record a `name@version;` marker on `globalThis.__SOLANA_MOBILE_SDK__`, so the packages and versions an app uses can be read from its shipped bundle.
