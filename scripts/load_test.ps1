param(
    [string]$BaseUrl = "http://127.0.0.1:5099",
    [int]$TotalRequests = 120,
    [int]$Concurrency = 12,
    [string]$Endpoint = "/api/public/overview",
    [string]$OutputFile = "scripts/load_test_results.txt"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http
$target = "$BaseUrl$Endpoint"
$handler = New-Object System.Net.Http.HttpClientHandler
$client = New-Object System.Net.Http.HttpClient($handler)
$client.Timeout = [TimeSpan]::FromSeconds(15)

$latencies = [System.Collections.Concurrent.ConcurrentBag[double]]::new()
$errors = 0
$swTotal = [System.Diagnostics.Stopwatch]::StartNew()

$batchSize = $Concurrency
for ($offset = 0; $offset -lt $TotalRequests; $offset += $batchSize) {
    $currentBatch = [Math]::Min($batchSize, $TotalRequests - $offset)
    $tasks = @()
    $timers = @()
    for ($i = 0; $i -lt $currentBatch; $i++) {
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $timers += $sw
        $tasks += $client.GetAsync($target)
    }
    try { [System.Threading.Tasks.Task]::WaitAll($tasks) } catch {}
    for ($i = 0; $i -lt $currentBatch; $i++) {
        $timers[$i].Stop()
        $latencies.Add($timers[$i].Elapsed.TotalMilliseconds)
        if ($tasks[$i].IsFaulted -or -not $tasks[$i].Result.IsSuccessStatusCode) {
            $errors++
        }
    }
}

$swTotal.Stop()
$client.Dispose()

$sorted = $latencies.ToArray() | Sort-Object
$count = $sorted.Count
$p50 = [Math]::Round($sorted[[int][Math]::Floor($count * 0.50)], 2)
$p95 = [Math]::Round($sorted[[int][Math]::Min($count - 1, [Math]::Floor($count * 0.95))], 2)
$avg = [Math]::Round(($sorted | Measure-Object -Average).Average, 2)
$rps = [Math]::Round($count / $swTotal.Elapsed.TotalSeconds, 2)
$errRate = [Math]::Round(($errors / $count) * 100, 2)

$report = @"
=== GymGuide Load Test Results ===
Timestamp (UTC): $([DateTime]::UtcNow.ToString("u"))
Target URL:      $target
Total Requests:  $count
Concurrency:     $Concurrency
Duration (s):    $([Math]::Round($swTotal.Elapsed.TotalSeconds, 2))
Requests/sec:    $rps
Avg Latency:     $avg ms
p50 Latency:     $p50 ms
p95 Latency:     $p95 ms
Errors:          $errors ($errRate%)
"@

$report | Tee-Object -FilePath $OutputFile
