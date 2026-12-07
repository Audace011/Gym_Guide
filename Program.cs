using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using GymGuide.Data;
using GymGuide.Middleware;
using GymGuide.Services;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

// Load local .env secrets if present (never overrides host environment variables like Render)
var envPath = Path.Combine(builder.Environment.ContentRootPath, ".env");
if (File.Exists(envPath))
{
    foreach (var rawLine in File.ReadAllLines(envPath))
    {
        var line = rawLine.Trim();
        if (string.IsNullOrEmpty(line) || line.StartsWith('#')) continue;
        var idx = line.IndexOf('=');
        if (idx <= 0) continue;
        var key = line[..idx].Trim();
        var val = line[(idx + 1)..].Trim().Trim('"', '\'');
        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable(key)))
            Environment.SetEnvironmentVariable(key, val);
    }
}

// ── Database provider selection ──────────────────────────────────────────────
// Priority: DATABASE_URL env var (Render PostgreSQL) → appsettings connection string
var databaseUrl = Environment.GetEnvironmentVariable("DATABASE_URL");
var defaultConn = builder.Configuration.GetConnectionString("DefaultConnection");

string connectionString;
bool usePostgres = !string.IsNullOrEmpty(databaseUrl) ||
                   (defaultConn != null && (defaultConn.StartsWith("postgres", StringComparison.OrdinalIgnoreCase) || defaultConn.Contains("Host=")));
bool isSqlite = false;

if (usePostgres)
{
    var rawUrl = (!string.IsNullOrEmpty(databaseUrl) ? databaseUrl : defaultConn!).Trim().Trim('"', '\'');
    if (rawUrl.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase) ||
        rawUrl.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
    {
        var uri = new Uri(rawUrl);
        var userInfo = uri.UserInfo.Split(':', 2);
        var user = Uri.UnescapeDataString(userInfo[0]);
        var password = userInfo.Length > 1 ? Uri.UnescapeDataString(userInfo[1]) : "";
        var port = uri.Port > 0 ? uri.Port : 5432;
        var database = uri.AbsolutePath.TrimStart('/');

        connectionString = $"Host={uri.Host};Port={port};Database={database};Username={user};Password={password};SSL Mode=Prefer;Trust Server Certificate=true";
    }
    else
    {
        connectionString = rawUrl;
    }
}
else
{
    connectionString = defaultConn ?? "Data Source=GymGuide.db";
    isSqlite = builder.Configuration.GetValue<bool?>("UseSqlite") ?? true;
}

if (usePostgres)
{
    builder.Services.AddDbContext<AuthDbContext>(options => options.UseNpgsql(connectionString));
    builder.Services.AddDbContext<ApplicationDbContext>(options => options.UseNpgsql(connectionString));
}
else if (isSqlite)
{
    builder.Services.AddDbContext<AuthDbContext>(options => options.UseSqlite(connectionString));
    builder.Services.AddDbContext<ApplicationDbContext>(options => options.UseSqlite(connectionString));
}
else
{
    builder.Services.AddDbContext<AuthDbContext>(options => options.UseSqlServer(connectionString));
    builder.Services.AddDbContext<ApplicationDbContext>(options => options.UseSqlServer(connectionString));
}

// ── Identity & Cookie Security ───────────────────────────────────────────────
builder.Services.AddIdentity<IdentityUser, IdentityRole>(options =>
{
    options.SignIn.RequireConfirmedAccount = false;
    options.Password.RequireDigit = false;
    options.Password.RequireNonAlphanumeric = false;
    options.Password.RequireUppercase = false;
    options.Password.RequiredLength = 6;
})
.AddEntityFrameworkStores<AuthDbContext>()
.AddDefaultTokenProviders();

builder.Services.ConfigureApplicationCookie(options =>
{
    options.Cookie.HttpOnly = true;
    options.Cookie.SameSite = SameSiteMode.Lax;
    options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
    options.ExpireTimeSpan = TimeSpan.FromHours(8);
    options.SlidingExpiration = true;
    options.Events.OnRedirectToLogin = ctx =>
    {
        ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    };
    options.Events.OnRedirectToAccessDenied = ctx =>
    {
        ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    };
});

// ── Web API, Caching & Performance ───────────────────────────────────────────
builder.Services.AddControllers()
    .AddJsonOptions(options =>
    {
        options.JsonSerializerOptions.ReferenceHandler = ReferenceHandler.IgnoreCycles;
        options.JsonSerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase;
    });

builder.Services.AddMemoryCache();
builder.Services.AddResponseCompression(options =>
{
    options.EnableForHttps = true;
});
builder.Services.AddResponseCaching();
builder.Services.AddDataProtection();
builder.WebHost.ConfigureKestrel(options =>
{
    options.Limits.MaxRequestBodySize = 1_048_576; // 1 MB bounded request size
});

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.OnRejected = async (ctx, token) =>
    {
        ctx.HttpContext.Response.ContentType = "application/json";
        await ctx.HttpContext.Response.WriteAsJsonAsync(
            new { message = "Too many requests. Please wait a minute and try again." }, token);
    };
    options.AddPolicy("auth", httpContext =>
        RateLimitPartition.GetFixedWindowLimiter(
            partitionKey: httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            factory: _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 10,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0
            }));
});

builder.Services.AddHttpClient();

// ── Application Business Services ────────────────────────────────────────────
builder.Services.AddScoped<BmiService>();
builder.Services.AddScoped<IBmiService, BmiService>();
builder.Services.AddScoped<IRecommendationService, RecommendationService>();
builder.Services.AddScoped<RecommendationService>();
builder.Services.AddScoped<WorkoutService>();
builder.Services.AddScoped<ITrainerAssignmentService, TrainerAssignmentService>();
builder.Services.AddScoped<MomoPaymentService>();
builder.Services.AddScoped<EmailOtpService>();

var app = builder.Build();

// Trust Render's reverse proxy headers
var forwardedOptions = new ForwardedHeadersOptions
{
    ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto
};
forwardedOptions.KnownIPNetworks.Clear();
forwardedOptions.KnownProxies.Clear();
app.UseForwardedHeaders(forwardedOptions);

using (var scope = app.Services.CreateScope())
{
    try
    {
        await DbInitializer.SeedAsync(scope.ServiceProvider);
    }
    catch (Exception ex)
    {
        var logger = scope.ServiceProvider.GetRequiredService<ILogger<Program>>();
        logger.LogWarning(ex, "An error occurred while seeding the database.");
    }
}

if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler(errorApp =>
    {
        errorApp.Run(async context =>
        {
            context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            context.Response.ContentType = "application/json";
            await context.Response.WriteAsJsonAsync(new { message = "An unexpected server error occurred." });
        });
    });
}
else
{
    app.UseDeveloperExceptionPage();
}

if (!app.Environment.IsProduction())
{
    app.UseHttpsRedirection();
}

app.UseResponseCompression();
app.UseResponseCaching();
app.UseDefaultFiles();
app.UseStaticFiles();

app.UseRouting();
app.UseRateLimiter();

app.UseAuthentication();
app.UseAuthorization();
app.UseMiddleware<UserActivityMiddleware>();

app.MapControllers();
app.MapFallbackToFile("index.html");

if (args.Contains("--test"))
{
    using var testScope = app.Services.CreateScope();
    var ctx = testScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
    var results = await GymGuide.Tests.UnitTestsRunner.RunAllTestsAsync(ctx);
    int passed = results.Count(r => r.Passed);
    Console.WriteLine($"\n================ TEST RESULTS: {passed}/{results.Count} PASSED ================");
    foreach (var r in results)
    {
        Console.WriteLine($"[{(r.Passed ? "PASS" : "FAIL")}] {r.TestName}: {r.Message}");
    }
    Environment.Exit(passed == results.Count ? 0 : 1);
}

app.Run();
