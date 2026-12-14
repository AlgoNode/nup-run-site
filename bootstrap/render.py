"""Generate local bootstrap files or put the equivalent one-liners on the page."""
import html
from pathlib import Path
import re
import sys

genesis = {
    'testnet': 'SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=',
    'mainnet': 'wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=',
}


def command(ext, check):
    """One command that runs the check, laid out one statement per line with line continuations.

    Unix: bash -c '<script>' nodeup, where each line inside the quotes ends in ' \\' (bash joins them). Windows:
    & { <script> }, where each line ends in ' `'. Only the last line can take installer options. No line may end in
    whitespace (it breaks a continuation) or hold a tab (a pasted tab completes).
    """
    cont = ' \\' if ext == 'sh' else ' `'
    opens = ('then', 'do', 'else') if ext == 'sh' else ('{',)
    lines = []
    for line in check.splitlines():
        depth = (len(line) - len(line.lstrip(' '))) // 4
        line = line.strip()
        lines.append('  ' * (depth + 1) + (line if line.endswith(opens) else line + ';'))
    lines[-1] = lines[-1].removesuffix(';')
    if ext == 'sh':
        # One single-quoted argument over all lines, '\'' writing a quote; the closing quote and $0 end it.
        body = '\n'.join([cont] + [line + cont for line in lines] + [''])
        text = "bash -c '" + body.replace("'", "'\\''") + "' nodeup"
    else:
        text = '\n'.join(['& {' + cont] + [line + cont for line in lines] + ['}'])
    for line in text.splitlines():
        if line != line.rstrip() or '\t' in line or '\r' in line:
            raise SystemExit('one-liner line ends in whitespace or holds a tab: ' + line)
    return text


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
