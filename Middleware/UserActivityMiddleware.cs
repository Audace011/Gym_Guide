using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;

namespace GymGuide.Middleware;

/// <summary>
/// Tracks authenticated user activity using an encrypted HttpOnly cookie
/// with strict past/future timestamp bounds.
/// </summary>
public class UserActivityMiddleware
{
    private const string CookieName = "GymGuide.Activity";
    private readonly RequestDelegate _next;
    private readonly IDataProtector _protector;

    public UserActivityMiddleware(RequestDelegate next, IDataProtectionProvider dataProtectionProvider)
    {
        _next = next;
        _protector = dataProtectionProvider.CreateProtector("GymGuide.ActivityCookie.v1");
    }

    public async Task InvokeAsync(HttpContext context)
    {
        if (context.User.Identity?.IsAuthenticated == true &&
            context.Request.Path.StartsWithSegments("/api") &&
            !context.Request.Path.StartsWithSegments("/api/public/health") &&
            !context.Request.Path.StartsWithSegments("/api/auth/logout"))
        {
            var now = DateTimeOffset.UtcNow;
            var payload = new Dictionary<string, string>
            {
                ["lastEndpoint"] = context.Request.Path.Value ?? "/",
                ["lastMethod"] = context.Request.Method,
                ["lastSeenUtc"] = now.ToString("O"),
                ["notBeforeUtc"] = now.AddMinutes(-5).ToString("O"),
                ["expiresUtc"] = now.AddHours(8).ToString("O")
            };

            var encrypted = _protector.Protect(JsonSerializer.Serialize(payload));
            context.Response.Cookies.Append(CookieName, encrypted, new CookieOptions
            {
                HttpOnly = true,
                SameSite = SameSiteMode.Lax,
                Secure = context.Request.IsHttps,
                Expires = now.AddHours(8)
            });
        }

        await _next(context);
    }
}
