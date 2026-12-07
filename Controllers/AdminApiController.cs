using GymGuide.Data;
using GymGuide.Models;
using GymGuide.Services;
using GymGuide.ViewModels;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace GymGuide.Controllers;

[ApiController]
[Route("api/admin")]
[Authorize(Roles = "Admin")]
public class AdminApiController : ControllerBase
{
    private readonly ApplicationDbContext _context;
    private readonly UserManager<IdentityUser> _userManager;
    private readonly ITrainerAssignmentService _trainerAssignmentService;

    public AdminApiController(
        ApplicationDbContext context,
        UserManager<IdentityUser> userManager,
        ITrainerAssignmentService trainerAssignmentService)
    {
        _context = context;
        _userManager = userManager;
        _trainerAssignmentService = trainerAssignmentService;
    }

    [HttpGet("dashboard")]
    public async Task<IActionResult> GetDashboard()
    {
        var totalMembers = await _context.Members.AsNoTracking().CountAsync();
        var totalTrainers = await _context.Trainers.AsNoTracking().CountAsync();
        var totalCourses = await _context.TrainingCourses.AsNoTracking().CountAsync();
        var totalRevenue = (await _context.Payments
            .AsNoTracking()
            .Where(p => p.Status == "Completed")
            .Select(p => p.Amount)
            .ToListAsync()).Sum();

        var trainers = await _context.Trainers
            .AsNoTracking()
            .Include(t => t.User)
            .Include(t => t.Members)
            .ToListAsync();

        var trainerWorkloads = trainers.Select(t => new
        {
            t.TrainerId,
            trainerName = t.User?.FullName ?? "Unknown",
            t.Specialization,
            currentClients = t.Members.Count,
            t.MaxClients,
            t.IsAvailable,
            workloadPercentage = t.MaxClients > 0 ? Math.Round((double)t.Members.Count / t.MaxClients * 100, 1) : 0
        });

        var recentPayments = await _context.Payments
            .AsNoTracking()
            .Include(p => p.Member).ThenInclude(m => m.User)
            .Include(p => p.Plan)
            .Where(p => p.Status == "Completed")
            .OrderByDescending(p => p.PaidAt)
            .Take(5)
            .Select(p => new
            {
                p.PaymentId,
                memberName = p.Member.User.FullName,
                planName = p.Plan.Name,
                p.Amount,
                p.Method,
                p.Status,
                p.PaidAt
            })
            .ToListAsync();

        var pendingRequests = await _context.TrainerRequests
            .AsNoTracking()
            .Include(r => r.Member).ThenInclude(m => m.User)
            .Where(r => r.Status == "Pending")
            .OrderBy(r => r.RequestedAt)
            .Select(r => new
            {
                r.RequestId,
                r.MemberId,
                memberName = r.Member.User.FullName,
                r.RequestedAt,
                r.Status
            })
            .ToListAsync();

        return Ok(new
        {
            totalMembers,
            totalTrainers,
            totalCourses,
            totalRevenue,
            trainerWorkloads,
            recentPayments,
            pendingRequests
        });
    }

    [HttpPost("requests/{requestId:int}/resolve")]
    public async Task<IActionResult> ResolvePendingRequest(int requestId)
    {
        var req = await _context.TrainerRequests.FindAsync(requestId);
        if (req == null) return NotFound(new { message = "Request not found." });

        var result = await _trainerAssignmentService.AssignTrainerAsync(req.MemberId, requestId);
        return Ok(new { success = result.Success, message = result.Message });
    }

    // ── Trainers ──────────────────────────────────────────────────────────────
    [HttpGet("trainers")]
    public async Task<IActionResult> GetTrainers()
    {
        var trainers = await _context.Trainers
            .AsNoTracking()
            .Include(t => t.User)
            .Include(t => t.Members)
            .Select(t => new
            {
                t.TrainerId,
                fullName = t.User.FullName,
                email = t.User.Email,
                phoneNumber = t.User.PhoneNumber,
                t.Specialization,
                t.MaxClients,
                currentClients = t.Members.Count,
                t.IsAvailable
            })
            .ToListAsync();

        return Ok(trainers);
    }

    [HttpPost("trainers")]
    public async Task<IActionResult> CreateTrainer([FromBody] TrainerCreateViewModel input)
    {
        if (!ModelState.IsValid)
            return BadRequest(new { message = "Invalid trainer data." });

        var existing = await _userManager.FindByEmailAsync(input.Email);
        if (existing != null)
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
            return BadRequest(new { message = result.Errors.FirstOrDefault()?.Description ?? "Failed to create trainer." });

        await _userManager.AddToRoleAsync(identityUser, "Trainer");

        var userEntity = new User
        {
            IdentityUserId = identityUser.Id,
            FullName = input.FullName,
            Email = input.Email,
            PhoneNumber = input.PhoneNumber
        };
        _context.Users.Add(userEntity);
        await _context.SaveChangesAsync();

        var trainer = new Models.Trainer
        {
            UserId = userEntity.UserId,
            Specialization = input.Specialization,
            MaxClients = input.MaxClients,
            IsAvailable = input.IsAvailable
        };
        _context.Trainers.Add(trainer);
        await _context.SaveChangesAsync();

        return Ok(new { message = $"Trainer {input.FullName} added successfully!", trainerId = trainer.TrainerId });
    }

    [HttpPut("trainers/{id:int}")]
    public async Task<IActionResult> UpdateTrainer(int id, [FromBody] TrainerEditViewModel input)
    {
        var trainer = await _context.Trainers.Include(t => t.User).FirstOrDefaultAsync(t => t.TrainerId == id);
        if (trainer == null) return NotFound(new { message = "Trainer not found." });

        trainer.User.FullName = input.FullName;
        trainer.User.PhoneNumber = input.PhoneNumber;
        trainer.Specialization = input.Specialization;
        trainer.MaxClients = input.MaxClients;
        trainer.IsAvailable = input.IsAvailable;

        await _context.SaveChangesAsync();
        return Ok(new { message = "Trainer updated successfully!" });
    }

    [HttpPost("trainers/{id:int}/toggle-availability")]
    public async Task<IActionResult> ToggleTrainerAvailability(int id)
    {
        var trainer = await _context.Trainers.FindAsync(id);
        if (trainer == null) return NotFound(new { message = "Trainer not found." });

        trainer.IsAvailable = !trainer.IsAvailable;
        await _context.SaveChangesAsync();
        return Ok(new
        {
            isAvailable = trainer.IsAvailable,
            message = $"Trainer availability updated to {(trainer.IsAvailable ? "Available" : "Unavailable")}."
        });
    }

    [HttpDelete("trainers/{id:int}")]
    public async Task<IActionResult> DeleteTrainer(int id)
    {
        var trainer = await _context.Trainers
            .Include(t => t.Members)
            .Include(t => t.TrainerRequests)
            .FirstOrDefaultAsync(t => t.TrainerId == id);

        if (trainer == null) return NotFound(new { message = "Trainer not found." });

        foreach (var m in trainer.Members)
            m.TrainerId = null;

        _context.TrainerRequests.RemoveRange(trainer.TrainerRequests);
        _context.Trainers.Remove(trainer);
        await _context.SaveChangesAsync();

        return Ok(new { message = "Trainer removed successfully!" });
    }

    // ── Courses ───────────────────────────────────────────────────────────────
    [HttpGet("courses")]
    public async Task<IActionResult> GetCourses()
    {
        var courses = await _context.TrainingCourses
            .AsNoTracking()
            .Include(c => c.CourseExercises)
            .OrderBy(c => c.Name)
            .Select(c => new
            {
                c.CourseId,
                c.Name,
                c.Description,
                c.DurationWeeks,
                c.Level,
                c.Goal,
                bmiCategory = c.Bmicategory,
                exerciseCount = c.CourseExercises.Count
            })
            .ToListAsync();

        return Ok(courses);
    }

    [HttpPost("courses")]
    public async Task<IActionResult> CreateCourse([FromBody] TrainingCourse input)
    {
        if (string.IsNullOrWhiteSpace(input.Name))
            return BadRequest(new { message = "Course name is required." });

        var course = new TrainingCourse
        {
            Name = input.Name,
            Description = input.Description,
            DurationWeeks = input.DurationWeeks,
            Level = input.Level,
            Goal = input.Goal,
            Bmicategory = input.Bmicategory
        };

        _context.TrainingCourses.Add(course);
        await _context.SaveChangesAsync();
        return Ok(new { message = "Course created successfully!", courseId = course.CourseId });
    }

    [HttpPut("courses/{id:int}")]
    public async Task<IActionResult> UpdateCourse(int id, [FromBody] TrainingCourse input)
    {
        var course = await _context.TrainingCourses.FindAsync(id);
        if (course == null) return NotFound(new { message = "Course not found." });

        course.Name = input.Name;
        course.Description = input.Description;
        course.DurationWeeks = input.DurationWeeks;
        course.Level = input.Level;
        course.Goal = input.Goal;
        course.Bmicategory = input.Bmicategory;

        await _context.SaveChangesAsync();
        return Ok(new { message = "Course updated successfully!" });
    }

    [HttpDelete("courses/{id:int}")]
    public async Task<IActionResult> DeleteCourse(int id)
    {
        var course = await _context.TrainingCourses
            .Include(c => c.CourseExercises)
            .Include(c => c.MemberCourses)
            .FirstOrDefaultAsync(c => c.CourseId == id);

        if (course == null) return NotFound(new { message = "Course not found." });

        _context.CourseExercises.RemoveRange(course.CourseExercises);
        _context.MemberCourses.RemoveRange(course.MemberCourses);
        _context.TrainingCourses.Remove(course);
        await _context.SaveChangesAsync();

        return Ok(new { message = "Course deleted successfully!" });
    }

    // ── Exercises ─────────────────────────────────────────────────────────────
    [HttpGet("exercises")]
    public async Task<IActionResult> GetExercises()
    {
        var exercises = await _context.Exercises
            .AsNoTracking()
            .OrderBy(e => e.Name)
            .Select(e => new { e.ExerciseId, e.Name, e.MuscleGroup, e.Description })
            .ToListAsync();
        return Ok(exercises);
    }

    [HttpPost("exercises")]
    public async Task<IActionResult> CreateExercise([FromBody] Exercise input)
    {
        if (string.IsNullOrWhiteSpace(input.Name))
            return BadRequest(new { message = "Exercise name is required." });

        var ex = new Exercise
        {
            Name = input.Name,
            MuscleGroup = input.MuscleGroup,
            Description = input.Description
        };
        _context.Exercises.Add(ex);
        await _context.SaveChangesAsync();
        return Ok(new { message = "Exercise created successfully!", exerciseId = ex.ExerciseId });
    }

    [HttpPut("exercises/{id:int}")]
    public async Task<IActionResult> UpdateExercise(int id, [FromBody] Exercise input)
    {
        var ex = await _context.Exercises.FindAsync(id);
        if (ex == null) return NotFound(new { message = "Exercise not found." });

        ex.Name = input.Name;
        ex.MuscleGroup = input.MuscleGroup;
        ex.Description = input.Description;
        await _context.SaveChangesAsync();
        return Ok(new { message = "Exercise updated successfully!" });
    }

    [HttpDelete("exercises/{id:int}")]
    public async Task<IActionResult> DeleteExercise(int id)
    {
        var ex = await _context.Exercises.Include(e => e.CourseExercises).FirstOrDefaultAsync(e => e.ExerciseId == id);
        if (ex == null) return NotFound(new { message = "Exercise not found." });

        _context.CourseExercises.RemoveRange(ex.CourseExercises);
        _context.Exercises.Remove(ex);
        await _context.SaveChangesAsync();
        return Ok(new { message = "Exercise deleted successfully!" });
    }

    // ── Plans & Payments ──────────────────────────────────────────────────────
    [HttpGet("plans")]
    public async Task<IActionResult> GetPlans()
    {
        var plans = await _context.MembershipPlans
            .AsNoTracking()
            .OrderBy(p => p.Price)
            .Select(p => new { p.PlanId, p.Name, p.DurationMonths, p.Price, p.IncludesTrainer })
            .ToListAsync();
        return Ok(plans);
    }

    [HttpPost("plans")]
    public async Task<IActionResult> CreatePlan([FromBody] MembershipPlan input)
    {
        if (string.IsNullOrWhiteSpace(input.Name))
            return BadRequest(new { message = "Plan name is required." });

        var plan = new MembershipPlan
        {
            Name = input.Name,
            DurationMonths = input.DurationMonths,
            Price = input.Price,
            IncludesTrainer = input.IncludesTrainer
        };
        _context.MembershipPlans.Add(plan);
        await _context.SaveChangesAsync();
        return Ok(new { message = "Membership plan created successfully!", planId = plan.PlanId });
    }

    [HttpGet("payments")]
    public async Task<IActionResult> GetPayments()
    {
        var payments = await _context.Payments
            .AsNoTracking()
            .Include(p => p.Member).ThenInclude(m => m.User)
            .Include(p => p.Plan)
            .OrderByDescending(p => p.PaidAt)
            .Select(p => new
            {
                p.PaymentId,
                p.MemberId,
                memberName = p.Member.User.FullName,
                memberEmail = p.Member.User.Email,
                p.PlanId,
                planName = p.Plan.Name,
                p.Amount,
                p.Method,
                p.Status,
                p.TransactionRef,
                p.PaidAt
            })
            .ToListAsync();

        var members = await _context.Members
            .AsNoTracking()
            .Include(m => m.User)
            .Select(m => new { m.MemberId, display = $"{m.User.FullName} ({m.User.Email})" })
            .ToListAsync();

        var plans = await _context.MembershipPlans
            .AsNoTracking()
            .Select(p => new { p.PlanId, p.Name, p.Price })
            .ToListAsync();

        return Ok(new { payments, members, plans });
    }

    [HttpPost("payments")]
    public async Task<IActionResult> CreatePayment([FromBody] PaymentCreateViewModel input)
    {
        if (!ModelState.IsValid)
            return BadRequest(new { message = "Invalid payment details." });

        var payment = new Payment
        {
            MemberId = input.MemberId,
            PlanId = input.PlanId,
            Amount = input.Amount,
            Method = input.Method,
            Status = "Completed",
            PaidAt = DateTime.UtcNow
        };
        _context.Payments.Add(payment);
        await _context.SaveChangesAsync();

        return Ok(new { message = "Payment recorded successfully!", paymentId = payment.PaymentId });
    }

    // ── Reports ───────────────────────────────────────────────────────────────
    [HttpGet("reports")]
    public async Task<IActionResult> GetReports()
    {
        var activeMembers = await _context.Members
            .AsNoTracking()
            .Include(m => m.User)
            .Include(m => m.MemberCourses).ThenInclude(mc => mc.Course)
            .Include(m => m.Payments).ThenInclude(p => p.Plan)
            .Where(m => m.MemberCourses.Any(mc => mc.Status == "Active") || m.Payments.Any())
            .Select(m => new
            {
                m.MemberId,
                fullName = m.User.FullName,
                email = m.User.Email,
                m.Goal,
                activeCourse = m.MemberCourses.Where(mc => mc.Status == "Active").Select(mc => mc.Course.Name).FirstOrDefault() ?? "None",
                totalPaid = m.Payments.Where(p => p.Status == "Completed").Sum(p => p.Amount)
            })
            .ToListAsync();

        var trainers = await _context.Trainers
            .AsNoTracking()
            .Include(t => t.User)
            .Include(t => t.Members)
            .ToListAsync();

        var trainerWorkloads = trainers.Select(t => new
        {
            t.TrainerId,
            trainerName = t.User?.FullName ?? "Unknown",
            t.Specialization,
            currentClients = t.Members.Count,
            t.MaxClients,
            t.IsAvailable,
            workloadPercentage = t.MaxClients > 0 ? Math.Round((double)t.Members.Count / t.MaxClients * 100, 1) : 0
        });

        var plans = await _context.MembershipPlans.AsNoTracking().Include(p => p.Payments).ToListAsync();
        var revenuesByPlan = plans.Select(plan => new
        {
            planName = plan.Name,
            totalPaymentsCount = plan.Payments.Count(p => p.Status == "Completed"),
            totalAmount = plan.Payments.Where(p => p.Status == "Completed").Sum(p => p.Amount)
        }).ToList();

        return Ok(new
        {
            totalRevenue = revenuesByPlan.Sum(p => p.totalAmount),
            revenuesByPlan,
            trainerWorkloads,
            activeMembers
        });
    }
}
