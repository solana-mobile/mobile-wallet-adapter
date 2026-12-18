import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { build } from 'vite';
import { describe, expect, it } from 'vitest';

/**
 * Every package stamps a `name@version;` marker into its build so the packages and versions an app
 * uses can be read from its shipped bundle. Guard that the marker survives a minifying bundler when
 * an app uses an entry point, and that the packages still tree-shake when it does not.
 *
 * CI builds before it tests, so these run there; locally they are skipped for any package until
 * `pnpm build` has been run at least once.
 */

const PACKAGES_ROOT = path.resolve(__dirname, '..', 'packages');
const PLACEHOLDER_VERSION = '0.0.0-development';
const VIRTUAL_ENTRY_ID = 'virtual:version-marker-entry';

// One export per package that records the marker when called.
const ENTRY_POINTS: Record<string, string> = {
    '@solana-mobile/mobile-wallet-adapter-protocol': 'transact',
    '@solana-mobile/mobile-wallet-adapter-protocol-kit': 'transact',
    '@solana-mobile/mobile-wallet-adapter-protocol-web3js': 'transact',
    '@solana-mobile/mobile-wallet-adapter-walletlib': 'initializeMWAEventListener',
    '@solana-mobile/wallet-adapter-mobile': 'SolanaMobileWalletAdapter',
    '@solana-mobile/wallet-standard-mobile': 'registerMwa',
};

/** Bundles and minifies an app that uses a single export of a built package entry. */
async function bundleAppUsing(builtEntryPath: string, exportName: string): Promise<string> {
    const result = await build({
        build: {
            minify: true,
            rollupOptions: {
                external: (id) => id !== VIRTUAL_ENTRY_ID && !id.startsWith('.') && !path.isAbsolute(id),
                input: VIRTUAL_ENTRY_ID,
            },
            write: false,
        },
        configFile: false,
        logLevel: 'silent',
        plugins: [
            {
                load(id) {
                    return id === VIRTUAL_ENTRY_ID
                        ? `import { ${exportName} } from ${JSON.stringify(builtEntryPath)};\nglobalThis.app = ${exportName};\n`
                        : null;
                },
                name: 'version-marker-entry',
                resolveId(id) {
                    return id === VIRTUAL_ENTRY_ID ? id : null;
                },
            },
        ],
    });
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((entry) =>
        'output' in entry ? entry.output : [],
    );
    return outputs.map((output) => ('code' in output ? output.code : '')).join('\n');
}

const packages = readdirSync(PACKAGES_ROOT)
    .map((dirname) => path.join(PACKAGES_ROOT, dirname))
    .filter((packageRoot) => existsSync(path.join(packageRoot, 'package.json')))
    .map((packageRoot) => {
        const manifest: { name: string; version: string } = JSON.parse(
            readFileSync(path.join(packageRoot, 'package.json'), 'utf8'),
        );
        const buildRoot = path.join(packageRoot, 'lib', 'esm');
        return {
            builtEntries: existsSync(buildRoot)
                ? readdirSync(buildRoot).filter((filename) => /^index(\.[a-z]+)?\.js$/.test(filename))
                : [],
            buildRoot,
            marker: `${manifest.name}@${manifest.version};`,
            name: manifest.name,
            version: manifest.version,
        };
    });

it('lists an entry point for every package', () => {
    expect(Object.keys(ENTRY_POINTS)).toEqual(packages.map(({ name }) => name).sort());
});

describe.each(packages)('$name version marker', ({ builtEntries, buildRoot, marker, name, version }) => {
    it.each(builtEntries)('%s keeps the marker in an app that uses an entry point', async (builtEntry) => {
        const code = await bundleAppUsing(path.join(buildRoot, builtEntry), ENTRY_POINTS[name]);
        expect(code).toContain(marker);
        expect(code).not.toContain(PLACEHOLDER_VERSION);
    });

    it.each(builtEntries)('%s drops the marker from an app that only reads VERSION', async (builtEntry) => {
        const code = await bundleAppUsing(path.join(buildRoot, builtEntry), 'VERSION');
        expect(code).toContain(version);
        expect(code).not.toContain(marker);
        expect(code).not.toContain(PLACEHOLDER_VERSION);
    });
});
