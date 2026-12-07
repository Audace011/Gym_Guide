using System.Text.Json;
using GymGuide.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace GymGuide.Controllers;

[ApiController]
[Route("api/payments/momo")]
[AllowAnonymous]
public class MomoCallbackController : ControllerBase
{
    private readonly ApplicationDbContext _context;

    public MomoCallbackController(ApplicationDbContext context)
    {
        _context = context;
    }

    /// <summary>
    /// Optional MTN MoMo asynchronous callback webhook for production environments.
    /// </summary>
    [HttpPost("callback")]
    public async Task<IActionResult> Callback([FromBody] JsonElement payload)
    {
        string? refId = payload.TryGetProperty("referenceId", out var r) ? r.GetString()
            : Request.Headers["X-Reference-Id"].FirstOrDefault();
        string? status = payload.TryGetProperty("status", out var s) ? s.GetString() : null;

        if (!string.IsNullOrWhiteSpace(refId) && !string.IsNullOrWhiteSpace(status))
        {
            var payment = await _context.Payments.FirstOrDefaultAsync(p => p.TransactionRef == refId);
            if (payment != null)
            {
                if (string.Equals(status, "SUCCESSFUL", StringComparison.OrdinalIgnoreCase))
                    payment.Status = "Completed";
                else if (string.Equals(status, "FAILED", StringComparison.OrdinalIgnoreCase) ||
                         string.Equals(status, "REJECTED", StringComparison.OrdinalIgnoreCase))
                    payment.Status = "Failed";

                await _context.SaveChangesAsync();
            }
        }

        return Ok(new { received = true });
    }
}
