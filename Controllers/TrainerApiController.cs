using GymGuide.Data;
using GymGuide.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace GymGuide.Controllers;

[ApiController]
[Route("api/trainer")]
[Authorize(Roles = "Trainer,Admin")]
public class TrainerApiController : ControllerBase
{
    private readonly ApplicationDbContext _context;
    private readonly UserManager<IdentityUser> _userManager;
    private readonly ITrainerAssignmentService _trainerAssignmentService;

    public TrainerApiController(
        ApplicationDbContext context,
        UserManager<IdentityUser> userManager,
        ITrainerAssignmentService trainerAssignmentService)
    {
        _context = context;
        _userManager = userManager;
        _trainerAssignmentService = trainerAssignmentService;
    }

    public class AdjustCourseRequest
    {
        public int MemberId { get; set; }
        public int NewCourseId { get; set; }
    }

    private async Task<Models.Trainer?> GetCurrentTrainerAsync()
    {
        var identityUser = await _userManager.GetUserAsync(User);
        if (identityUser == null) return null;

        var userEntity = await _context.Users
            .Include(u => u.Trainer)
                .ThenInclude(t => t!.User)
            .FirstOrDefaultAsync(u => u.IdentityUserId == identityUser.Id || u.Email == identityUser.Email);

        return userEntity?.Trainer;
    }

    [HttpGet("dashboard")]
    public async Task<IActionResult> GetDashboard()
    {
        Models.Trainer? trainer = User.IsInRole("Trainer")
            ? await GetCurrentTrainerAsync()
            : await _context.Trainers.Include(t => t.User).FirstOrDefaultAsync();

        if (trainer == null)
            return Ok(new { trainer = (object?)null, assignedMembers = Array.Empty<object>() });

        var membersList = await _context.Members
            .AsNoTracking()
            .Include(m => m.User)
            .Include(m => m.WeightLogs)
            .Include(m => m.MemberCourses).ThenInclude(mc => mc.Course)
            .Include(m => m.MemberCourses).ThenInclude(mc => mc.SessionLogs)
            .Where(m => m.TrainerId == trainer.TrainerId)
            .ToListAsync();

        var assignedMembers = membersList.Select(m =>
        {
            var latestWeight = m.WeightLogs.OrderByDescending(w => w.LoggedAt).FirstOrDefault();
            var activeCourse = m.MemberCourses.FirstOrDefault(mc => mc.Status == "Active");
            return new
            {
                memberId = m.MemberId,
                fullName = m.User.FullName,
                email = m.User.Email,
                phoneNumber = m.User.PhoneNumber,
                goal = m.Goal,
                latestWeightKg = latestWeight?.WeightKg ?? 0,
                latestBmi = latestWeight?.Bmi ?? 0,
                latestBmiCategory = latestWeight?.Bmicategory ?? "N/A",
                activeCourseName = activeCourse?.Course?.Name ?? "None",
                completedSessionsCount = activeCourse?.SessionLogs.Count(sl => sl.Completed) ?? 0
            };
        });

        return Ok(new
        {
            trainer = new
            {
                trainer.TrainerId,
                fullName = trainer.User?.FullName ?? "Trainer",
                trainer.Specialization,
                trainer.MaxClients,
                trainer.IsAvailable
            },
            assignedMembers
        });
    }

    [HttpGet("members/{id:int}")]
    public async Task<IActionResult> GetMemberDetails(int id)
    {
        var member = await _context.Members
            .AsNoTracking()
            .Include(m => m.User)
            .Include(m => m.WeightLogs)
            .Include(m => m.MemberCourses).ThenInclude(mc => mc.Course)
            .Include(m => m.MemberCourses).ThenInclude(mc => mc.SessionLogs)
            .FirstOrDefaultAsync(m => m.MemberId == id);

        if (member == null) return NotFound(new { message = "Member not found." });

        if (User.IsInRole("Trainer") && !User.IsInRole("Admin"))
        {
            var currentTrainer = await GetCurrentTrainerAsync();
            if (currentTrainer == null || member.TrainerId != currentTrainer.TrainerId)
                return Forbid();
        }

        var activeCourse = member.MemberCourses.FirstOrDefault(mc => mc.Status == "Active");
        var availableCourses = await _context.TrainingCourses
            .AsNoTracking()
            .OrderBy(c => c.Name)
            .Select(c => new { c.CourseId, c.Name, c.Level, c.Goal, bmiCategory = c.Bmicategory })
            .ToListAsync();

        return Ok(new
        {
            member = new
            {
                member.MemberId,
                fullName = member.User.FullName,
                email = member.User.Email,
                phoneNumber = member.User.PhoneNumber,
                member.Gender,
                member.HeightCm,
                member.Goal
            },
            weightHistory = member.WeightLogs
                .OrderByDescending(w => w.LoggedAt)
                .Select(w => new { w.WeightKg, w.Bmi, bmiCategory = w.Bmicategory, w.LoggedAt }),
            activeCourse = activeCourse == null ? null : new
            {
                activeCourse.MemberCourseId,
                activeCourse.CourseId,
                courseName = activeCourse.Course?.Name ?? "",
                activeCourse.StartDate,
                activeCourse.Status
            },
            completedSessionsCount = activeCourse?.SessionLogs.Count(sl => sl.Completed) ?? 0,
            availableCourses
        });
    }

    [HttpPost("adjust-course")]
    public async Task<IActionResult> AdjustCourse([FromBody] AdjustCourseRequest request)
    {
        var trainer = await GetCurrentTrainerAsync();
        int trainerId = trainer?.TrainerId ?? 0;

        if (User.IsInRole("Admin") && trainerId == 0)
        {
            var member = await _context.Members.FindAsync(request.MemberId);
            trainerId = member?.TrainerId ?? 1;
        }

        bool adjusted = await _trainerAssignmentService.AdjustWorkoutPlanAsync(trainerId, request.MemberId, request.NewCourseId);
        if (!adjusted)
            return BadRequest(new { message = "Could not adjust workout plan. Please ensure member and course are valid." });

        return Ok(new { message = "Workout plan successfully adjusted!" });
    }
}
