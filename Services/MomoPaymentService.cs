using System.Globalization;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;

namespace GymGuide.Services;

public class MomoPaymentResult
{
    public string Status { get; set; } = "Failed"; // Completed | Pending | Failed
    public string ReferenceId { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public string? ProviderReason { get; set; }
}

/// <summary>
/// Integrates with MTN MoMo Collections API (Sandbox/Live) using environment variables,
/// caches short-lived access tokens in IMemoryCache, and automatically verifies
/// transaction completion in the same request.
/// </summary>
public class MomoPaymentService
{
    private const string TokenCacheKey = "momo:collections:access_token";
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly IMemoryCache _cache;
    private readonly IConfiguration _config;
    private readonly ILogger<MomoPaymentService> _logger;

    public MomoPaymentService(
        IHttpClientFactory httpClientFactory,
        IMemoryCache cache,
        IConfiguration config,
        ILogger<MomoPaymentService> logger)
    {
        _httpClientFactory = httpClientFactory;
        _cache = cache;
        _config = config;
        _logger = logger;
    }

    public bool IsConfigured()
    {
        return !string.IsNullOrWhiteSpace(GetSetting("MOMO_SUBSCRIPTION_KEY")) &&
               !string.IsNullOrWhiteSpace(GetSetting("MOMO_API_USER")) &&
               !string.IsNullOrWhiteSpace(GetSetting("MOMO_API_KEY"));
    }

    public static string? NormalizeMsisdn(string? phone)
    {
        if (string.IsNullOrWhiteSpace(phone)) return null;
        var digits = new string(phone.Where(char.IsDigit).ToArray());
        if (digits.StartsWith("07") && digits.Length == 10)
            digits = "25" + digits; // Local 078xxxxxxx -> 25078xxxxxxx

        return digits.Length is >= 9 and <= 15 ? digits : null;
    }

    public string GetCurrency()
    {
        var configured = GetSetting("MOMO_CURRENCY");
        if (!string.IsNullOrWhiteSpace(configured))
            return configured.ToUpperInvariant();

        var env = GetSetting("MOMO_TARGET_ENV") ?? "sandbox";
        return string.Equals(env, "sandbox", StringComparison.OrdinalIgnoreCase) ? "EUR" : "RWF";
    }

    public async Task<MomoPaymentResult> RequestAndAutoVerifyAsync(
        decimal amount,
        string msisdn,
        string planName,
        string externalId,
        CancellationToken cancellationToken = default)
    {
        var referenceId = Guid.NewGuid().ToString();

        if (!IsConfigured())
        {
            return new MomoPaymentResult
            {
                Status = "Failed",
                ReferenceId = referenceId,
                Message = "MTN MoMo API credentials are not configured on this server."
            };
        }

        try
        {
            var token = await GetAccessTokenAsync(cancellationToken);
            if (string.IsNullOrEmpty(token))
            {
                return new MomoPaymentResult
                {
                    Status = "Failed",
                    ReferenceId = referenceId,
                    Message = "Could not authenticate with MTN MoMo gateway."
                };
            }

            var baseUrl = (GetSetting("MOMO_BASE_URL") ?? "https://sandbox.momodeveloper.mtn.com").TrimEnd('/');
            var subKey = GetSetting("MOMO_SUBSCRIPTION_KEY")!;
            var targetEnv = GetSetting("MOMO_TARGET_ENV") ?? "sandbox";
            var currency = GetCurrency();

            var client = _httpClientFactory.CreateClient();
            using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/collection/v1_0/requesttopay");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            req.Headers.Add("X-Reference-Id", referenceId);
            req.Headers.Add("X-Target-Environment", targetEnv);
            req.Headers.Add("Ocp-Apim-Subscription-Key", subKey);

            var payload = new
            {
                amount = Math.Round(amount, 2).ToString("0.##", CultureInfo.InvariantCulture),
                currency,
                externalId,
                payer = new
                {
                    partyIdType = "MSISDN",
                    partyId = msisdn
                },
                payerMessage = $"GymGuide {planName}",
                payeeNote = $"GymGuide plan payment ({externalId})"
            };

            req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
            using var resp = await client.SendAsync(req, cancellationToken);

            if (resp.StatusCode != System.Net.HttpStatusCode.Accepted &&
                resp.StatusCode != System.Net.HttpStatusCode.Created)
            {
                var errBody = await resp.Content.ReadAsStringAsync(cancellationToken);
                _logger.LogWarning("MTN MoMo requesttopay returned {StatusCode}: {Body}", (int)resp.StatusCode, errBody);
                return new MomoPaymentResult
                {
                    Status = "Failed",
                    ReferenceId = referenceId,
                    Message = $"MTN MoMo rejected the payment request ({(int)resp.StatusCode})."
                };
            }

            // Automatic verification within the same request (exits immediately once MTN finalizes)
            int[] delaysMs = { 1500, 2000, 2500, 3000, 3000 };
            MomoPaymentResult latest = new() { Status = "Pending", ReferenceId = referenceId };

            foreach (var delay in delaysMs)
            {
                await Task.Delay(delay, cancellationToken);
                latest = await CheckTransactionStatusAsync(referenceId, cancellationToken);
                if (latest.Status is "Completed" or "Failed")
                    return latest;
            }

            return latest;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "MTN MoMo payment request failed for ref {ReferenceId}", referenceId);
            return new MomoPaymentResult
            {
                Status = "Failed",
                ReferenceId = referenceId,
                Message = "Could not reach MTN MoMo service. Please try again."
            };
        }
    }

    public async Task<MomoPaymentResult> CheckTransactionStatusAsync(string referenceId, CancellationToken cancellationToken = default)
    {
        if (!IsConfigured())
        {
            return new MomoPaymentResult
            {
                Status = "Failed",
                ReferenceId = referenceId,
                Message = "MTN MoMo API credentials are not configured."
            };
        }

        var token = await GetAccessTokenAsync(cancellationToken);
        if (string.IsNullOrEmpty(token))
        {
            return new MomoPaymentResult
            {
                Status = "Pending",
                ReferenceId = referenceId,
                Message = "Unable to authenticate with MTN MoMo right now."
            };
        }

        var baseUrl = (GetSetting("MOMO_BASE_URL") ?? "https://sandbox.momodeveloper.mtn.com").TrimEnd('/');
        var subKey = GetSetting("MOMO_SUBSCRIPTION_KEY")!;
        var targetEnv = GetSetting("MOMO_TARGET_ENV") ?? "sandbox";

        var client = _httpClientFactory.CreateClient();
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/collection/v1_0/requesttopay/{referenceId}");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Headers.Add("X-Target-Environment", targetEnv);
        req.Headers.Add("Ocp-Apim-Subscription-Key", subKey);

        using var resp = await client.SendAsync(req, cancellationToken);
        var body = await resp.Content.ReadAsStringAsync(cancellationToken);

        if (!resp.IsSuccessStatusCode)
        {
            _logger.LogWarning("MTN MoMo status check {Ref} returned {StatusCode}: {Body}", referenceId, (int)resp.StatusCode, body);
            return new MomoPaymentResult
            {
                Status = "Pending",
                ReferenceId = referenceId,
                Message = "Payment is still awaiting confirmation from MTN MoMo."
            };
        }

        using var doc = JsonDocument.Parse(body);
        var mtnStatus = doc.RootElement.TryGetProperty("status", out var s) ? s.GetString() ?? "PENDING" : "PENDING";
        var reason = doc.RootElement.TryGetProperty("reason", out var r) ? r.GetString() : null;

        if (string.Equals(mtnStatus, "SUCCESSFUL", StringComparison.OrdinalIgnoreCase))
        {
            return new MomoPaymentResult
            {
                Status = "Completed",
                ReferenceId = referenceId,
                Message = "Payment confirmed by MTN MoMo! Your membership plan is active."
            };
        }

        if (string.Equals(mtnStatus, "FAILED", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(mtnStatus, "REJECTED", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(mtnStatus, "TIMEOUT", StringComparison.OrdinalIgnoreCase))
        {
            return new MomoPaymentResult
            {
                Status = "Failed",
                ReferenceId = referenceId,
                ProviderReason = reason,
                Message = string.IsNullOrWhiteSpace(reason)
                    ? $"MTN MoMo payment {mtnStatus.ToLowerInvariant()}."
                    : $"MTN MoMo payment failed ({reason})."
            };
        }

        return new MomoPaymentResult
        {
            Status = "Pending",
            ReferenceId = referenceId,
            Message = "Payment prompt sent to your phone. Status will auto-update once confirmed."
        };
    }

    private async Task<string?> GetAccessTokenAsync(CancellationToken cancellationToken)
    {
        if (_cache.TryGetValue(TokenCacheKey, out string? cachedToken) && !string.IsNullOrEmpty(cachedToken))
            return cachedToken;

        var baseUrl = (GetSetting("MOMO_BASE_URL") ?? "https://sandbox.momodeveloper.mtn.com").TrimEnd('/');
        var subKey = GetSetting("MOMO_SUBSCRIPTION_KEY")!;
        var apiUser = GetSetting("MOMO_API_USER")!;
        var apiKey = GetSetting("MOMO_API_KEY")!;

        var client = _httpClientFactory.CreateClient();
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/collection/token/");
        var basic = Convert.ToBase64String(Encoding.ASCII.GetBytes($"{apiUser}:{apiKey}"));
        req.Headers.Authorization = new AuthenticationHeaderValue("Basic", basic);
        req.Headers.Add("Ocp-Apim-Subscription-Key", subKey);

        using var resp = await client.SendAsync(req, cancellationToken);
        if (!resp.IsSuccessStatusCode)
        {
            var body = await resp.Content.ReadAsStringAsync(cancellationToken);
            _logger.LogWarning("MTN MoMo token request failed ({StatusCode}): {Body}", (int)resp.StatusCode, body);
            return null;
        }

        var json = await resp.Content.ReadAsStringAsync(cancellationToken);
        using var doc = JsonDocument.Parse(json);
        var token = doc.RootElement.TryGetProperty("access_token", out var t) ? t.GetString() : null;
        int expiresIn = doc.RootElement.TryGetProperty("expires_in", out var e) && e.TryGetInt32(out var secs) ? secs : 3600;

        if (!string.IsNullOrEmpty(token))
        {
            var ttl = TimeSpan.FromSeconds(Math.Max(60, expiresIn - 120));
            _cache.Set(TokenCacheKey, token, ttl);
        }

        return token;
    }

    private string? GetSetting(string key)
    {
        var envVal = Environment.GetEnvironmentVariable(key);
        return !string.IsNullOrWhiteSpace(envVal) ? envVal : _config[key];
    }
}
