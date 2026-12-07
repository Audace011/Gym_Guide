using System.Security.Cryptography;
using System.Text.Json;
using GymGuide.Data;
using GymGuide.Models;
using GymGuide.Services;
using GymGuide.ViewModels;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace GymGuide.Controllers;

[ApiController]
[Route("api/[controller]")]
public class AuthController : ControllerBase
{
    private readonly UserManager<IdentityUser> _userManager;
    private readonly SignInManager<IdentityUser> _signInManager;
    private readonly ApplicationDbContext _context;
    private readonly IBmiService _bmiService;
    private readonly IRecommendationService _recommendationService;
    private readonly IMemoryCache _cache;
    private readonly IDataProtector _protector;
    private readonly ILogger<AuthController> _logger;

    public AuthController(
        UserManager<IdentityUser> userManager,
        SignInManager<IdentityUser> signInManager,
        ApplicationDbContext context,
        IBmiService bmiService,
        IRecommendationService recommendationService,
        IMemoryCache cache,
        IDataProtectionProvider dataProtectionProvider,
        ILogger<AuthController> logger)
    {
        _userManager = userManager;
        _signInManager = signInManager;
        _context = context;
        _bmiService = bmiService;
        _recommendationService = recommendationService;
        _cache = cache;
        _protector = dataProtectionProvider.CreateProtector("GymGuide.ActivityCookie.v1");
        _logger = logger;
    }

    public class MfaVerifyRequest
    {
        public string ChallengeToken { get; set; } = string.Empty;
        public string Code { get; set; } = string.Empty;
    }

    private sealed class MfaChallengeState
    {
        public string UserId { get; set; } = string.Empty;
        public string Code { get; set; } = string.Empty;
        public bool RememberMe { get; set; }
    }

    [EnableRateLimiting("auth")]
    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] LoginViewModel input)
    {
        if (!ModelState.IsValid)
            return BadRequest(new { message = "Please enter a valid email and password." });

        var user = await _userManager.FindByEmailAsync(input.Email);
        if (user == null)
            return Unauthorized(new { message = "Invalid email or password." });

        var check = await _signInManager.CheckPasswordSignInAsync(user, input.Password, lockoutOnFailure: false);
        if (!check.Succeeded)
            return Unauthorized(new { message = "Invalid email or password." });

        var roles = await _userManager.GetRolesAsync(user);
        bool isPrivileged = roles.Contains("Admin") || roles.Contains("Trainer");

        if (isPrivileged)
        {
            string challengeToken = Guid.NewGuid().ToString("N");
            _cache.Set($"mfa:{challengeToken}", new MfaChallengeState
            {
                UserId = user.Id,
                RememberMe = input.RememberMe
            }, TimeSpan.FromMinutes(5));

            if (!user.TwoFactorEnabled)
            {
                var key = await _userManager.GetAuthenticatorKeyAsync(user);
                if (string.IsNullOrEmpty(key))
                {
                    await _userManager.ResetAuthenticatorKeyAsync(user);
                    key = await _userManager.GetAuthenticatorKeyAsync(user);
                }

                var issuer = Uri.EscapeDataString("GymGuide");
                var account = Uri.EscapeDataString(user.Email ?? user.UserName ?? "user");
                var otpauthUri = $"otpauth://totp/{issuer}:{account}?secret={key}&issuer={issuer}&digits=6";

                return Ok(new
                {
                    requiresMfa = true,
                    requiresEnrollment = true,
                    challengeToken,
                    manualKey = key,
                    otpauthUri,
                    expiresInSeconds = 300,
                    message = "Scan the QR code in Google/Microsoft Authenticator, then enter the 6-digit code to finish setup."
                });
            }

            return Ok(new
            {
                requiresMfa = true,
                requiresEnrollment = false,
                challengeToken,
                expiresInSeconds = 300,
                message = "Enter the 6-digit code from your Authenticator app."
            });
        }

        await _signInManager.SignInAsync(user, input.RememberMe);
        var profile = await BuildAuthResponseAsync(user, roles);
        return Ok(profile);
    }

    [EnableRateLimiting("auth")]
    [HttpPost("verify-mfa")]
    public async Task<IActionResult> VerifyMfa([FromBody] MfaVerifyRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.ChallengeToken) || string.IsNullOrWhiteSpace(request.Code))
            return BadRequest(new { message = "Verification code is required." });

        string cacheKey = $"mfa:{request.ChallengeToken}";
        if (!_cache.TryGetValue(cacheKey, out MfaChallengeState? state) || state == null)
            return Unauthorized(new { message = "Verification session expired. Please sign in again." });

        var user = await _userManager.FindByIdAsync(state.UserId);
        if (user == null)
            return Unauthorized(new { message = "Account not found." });

        var cleanCode = request.Code.Replace(" ", "").Replace("-", "").Trim();
        bool validTotp = await _userManager.VerifyTwoFactorTokenAsync(
            user,
            _userManager.Options.Tokens.AuthenticatorTokenProvider,
            cleanCode);

        if (!validTotp)
            return Unauthorized(new { message = "Invalid authenticator code." });

        if (!user.TwoFactorEnabled)
        {
            await _userManager.SetTwoFactorEnabledAsync(user, true);
        }

        _cache.Remove(cacheKey);

        await _signInManager.SignInAsync(user, state.RememberMe);
        var roles = await _userManager.GetRolesAsync(user);
        var profile = await BuildAuthResponseAsync(user, roles);
        return Ok(profile);
    }

    [HttpPost("register")]
    public async Task<IActionResult> Register([FromBody] RegisterViewModel input)
    {
        if (!ModelState.IsValid)
        {
            var errors = ModelState.Values.SelectMany(v => v.Errors).Select(e => e.ErrorMessage).ToList();
            return BadRequest(new { message = errors.FirstOrDefault() ?? "Invalid registration details.", errors });
        }

        var existingUser = await _userManager.FindByEmailAsync(input.Email);
        if (existingUser != null)
            return Conflict(new { message = "An account with this email already exists." });

        var identityUser = new IdentityUser
        {
            UserName = input.Email,
            Email = input.Email,
            PhoneNumber = input.PhoneNumber,
            EmailConfirmed = true
        };

        var result = await _userManager.CreateAsync(identityUser, input.Password);
        if (!result.Succeeded)
        {
            var errors = result.Errors.Select(e => e.Description).ToList();
            return BadRequest(new { message = errors.FirstOrDefault() ?? "Registration failed.", errors });
        }

        // Public registration always creates a standard Member account (no elevated roles exposed)
        await _userManager.AddToRoleAsync(identityUser, "Member");

        var userEntity = new User
        {
            IdentityUserId = identityUser.Id,
            FullName = input.FullName,
            Email = input.Email,
            PhoneNumber = input.PhoneNumber
        };
        _context.Users.Add(userEntity);
        await _context.SaveChangesAsync();

        var memberEntity = new Member
        {
            UserId = userEntity.UserId,
            DateOfBirth = input.DateOfBirth,
            Gender = input.Gender,
            HeightCm = input.HeightCm,
            Goal = input.Goal
        };
        _context.Members.Add(memberEntity);
        await _context.SaveChangesAsync();

        var bmi = _bmiService.CalculateBmi(input.InitialWeightKg, input.HeightCm);
        var category = _bmiService.GetBmiCategory(bmi);

        _context.WeightLogs.Add(new WeightLog
        {
            MemberId = memberEntity.MemberId,
            WeightKg = input.InitialWeightKg,
            Bmi = bmi,
            Bmicategory = category,
            LoggedAt = DateTime.UtcNow
        });
        await _context.SaveChangesAsync();

        try
        {
            await _recommendationService.AssignRecommendedCourseAsync(memberEntity.MemberId);
        }
        catch
        {
            // Non-critical if no courses exist yet
        }

        await _signInManager.SignInAsync(identityUser, isPersistent: false);
        var profile = await BuildAuthResponseAsync(identityUser, new[] { "Member" });
        return Ok(profile);
    }

    [HttpPost("logout")]
    public async Task<IActionResult> Logout()
    {
        await _signInManager.SignOutAsync();
        Response.Cookies.Delete("GymGuide.Activity");
        return Ok(new { message = "Signed out successfully." });
    }

    [HttpGet("me")]
    public async Task<IActionResult> Me()
    {
        if (User.Identity == null || !User.Identity.IsAuthenticated)
            return Ok(new { authenticated = false });

        var identityUser = await _userManager.GetUserAsync(User);
        if (identityUser == null)
            return Ok(new { authenticated = false });

        var roles = await _userManager.GetRolesAsync(identityUser);
        var profile = await BuildAuthResponseAsync(identityUser, roles);

        // Read encrypted activity cookie if present
        object? activity = null;
        if (Request.Cookies.TryGetValue("GymGuide.Activity", out var rawCookie) && !string.IsNullOrEmpty(rawCookie))
        {
            try
            {
                var json = _protector.Unprotect(rawCookie);
                activity = JsonSerializer.Deserialize<Dictionary<string, object>>(json);
            }
            catch
            {
                // Ignore invalid/expired cookie
            }
        }

        return Ok(new
        {
            authenticated = true,
            user = profile,
            activity
        });
    }

    private async Task<object> BuildAuthResponseAsync(IdentityUser identityUser, IList<string> roles)
    {
        var appUser = await _context.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.IdentityUserId == identityUser.Id || u.Email == identityUser.Email);

        string primaryRole = roles.Contains("Admin") ? "Admin"
            : roles.Contains("Trainer") ? "Trainer"
            : "Member";

        return new
        {
            authenticated = true,
            requiresMfa = false,
            fullName = appUser?.FullName ?? identityUser.Email,
            email = identityUser.Email,
            role = primaryRole
        };
    }
}
