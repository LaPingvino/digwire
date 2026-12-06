# uia-read.ps1 -Title <part of the window title> -ExpectName <a control's name> [-Out <file>]
#
# Reads a window through Windows UI Automation, the API screen readers
# (NVDA, JAWS, Narrator) use: the window's tree with control types and
# names. Asking is itself what a screen reader does, so a browser that
# builds its accessibility tree only on request is asked here as one
# would ask it. Exits 1 if the window is not found or no control in it has
# ExpectName as its name.
param(
    [Parameter(Mandatory = $true)][string]$Title,
    [Parameter(Mandatory = $true)][string]$ExpectName,
    [string]$Out = "uia-tree.txt",
    [int]$WaitSeconds = 60
)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
$TW = [System.Windows.Automation.TreeWalker]::RawViewWalker

function FindWindow {
    foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,
            [System.Windows.Automation.Condition]::TrueCondition)) {
        # the browser's window of that title (not a console window whose
        # title names digwire.exe)
        $proc = Get-Process -Id $w.Current.ProcessId -ErrorAction SilentlyContinue
        if ($w.Current.Name -eq $Title -and $proc -and $proc.ProcessName -in @("msedge", "chrome", "brave")) { return $w }
    }
    return $null
}

$lines = New-Object System.Collections.Generic.List[string]
$stats = @{ elements = 0; named = 0; found = $false }
# text a braille display would show that is only emoji (decoration a screen
# reader should skip), and buttons with no name at all
$emojiOnly = New-Object System.Collections.Generic.List[string]
$unnamed = New-Object System.Collections.Generic.List[string]
$emoji = '^[\p{So}\p{Sk}\uFE0F\u200D\s\uD800-\uDFFF]+$'

function Describe($el, $depth) {
    if ($depth -gt 40) { return }
    $c = $el.Current
    $stats.elements++
    if ($c.Name) { $stats.named++ }
    if ($c.Name -eq $ExpectName) { $stats.found = $true }
    if ($c.ControlType -eq [System.Windows.Automation.ControlType]::Text -and $c.Name -and $c.Name -match $emoji) { $emojiOnly.Add($c.Name) }
    $type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    $lines.Add(("  " * $depth) + "$type '$($c.Name)'")
    $child = $TW.GetFirstChild($el)
    while ($child) {
        Describe $child ($depth + 1)
        $child = $TW.GetNextSibling($child)
    }
}

# the window, then its tree, asked again until the name shows or time is up
# (the page loads, and the browser builds its tree once asked)
$window = $null
for ($i = 0; $i -lt $WaitSeconds; $i++) {
    if (-not $window) { $window = FindWindow }
    if ($window) {
        $lines.Clear(); $stats.elements = 0; $stats.named = 0; $stats.found = $false; $emojiOnly.Clear()
        Describe $window 0
        if ($stats.found) { break }
    }
    Start-Sleep -Seconds 1
}
if (-not $window) {
    Write-Output "no window named '*$Title*'; top-level windows:"
    foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,
            [System.Windows.Automation.Condition]::TrueCondition)) { Write-Output "  [$($w.Current.ProcessId)] $($w.Current.Name)" }
    exit 1
}
$lines | Set-Content -Path $Out -Encoding utf8
$lines | Select-Object -First 80 | ForEach-Object { Write-Output $_ }
Write-Output "elements: $($stats.elements), named: $($stats.named)"
# what has the keyboard focus: what a screen reader reads first
$f = $AE::FocusedElement
if ($f) { Write-Output "focus: $($f.Current.ControlType.ProgrammaticName) '$($f.Current.Name)' in process $($f.Current.ProcessId)" }
if (-not $stats.found) {
    Write-Output "no control named '$ExpectName': a screen reader finds nothing of the interface"
    exit 1
}
Write-Output "found '$ExpectName'"
if ($emojiOnly.Count -gt 0) {
    Write-Output "text that is only emoji ($($emojiOnly.Count)): $($emojiOnly -join ' ')"
    exit 1
}
exit 0
