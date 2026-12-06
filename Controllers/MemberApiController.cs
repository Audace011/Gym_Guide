using GymGuide.Data;
using GymGuide.Models;
using GymGuide.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace GymGuide.Controllers;

[ApiController]
[Route("api/member")]
[Authorize(Roles = "Member")]
public class MemberApiController : ControllerBase
{
    private static readonly string[] DayOrder =
    {
        "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"
    };

    private readonly ApplicationDbContext _context;
    private readonly UserManager<IdentityUser> _userManager;
    private readonly IBmiService _bmiService;
    private readonly IRecommendationService _recommendationService;
    private readonly WorkoutService _workouts;
    private readonly ITrainerAssignmentService _trainerAssignmentService;

    public MemberApiController(
        ApplicationDbContext context,
        UserManager<IdentityUser> userManager,
        IBmiService bmiService,
        IRecommendationService recommendationService,
        WorkoutService workouts,
        ITrainerAssignmentService trainerAssignmentService)
    {
        _context = context;
        _userManager = userManager;
        _bmiService = bmiService;
        _recommendationService = recommendationService;
        _workouts = workouts;
        _trainerAssignmentService = trainerAssignmentService;
    }

    public class UpdateProfileRequest
    {
        [GymGuide.Validation.ValidDateOfBirth]
        public DateOnly? DateOfBirth { get; set; }
        public string? Gender { get; set; }
        public decimal? HeightCm { get; set; }
        public string Goal { get; set; } = "Stay fit";
    }

    public class LogWeightRequest
    {
        public decimal WeightKg { get; set; }
    }

    public class CompleteSessionRequest
    {
        public int MemberCourseId { get; set; }
    }

    private async Task<Member?> GetCurrentMemberAsync(bool includeDetails = false)
    {
        var identityUser = await _userManager.GetUserAsync(User);
        if (identityUser == null) return null;

        IQueryable<User> query = _context.Users;
        if (includeDetails)
        {
            query = query
                .Include(u => u.Member)!.ThenInclude(m => m!.Trainer)!.ThenInclude(t => t!.User)
                .Include(u => u.Member)!.ThenInclude(m => m!.WeightLogs)
                .Include(u => u.Member)!.ThenInclude(m => m!.TrainerRequests);
        }
        else
        {
            query = query.Include(u => u.Member);
        }

        var userEntity = await query.FirstOrDefaultAsync(
            u => u.IdentityUserId == identityUser.Id || u.Email == identityUser.Email);

        return userEntity?.Member;
    }

    [HttpGet("profile")]
    public async Task<IActionResult> GetProfile()
    {
        var member = await GetCurrentMemberAsync(includeDetails: true);
        if (member == null) return NotFound(new { message = "Member profile not found." });

        var latestLog = member.WeightLogs.OrderByDescending(w => w.LoggedAt).FirstOrDefault();
        var latestRequest = member.TrainerRequests.OrderByDescending(r => r.RequestedAt).FirstOrDefault();

        return Ok(new
        {
            memberId = member.MemberId,
            fullName = member.User?.FullName ?? "",
            email = member.User?.Email ?? "",
            phoneNumber = member.User?.PhoneNumber,
            dateOfBirth = member.DateOfBirth,
            gender = member.Gender,
            heightCm = member.HeightCm,
            goal = member.Goal,
            latestWeightKg = latestLog?.WeightKg ?? 0,
            latestBmi = latestLog?.Bmi ?? 0,
            latestBmiCategory = latestLog?.Bmicategory ?? "N/A",
            assignedTrainerName = member.Trainer?.User?.FullName,
            assignedTrainerSpecialization = member.Trainer?.Specialization,
            latestTrainerRequestStatus = latestRequest?.Status
        });
    }

    [HttpPut("profile")]
    public async Task<IActionResult> UpdateProfile([FromBody] UpdateProfileRequest input)
    {
        if (!ModelState.IsValid)
        {
            var errors = ModelState.Values.SelectMany(v => v.Errors).Select(e => e.ErrorMessage).ToList();
            return BadRequest(new { message = errors.FirstOrDefault() ?? "Invalid profile details.", errors });
        }

        var member = await GetCurrentMemberAsync(includeDetails: true);
        if (member == null) return NotFound(new { message = "Member profile not found." });

        if (input.HeightCm.HasValue && (input.HeightCm.Value < 50 || input.HeightCm.Value > 260))
            return BadRequest(new { message = "Height must be between 50 and 260 cm." });

        member.DateOfBirth = input.DateOfBirth;
        member.Gender = input.Gender;
        member.HeightCm = input.HeightCm;
        member.Goal = string.IsNullOrWhiteSpace(input.Goal) ? "Stay fit" : input.Goal;

        var latestLog = member.WeightLogs.OrderByDescending(w => w.LoggedAt).FirstOrDefault();
        if (latestLog != null && input.HeightCm.HasValue)
        {
            latestLog.Bmi = _bmiService.CalculateBmi(latestLog.WeightKg, input.HeightCm.Value);
            latestLog.Bmicategory = _bmiService.GetBmiCategory(latestLog.Bmi);
        }

        await _context.SaveChangesAsync();

        return Ok(new
        {
            message = "Profile details updated successfully!",
            latestBmi = latestLog?.Bmi ?? 0,
            latestBmiCategory = latestLog?.Bmicategory ?? "N/A"
        });
    }

    [HttpPost("request-trainer")]
    public async Task<IActionResult> RequestTrainer()
    {
        var member = await GetCurrentMemberAsync();
        if (member == null) return NotFound(new { message = "Member profile not found." });

        var result = await _trainerAssignmentService.RequestTrainerAsync(member.MemberId);
        return Ok(new
        {
            success = result.Success,
            message = result.Message,
            assignedTrainerName = result.AssignedTrainer?.User?.FullName,
            status = result.Request?.Status ?? (result.AssignedTrainer != null ? "Assigned" : "Pending")
        });
    }

    [HttpGet("weight-tracker")]
    public async Task<IActionResult> GetWeightTracker()
    {
        var member = await GetCurrentMemberAsync(includeDetails: true);
        if (member == null) return NotFound(new { message = "Member profile not found." });

        var logs = member.WeightLogs
            .OrderByDescending(w => w.LoggedAt)
            .Select(w => new
            {
                w.WeightLogId,
                w.WeightKg,
                w.Bmi,
                bmiCategory = w.Bmicategory,
                w.LoggedAt
            })
            .ToList();

        var latest = logs.FirstOrDefault();

        return Ok(new
        {
            heightCm = member.HeightCm ?? 170,
            currentBmi = latest?.Bmi ?? 0,
            currentBmiCategory = latest?.bmiCategory ?? "N/A",
            currentWeightKg = latest?.WeightKg ?? 70,
            logs
        });
    }

    [HttpPost("weight-tracker")]
    public async Task<IActionResult> LogWeight([FromBody] LogWeightRequest input)
    {
        if (input.WeightKg <= 0 || input.WeightKg > 350)
            return BadRequest(new { message = "Please enter a valid weight between 1 and 350 kg." });

        var member = await GetCurrentMemberAsync();
        if (member == null) return NotFound(new { message = "Member profile not found." });

        decimal height = member.HeightCm ?? 170;
        decimal bmi = _bmiService.CalculateBmi(input.WeightKg, height);
        string category = _bmiService.GetBmiCategory(bmi);

        var log = new WeightLog
        {
            MemberId = member.MemberId,
            WeightKg = input.WeightKg,
            Bmi = bmi,
            Bmicategory = category,
            LoggedAt = DateTime.UtcNow
        };

        _context.WeightLogs.Add(log);
        await _context.SaveChangesAsync();

        return Ok(new
        {
            message = $"Weight logged successfully! New BMI: {bmi} ({category})",
            bmi,
            bmiCategory = category,
            weightKg = input.WeightKg
        });
    }

    [HttpGet("my-course")]
    public async Task<IActionResult> GetMyCourse()
    {
        var member = await GetCurrentMemberAsync();
        if (member == null)
            return Ok(new { hasCourse = false, message = "No member profile was found for your account." });

        var active = await _recommendationService.GetActiveCourseAsync(member.MemberId)
                     ?? await _recommendationService.RecommendCourseAsync(member.MemberId);

        if (active == null)
        {
            return Ok(new
            {
                hasCourse = false,
                message = "No course recommendation yet. Save your body details and weight first."
            });
        }

        int completedSessions = await _workouts.GetCompletedSessionCountAsync(active.MemberCourseId);
        bool loggedToday = await _workouts.HasLoggedTodayAsync(active.MemberCourseId);
        var exercises = await _workouts.GetExercisesAsync(active.CourseId);

        var exercisesByDay = exercises
            .GroupBy(e => e.DayOfWeek)
            .OrderBy(g => DayOrder.Contains(g.Key) ? Array.IndexOf(DayOrder, g.Key) : DayOrder.Length)
            .Select(g => new
            {
                day = g.Key,
                exercises = g.Select(e => new
                {
                    e.CourseExerciseId,
                    e.ExerciseId,
                    name = e.Exercise?.Name ?? "Exercise",
                    muscleGroup = e.Exercise?.MuscleGroup ?? "",
                    description = e.Exercise?.Description ?? "",
                    e.Sets,
                    e.Reps,
                    e.DurationMinutes
                })
            });

        return Ok(new
        {
            hasCourse = true,
            memberCourseId = active.MemberCourseId,
            courseId = active.CourseId,
            courseName = active.Course.Name,
            description = active.Course.Description,
            durationWeeks = active.Course.DurationWeeks,
            level = active.Course.Level,
            goal = active.Course.Goal,
            bmiCategory = active.Course.Bmicategory,
            startDate = active.StartDate,
            status = active.Status,
            completedSessionsCount = completedSessions,
            completedToday = loggedToday,
            schedule = exercisesByDay
        });
    }

    [HttpPost("complete-session")]
    public async Task<IActionResult> CompleteSession([FromBody] CompleteSessionRequest request)
    {
        var member = await GetCurrentMemberAsync();
        if (member == null) return Forbid();

        bool logged = await _workouts.LogTodayAsync(member.MemberId, request.MemberCourseId);
        return Ok(new
        {
            logged,
            message = logged
                ? "Great job! Today's workout session has been marked as completed."
                : "Session completion already recorded for today."
        });
    }
}
