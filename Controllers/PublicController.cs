using GymGuide.Data;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace GymGuide.Controllers;

[ApiController]
[Route("api/[controller]")]
public class PublicController : ControllerBase
{
    private readonly ApplicationDbContext _context;

    public PublicController(ApplicationDbContext context)
    {
        _context = context;
    }

    /// <summary>
    /// Lightweight passive health check endpoint (safe when system is idle/waking up).
    /// </summary>
    [HttpGet("health")]
    public IActionResult Health()
    {
        return Ok(new
        {
            status = "Healthy",
            mode = "Passive",
            timestampUtc = DateTime.UtcNow
        });
    }

    /// <summary>
    /// Public overview of GymGuide features, plans, and sample courses before registration.
    /// Loaded once by the client to avoid unnecessary backend calls.
    /// </summary>
    [HttpGet("overview")]
    [ResponseCache(Duration = 60)]
    public async Task<IActionResult> GetOverview()
    {
        var plans = await _context.MembershipPlans
            .AsNoTracking()
            .OrderBy(p => p.Price)
            .Select(p => new
            {
                p.PlanId,
                p.Name,
                p.DurationMonths,
                p.Price,
                p.IncludesTrainer
            })
            .ToListAsync();

        var courses = await _context.TrainingCourses
            .AsNoTracking()
            .Include(c => c.CourseExercises)
                .ThenInclude(ce => ce.Exercise)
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
                exercises = c.CourseExercises
                    .OrderBy(ce => ce.CourseExerciseId)
                    .Select(ce => new
                    {
                        day = ce.DayOfWeek,
                        name = ce.Exercise != null ? ce.Exercise.Name : "Exercise",
                        muscleGroup = ce.Exercise != null ? ce.Exercise.MuscleGroup : "",
                        ce.Sets,
                        ce.Reps,
                        ce.DurationMinutes
                    })
                    .ToList()
            })
            .ToListAsync();

        var memberCount = await _context.Members.AsNoTracking().CountAsync();
        var trainerCount = await _context.Trainers.AsNoTracking().CountAsync(t => t.IsAvailable);
        var courseCount = courses.Count;

        return Ok(new
        {
            stats = new
            {
                activeMembers = memberCount,
                availableTrainers = trainerCount,
                trainingPrograms = courseCount
            },
            plans,
            courses
        });
    }
}
