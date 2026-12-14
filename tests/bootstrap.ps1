# Run the page's Windows copy command as a console would, in Windows PowerShell 5.1 and pwsh 7, with LF and CRLF.
#   tests/bootstrap.ps1 PAGE    PAGE: a copy of index.html.in after `bootstrap/render.py testnet 1234 https://nup.run PAGE`
# Checks that the text spans several lines, each but the last ending in a backtick, that every partial paste leaves the
# console waiting for more, that the whole text is one command, and that an option typed after it reaches the installer.
param([Parameter(Mandatory = $true)][string]$Page)
$ErrorActionPreference = 'Stop'
function Fail([string]$Why) { Write-Host "FAIL ps1 ($($PSVersionTable.PSVersion)): $Why"; exit 1 }

$found = @([regex]::Matches([IO.File]::ReadAllText($Page), '<pre><code>([\s\S]*?)</code></pre>') |
    ForEach-Object { [Net.WebUtility]::HtmlDecode($_.Groups[1].Value) } | Where-Object { $_.StartsWith('& {') })
if ($found.Count -ne 1) { Fail "expected one Windows copy command, found $($found.Count)" }
# render.py writes the page with CRLF on Windows; the served page has LF. Both line endings run below.
$text = $found[0] -replace "`r`n", "`n"
$lines = $text -split "`n"
if ($lines.Count -lt 10) { Fail 'the command is not laid out over several lines' }
for ($i = 0; $i -lt $lines.Count - 1; $i++) {
    if (!$lines[$i].EndsWith(' `')) { Fail "line $($i + 1) lacks the backtick continuation: $($lines[$i])" }
}
foreach ($line in $lines) { if ($line -ne $line.TrimEnd() -or $line.Contains("`t")) { Fail "trailing whitespace or tab: $line" } }
if ($lines[-1] -cne '}') { Fail 'the last line is not the closing brace' }

$tokens = $null; $errors = $null
# A console runs pasted input at a line break only once it parses: every partial paste must be incomplete input.
for ($i = 1; $i -lt $lines.Count; $i++) {
    $null = [Management.Automation.Language.Parser]::ParseInput(($lines[0..($i - 1)] -join "`r`n"), [ref]$tokens, [ref]$errors)
    if (!($errors | Where-Object { $_.IncompleteInput })) { Fail "the console would run the first $i lines on their own" }
}
foreach ($eol in "`n", "`r`n") {
    $ast = [Management.Automation.Language.Parser]::ParseInput((($lines -join $eol) + ' -Plan'), [ref]$tokens, [ref]$errors)
    if ($errors) { Fail "parse error: $($errors[0].Message)" }
    $statements = $ast.EndBlock.Statements
    if ($statements.Count -ne 1 -or $statements[0].PipelineElements.Count -ne 1) { Fail 'the text is more than one command' }
    $elements = $statements[0].PipelineElements[0].CommandElements
    if ($elements.Count -ne 2 -or $elements[1].Extent.Text -cne '-Plan') { Fail 'an option after the closing brace does not reach the command' }
}

# Run it with a mocked goal and download; the "installer" records the arguments it received.
$work = Join-Path ([IO.Path]::GetTempPath()) ('nup-bootstrap-' + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory $work | Out-Null
try {
    $ran = Join-Path $work 'ran'
    $script:installer = "Add-Content -LiteralPath '$ran' -Value ('ran ' + (`$args -join ' '))"
    $script:pin = -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($script:installer)) | ForEach-Object { $_.ToString('x2') })
    $script:genesis = 'SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI='
    function Invoke-WebRequest([switch]$UseBasicParsing, [string]$Uri, [string]$OutFile) {
        if ($Uri -cne 'https://nup.run/install.ps1') { throw "unexpected download $Uri" }
        [IO.File]::WriteAllText($OutFile, $script:installer)
    }
    function nup-test-goal {
        switch ($args[0]) {
            'node' { "Genesis hash: $script:genesis"; 'Time since last block: 0.1s'; 'Sync Time: 0.0s' }
            'app' { if ("$args" -cne 'app box info --app-id 1234 -n str:install.ps1') { throw "unexpected goal $args" }; 'Name:  str:install.ps1'; "Value: str:$script:pin" }
            default { throw "unexpected goal $args" }
        }
    }
    $env:NUP_GOAL = 'nup-test-goal'
    Remove-Item Env:NUP_REST, Env:ALGORAND_DATA -ErrorAction Ignore
    $run = {
        param([string]$Source)
        Remove-Item -LiteralPath $ran -ErrorAction Ignore
        $global:LASTEXITCODE = 0
        try { & ([scriptblock]::Create($Source)) *> $null; $true } catch { $false }
    }
    foreach ($eol in "`n", "`r`n") {
        $name = if ($eol -eq "`n") { 'LF' } else { 'CRLF' }
        if (!(& $run (($lines -join $eol) + ' -Plan'))) { Fail "$name command failed" }
        if (!(Test-Path -LiteralPath $ran) -or (Get-Content -LiteralPath $ran) -cne 'ran -Plan') { Fail "$name command did not pass -Plan to the installer" }
        $script:genesis = 'wrong'
        if (& $run ($lines -join $eol)) { Fail "$name command accepted the wrong network" }
        $script:genesis = 'SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI='
        $saved = $script:installer; $script:installer += ' # changed'
        if (& $run ($lines -join $eol)) { Fail "$name command ran an unapproved installer" }
        $script:installer = $saved
        if (Test-Path -LiteralPath $ran) { Fail "$name command ran the installer after a failed check" }
    }
} finally { Remove-Item -LiteralPath $work -Recurse -Force }
Write-Host "PASS ps1 ($($PSVersionTable.PSEdition) $($PSVersionTable.PSVersion)): $($lines.Count)-line command, backtick continuations, one command with LF and CRLF, -Plan reaches the installer"
