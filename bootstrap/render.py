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
# The two public algod endpoints NUP_REST=1 requires to agree, from different providers where we have them.
rest_hosts = {
    'testnet': ['https://testnet-api.algonode.cloud', 'https://testnet-api.4160.nodely.dev'],
    'mainnet': ['https://mainnet-api.algonode.cloud', 'https://algod.algorand.chain.love'],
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
    if sys.argv[2:] == ['hosts']:
        print('\n'.join(rest_hosts[network]))
        return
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
        # The registry check exists only on a network with an installer registry (mainnet has none: its verified
        # install reads the gate's own script boxes). Without one, the page drops every <!--registry--> part.
        marked = re.compile(r'[ ]*<!--registry-->\n?(.*?)[ ]*<!--/registry-->(\n?)', re.S)
        keep = lambda m: m[1] if m[1].endswith('\n') else m[1] + m[2]
        text = marked.sub(keep if registry else (lambda m: ''), text)
    if registry and not re.fullmatch('[1-9][0-9]{0,19}', registry):
        raise SystemExit('invalid installer registry ID')
    for ext in ('sh', 'ps1'):
        check = Path('bootstrap/check.' + ext + '.in').read_text()
        hosts = ' '.join(rest_hosts[network]) if ext == 'sh' else ','.join(f"'{h}'" for h in rest_hosts[network])
        for key, value in [('REGISTRY', registry), ('NETWORK', network), ('SITE', site), ('GENESIS', genesis[network]),
                           ('REST_HOSTS_' + ext.upper(), hosts)]:
            check = check.replace('@' + key + '@', value)
        if page is None:
            Path('check.' + ext).write_text(check)
        else:
            body = command(ext, check) if registry else 'Installation pending multisig approval on ' + network
            text = text.replace('@CHECK_' + ext.upper() + '@', html.escape(body))
    if page is not None:
        Path(page).write_text(text)


if __name__ == '__main__':
    main()
