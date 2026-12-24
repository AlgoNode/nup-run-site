# nup.run

The static site at [nup.run](https://nup.run): one-line installers for [NodeUp](https://github.com/AlgoNode/nodely-updater), the Nodely updater for Algorand validators.

nup.run serves Algorand mainnet: gate `3814814814` (NodeUp format 5) and NodeUp v0.5.14, pinned in `networks/mainnet.env`. Testnet is no longer built or deployed.

## Verified install on mainnet

Mainnet has no separate installer registry. The verified command on each tab runs the gate's own `install.sh` or `install.ps1` box, read by your node's `goal`. An admin majority votes those boxes and the SHA-256 of `nup-local.html` in with `setBootstrap`, per signed site tag (NodeUp `docs/GOVERNANCE.md`, "Set the bootstrap scripts"). Until that vote the page says "not set yet" and the command runs nothing. `INSTALLER_APP_ID` is empty in `networks/mainnet.env`, so the page has no registry check.

`deploy.sh` for a network without an installer registry reads the gate's `nup-local.html` box from both public endpoints. It deploys while the box is unset. Once it is set, a production deploy whose `nup-local.html` differs is refused; a preview only warns.

## Verify an installer release (networks with an installer registry)

Start from an independently trusted checkout of this repository, with the pinned release public key. From a Linux machine with Git, GnuPG, GNU tar, patch and coreutils, fetch both repositories' signed tags. Run this command locally for each candidate.

```bash
./verify-installers.sh mainnet "$SIGNED_SITE_TAG" ../nodeup v0.5.14
```

It verifies both annotated tag names and signatures against B13C12D9898E128C1136B022931AB1B112491E63, recreates the NodeUp archive, verifies its detached release checksum signature and prints the two dispatcher SHA-256 values. The checksums can be cached in `.cache/v0.5.14/` (the pinned `UPDATER_VERSION`). A different compression toolchain that changes the archive bytes will fail verification. The site tag binds a security backport to v0.5.8 only. Later releases must include the digest and signature checks themselves.

Compare both hashes with the proposed goal request on a trusted machine. Use the majority multisig procedure in NodeUp's `contract/installer/README.md`. Approve before deployment. An empty `INSTALLER_APP_ID` leaves the registry check off the page. Pin the independently checked network registry ID in the signed tag. The site must never be the sole source of a bootstrap command or registry ID.

Build with `./build.sh mainnet out` (also requires Python 3 and Bun). Verify the bootstrap text against the signed tag. The local goal reads the network and registry before sudo. With no goal, explicitly set NUP_REST=1 to require agreement from two public endpoints. A local node that fails verification never falls back automatically. Each dispatcher pins the network, platform installer and release archive. The platform scripts require GnuPG and a valid signed checksum list.

The Governance view has a guide for seat holders: check in, vote on a proposed release, hold it, or pause installations. It signs in the connected wallet (Pera, Lute, Defly) or writes `goal` and `algokey` commands for the same call. A changed page could ask a wallet for another vote, and wallets show a call's arguments only in their raw view, so the guide lists the values to compare; `goal` on a trusted machine stays the safer way. The page refuses to sign every other governance call. Use the signed NodeUp checkout and docs/GOVERNANCE.md for those, and never connect an attester key to this site.

The [Validator view](https://nup.run/#/validator) supports bookings, cancellations and automatic upgrade preferences on the pinned gate. Connect your Ed25519 delegate in Pera, find a native node by its delegate or a Réti node by validator ID, then choose a release, set a level or decline a digest. The app builds the transactions locally from fresh chain data and simulates them for review before requesting signatures. Verify the validator platform, grants and digest against your node and the fees and deposit in the wallet. Never enter your delegate words into the site.

Run `cd app && bash test/ledger/delegate.sh /path/to/nodeup` on Linux with the v0.5.14 Git tag and private-ledger test dependencies available (in its own PID namespace, see the script). This checks a freshly generated installer delegate against a disposable ledger. It substitutes a local Ed25519 signer for the phone and exercises both native and Réti flows. Set `NUP_E2E` to `guides-e2e.ts` or `guides-cases-e2e.ts` in `app/test/ledger/` to drive every Validator guide in a real browser, or to `governor-e2e.ts` for the governor guide (that one needs an `algokey` with the `pq` command).

## The app

The same page is also an installable app (PWA), with sections for Governance, Validator and Attest on hash routes (`#/gov`, `#/validator`, `#/attest`). The Install section stays plain HTML and works without JavaScript; the app mounts beside it only when another section is opened. Its sources are in `app/` (React, Vite, Bun, Biome, tsgo, `@txnlab/use-wallet` v5 with Pera, Defly and Lute).

- **Contract interface.** `build.sh` copies the gate's ARC-56 interface and program pins out of the same signature-checked NodeUp release. The app checks the live gate's approval program against those pins: a gate running another program is shown read-only.
- **Endpoints.** `networks/<network>.env` names the free Nodely algod and indexer (`ALGOD`, `INDEXER`) and the delegation and Réti registries. The CSP in `_headers` allows exactly these hosts plus the wallet bridges.
- **Service worker.** `sw.js` precaches the page and the governance read path. It never caches or serves the installers, `/m/`, `SHA256SUMS` or chain requests. A new version waits for the user to press Reload.
- **Local copy.** `nup-local.html` is the whole page and app in one file that opens from disk. It has a hash-only script CSP, and its digest is in `SHA256SUMS`.
- **Budget.** `tests/site.sh` holds first paint under 120 KB and the governance read path under 250 KB, gzipped. The wallet SDKs load only on "Connect wallet".

`cd app && bun install`, then run `./build.sh mainnet out/mainnet` from the repository root and serve `out/mainnet` to work on it.

## Tests and deploys

`bash tests/site.sh` builds every network and checks the gate, the release pin, that the installers match the signed release, that an altered checksum list is refused, and that the stylesheet keeps to the named type scale.

Every push to `main` runs the tests, then the `deploy` job ships to the Cloudflare Pages project `nup-run` (GitHub Actions, `.github/workflows/site.yml`). The deploy job uses the `production` environment: it waits until urtho or ctibo approves it in the Actions UI (Review deployments), and only that environment holds the Cloudflare secrets. Pull requests run the tests only. `./deploy.sh <network> [--branch NAME]` deploys by hand, or to a preview alias.

## Licence

AGPL-3.0, like NodeUp. The Inter and JetBrains Mono fonts are under the SIL Open Font License (`fonts/OFL-*.txt`).

Generate local registry-check files with `python3 bootstrap/render.py NETWORK` in the verified signed checkout (networks with an installer registry only). The command fails if the registry ID is unset. Unix reads goal as the invoking user, then uses sudo only for a matching script. Use `ALGORAND_DATA` to select the node, `NUP_GOAL` for a goal executable path, or `NUP_CONTAINER` on Unix for a NodeKit container. Explicit `NUP_REST=1` requires two fresh public endpoint reads and jq on Unix: testnet algonode.cloud and 4160.nodely.dev, mainnet algonode.cloud and algod.algorand.chain.love (`render.py NETWORK hosts`). The deployment script requires both endpoints to return both candidate hashes.

Run `bash tests/verify.sh` for disposable signed tags and `bash tests/bootstrap.sh` for the one-liners. The PowerShell cases run when pwsh is available.
