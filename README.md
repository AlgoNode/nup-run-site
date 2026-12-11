# nup.run

The static site at [nup.run](https://nup.run): one-line installers for [NodeUp](https://github.com/AlgoNode/nodely-updater), the Nodely updater for Algorand validators.

The installers themselves live in the NodeUp repository and ship in its signed releases. This repository holds the page, the small dispatchers behind `curl -fsSL https://nup.run/install.sh | sudo bash` and `irm https://nup.run/install.ps1 | iex`, and the gate identity for each network. Changing the page needs no NodeUp release.

## How a build works

`networks/<network>.env` names the gate (app ID, creator, manifest mirror) and pins `UPDATER_VERSION`. `./build.sh <network> <outdir>`:

1. downloads that NodeUp GitHub release (archive, `SHA256SUMS`, `SHA256SUMS.asc`) into `.cache/`;
2. checks the signature on `SHA256SUMS` against the release key in `keys/updater-release.asc` (fingerprint B13C 12D9 898E 128C 1136 B022 931A B1B1 1249 1E63), then the archive against `SHA256SUMS`;
3. copies the three installers out of the archive, and fills the dispatchers with the gate, the release version and each installer's SHA-256, which the dispatchers check before running it;
4. copies the page, fonts and any manifests in `m/` (each named by its own SHA-256), and writes `SHA256SUMS` for everything served.

To ship a new NodeUp release on nup.run, change `UPDATER_VERSION` and push.

## The app

The same page is also an installable app (PWA), with sections for Governance, Validator and Attest on hash routes (`#/gov`, `#/validator`, `#/attest`). The Install section stays plain HTML and works without JavaScript; the app mounts beside it only when another section is opened. Its sources are in `app/` (React, Vite, Bun, Biome, tsgo, `@txnlab/use-wallet` v5 with Pera, Defly and Lute).

- **Contract interface.** `build.sh` copies the gate's ARC-56 interface and program pins out of the same signature-checked NodeUp release. The app checks the live gate's approval program against those pins: a gate running another program is shown read-only.
- **Endpoints.** `networks/<network>.env` names the free Nodely algod and indexer (`ALGOD`, `INDEXER`) and the delegation and Réti registries. The CSP in `_headers` allows exactly these hosts plus the wallet bridges.
- **Service worker.** `sw.js` precaches the page and the governance read path. It never caches or serves the installers, `/m/`, `SHA256SUMS` or chain requests. A new version waits for the user to press Reload.
- **Local copy.** `nup-local.html` is the whole page and app in one file that opens from disk. It has a hash-only script CSP, and its digest is in `SHA256SUMS`.
- **Budget.** `tests/site.sh` holds first paint under 120 KB and the governance read path under 250 KB, gzipped. The wallet SDKs load only on "Connect wallet".

`cd app && bun install`, then run `./build.sh testnet out/testnet` from the repository root and serve `out/testnet` to work on it.

## Tests and deploys

`bash tests/site.sh` builds every network and checks the gate, the release pin, that the installers match the signed release, that an altered checksum list is refused, and that the stylesheet keeps to the named type scale.

Every push to `main` runs the tests and deploys to the Cloudflare Pages project `nup-run` (GitHub Actions, `.github/workflows/site.yml`). Pull requests run the tests only. `./deploy.sh <network> [--branch NAME]` deploys by hand, or to a preview alias.

## Licence

AGPL-3.0, like NodeUp. The Inter and JetBrains Mono fonts are under the SIL Open Font License (`fonts/OFL-*.txt`).
