#Requires -Version 7.0
[CmdletBinding()]
param(
    [string]$NodePath,
    [string]$HelperPath,
    [string]$Folder,
    [ValidateRange(1, 2147483647)][int]$TimeoutMs = 480000,
    [ValidateRange(1, 2147483647)][int]$StopWaitMs = 5000
)

# The optional bind probe must leave time for the install job's required checks and cleanup.
# Its old timeout's runtime cause is unknown; supervise the helper, not the installed daemon.
function Wait-OpenCodeProcess {
    param($Child, $Clock, [int]$TimeoutMs, [int]$StopWaitMs)

    $failure = 124
    try {
        # Retain the kernel handle before waiting: never reopen a potentially reused PID at timeout.
        $null = $Child.Handle
        $Child.StandardInput.Close()
        $runDeadline = $TimeoutMs - $StopWaitMs
        $remaining = [int][Math]::Max(0, $runDeadline - $Clock.ElapsedMilliseconds)
        if ($Child.WaitForExit($remaining) -and $Clock.ElapsedMilliseconds -le $runDeadline) {
            return $Child.ExitCode
        }
        [Console]::Error.WriteLine('[opencode-supervise] bind timed out; stopping only the helper')
    } catch {
        $failure = 125
        [Console]::Error.WriteLine('[opencode-supervise] helper supervision failed; stopping only the helper')
    }

    try {
        if (-not $Child.HasExited) { $Child.Kill() }
    } catch {
        # Exit can race Kill(). The bounded wait below, not a successful Kill(), confirms exit.
        [Console]::Error.WriteLine('[opencode-supervise] stop raced exit or failed; confirming helper exit')
    }
    try {
        $remaining = [int][Math]::Max(0, [Math]::Min($StopWaitMs, $TimeoutMs - $Clock.ElapsedMilliseconds))
        if ($Child.WaitForExit($remaining)) { return $failure }
    } catch {
        [Console]::Error.WriteLine('[opencode-supervise] could not confirm helper exit')
    }
    [Console]::Error.WriteLine('[opencode-supervise] helper exit unconfirmed within the total deadline')
    return 125
}

function Invoke-OpenCodeSupervised {
    param([string]$NodePath, [string]$HelperPath, [string]$Folder, [int]$TimeoutMs, [int]$StopWaitMs)

    $PSModuleAutoLoadingPreference = 'None'
    if ($TimeoutMs -le $StopWaitMs -or $StopWaitMs -lt 1) {
        throw 'TimeoutMs must exceed the positive StopWaitMs reserved within it.'
    }
    if (-not [IO.Path]::IsPathFullyQualified($NodePath) -or -not [IO.Path]::IsPathFullyQualified($HelperPath)) {
        throw 'NodePath and HelperPath must be absolute paths.'
    }
    if ([string]::IsNullOrWhiteSpace($Folder)) { throw 'Folder is required.' }

    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $NodePath
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    # On Windows, redirecting stdin makes .NET pass the inherited stdout/stderr handles explicitly.
    # Keep output unredirected: a pipe held by a descendant must not add an unbounded drain.
    $start.RedirectStandardInput = $true
    $start.ArgumentList.Add($HelperPath)
    $start.ArgumentList.Add('bind')
    $start.ArgumentList.Add($Folder)
    $child = [Diagnostics.Process]::new()
    $child.StartInfo = $start
    $clock = [Diagnostics.Stopwatch]::StartNew()
    try {
        if (-not $child.Start()) { throw 'The helper did not start.' }
        return Wait-OpenCodeProcess -Child $child -Clock $clock -TimeoutMs $TimeoutMs -StopWaitMs $StopWaitMs
    } catch {
        [Console]::Error.WriteLine('[opencode-supervise] could not start the helper')
        return 125
    } finally {
        $child.Dispose()
        $clock.Stop()
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        exit (Invoke-OpenCodeSupervised -NodePath $NodePath -HelperPath $HelperPath -Folder $Folder -TimeoutMs $TimeoutMs -StopWaitMs $StopWaitMs)
    } catch {
        [Console]::Error.WriteLine('[opencode-supervise] invalid arguments: ' + $_.Exception.Message)
        exit 125
    }
}
