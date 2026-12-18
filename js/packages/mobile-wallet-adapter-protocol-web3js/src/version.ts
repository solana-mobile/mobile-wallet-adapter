declare const __VERSION__: string | undefined;
declare const __VERSION_MARKER__: string | undefined;

/** The version of this package, stamped at build time. Unbuilt source reports a development placeholder. */
export const VERSION: string = typeof __VERSION__ === 'undefined' ? '0.0.0-development' : __VERSION__;

const VERSION_MARKER: string =
    typeof __VERSION_MARKER__ === 'undefined'
        ? '@solana-mobile/mobile-wallet-adapter-protocol-web3js@0.0.0-development;'
        : __VERSION_MARKER__;

type VersionRegistry = { __SOLANA_MOBILE_SDK__?: Record<string, true> };

/**
 * Records this package's `name@version;` marker on `globalThis.__SOLANA_MOBILE_SDK__`, which keeps the
 * marker in any app bundle that calls an entry point of this package.
 */
export function recordVersion(): void {
    try {
        ((globalThis as VersionRegistry).__SOLANA_MOBILE_SDK__ ??= {})[VERSION_MARKER] = true;
    } catch {
        // A locked-down global object must never break a session.
    }
}
