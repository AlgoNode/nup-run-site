"""Generate local bootstrap files or put the equivalent one-liners on the page."""
import html
from pathlib import Path
import re
import shlex
import sys

genesis = {
    'testnet': 'SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=',
    'mainnet': 'wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=',
}


def command(ext, check):
    if ext == 'sh':
        lines = [line.strip() for line in check.splitlines()]
        body = ' '.join(line if line.endswith(('then', 'do', 'else')) else line + ';' for line in lines)
        return 'bash -c ' + shlex.quote(body) + ' nodeup'
    return '& { ' + ' '.join(line.strip() if line.endswith('{') else line.strip() + ';' for line in check.splitlines()) + ' }'


def main():
    network = sys.argv[1]
    if network not in genesis:
        raise SystemExit('unknown network')
    if len(sys.argv) == 2:
        config = Path('networks', network + '.env').read_text()
        registry = re.search(r'^INSTALLER_APP_ID=([0-9]+)$', config, re.M)
        if not registry:
            raise SystemExit('Installer registry pending deployment')
        registry = registry[1]
        site = re.search(r'^SITE=(https://[a-z0-9.-]+)$', config, re.M)[1]
        page = None
    else:
        registry, site, page = sys.argv[2:]
        text = Path(page).read_text()
    if registry and not re.fullmatch('[1-9][0-9]{0,19}', registry):
        raise SystemExit('invalid installer registry ID')
    for ext in ('sh', 'ps1'):
        check = Path('bootstrap/check.' + ext + '.in').read_text()
        for key, value in [('REGISTRY', registry), ('NETWORK', network), ('SITE', site), ('GENESIS', genesis[network])]:
            check = check.replace('@' + key + '@', value)
        if page is None:
            Path('check.' + ext).write_text(check)
        else:
            body = command(ext, check) if registry else 'Installation pending multisig approval on ' + network
            text = text.replace('@CHECK_' + ext.upper() + '@', html.escape(body))
    if page is not None:
        if not registry:
            text = text.replace('class="copy"', 'class="copy" disabled')
        Path(page).write_text(text)


if __name__ == '__main__':
    main()
