using System.Net;
using System.Net.Mail;

namespace GymGuide.Services;

/// <summary>
/// Sends 6-digit MFA verification codes via SMTP (configured via environment variables).
/// </summary>
public class EmailOtpService
{
    private readonly IConfiguration _config;
    private readonly ILogger<EmailOtpService> _logger;

    public EmailOtpService(IConfiguration config, ILogger<EmailOtpService> logger)
    {
        _config = config;
        _logger = logger;
    }

    public bool IsConfigured()
    {
        return !string.IsNullOrWhiteSpace(GetSetting("SMTP_USER")) &&
               !string.IsNullOrWhiteSpace(GetSetting("SMTP_PASS"));
    }

    public async Task<(bool Sent, string? Error)> SendOtpAsync(string toEmail, string code)
    {
        if (!IsConfigured())
        {
            _logger.LogWarning("SMTP_USER or SMTP_PASS is not configured; cannot send MFA email.");
            return (false, "Email OTP service is not configured on the server (set SMTP_USER and SMTP_PASS).");
        }

        var host = GetSetting("SMTP_HOST") ?? "smtp.gmail.com";
        var port = int.TryParse(GetSetting("SMTP_PORT"), out var p) ? p : 587;
        var user = GetSetting("SMTP_USER")!;
        var pass = GetSetting("SMTP_PASS")!;
        var from = GetSetting("SMTP_FROM") ?? user;

        try
        {
            using var client = new SmtpClient(host, port)
            {
                EnableSsl = true,
                Credentials = new NetworkCredential(user, pass),
                Timeout = 15000
            };

            using var message = new MailMessage(from, toEmail)
            {
                Subject = "GymGuide Verification Code",
                Body = $"Your GymGuide 6-digit verification code is: {code}\n\nThis code expires in 5 minutes.",
                IsBodyHtml = false
            };

            await client.SendMailAsync(message);
            return (true, null);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to send MFA OTP email to {Email}", toEmail);
            return (false, "Could not send verification email. Please check SMTP configuration.");
        }
    }

    private string? GetSetting(string key)
    {
        var envVal = Environment.GetEnvironmentVariable(key);
        return !string.IsNullOrWhiteSpace(envVal) ? envVal : _config[key];
    }
}
