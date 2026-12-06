using System.ComponentModel.DataAnnotations;

namespace GymGuide.Validation;

/// <summary>
/// Validates Date of Birth values: must be a genuine past date (minimum age 13)
/// and not unreasonably far in the past (before 1900-01-01).
/// </summary>
[AttributeUsage(AttributeTargets.Property | AttributeTargets.Field, AllowMultiple = false)]
public sealed class ValidDateOfBirthAttribute : ValidationAttribute
{
    public int MinimumAgeYears { get; set; } = 13;
    public int EarliestYear { get; set; } = 1900;

    protected override ValidationResult? IsValid(object? value, ValidationContext validationContext)
    {
        if (value is null)
            return ValidationResult.Success;

        DateOnly dob;
        if (value is DateOnly d)
            dob = d;
        else if (value is DateTime dt)
            dob = DateOnly.FromDateTime(dt);
        else
            return new ValidationResult("Invalid date of birth format.");

        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var minAllowed = new DateOnly(EarliestYear, 1, 1);
        var maxAllowed = today.AddYears(-MinimumAgeYears);

        if (dob > today)
            return new ValidationResult("Date of birth cannot be in the future.");

        if (dob > maxAllowed)
            return new ValidationResult($"Member must be at least {MinimumAgeYears} years old.");

        if (dob < minAllowed)
            return new ValidationResult($"Date of birth cannot be earlier than {EarliestYear}-01-01.");

        return ValidationResult.Success;
    }
}

/// <summary>
/// Validates operational dates (such as course start or scheduled dates) so they
/// cannot be unreasonably far in the past or far in the future.
/// </summary>
[AttributeUsage(AttributeTargets.Property | AttributeTargets.Field, AllowMultiple = false)]
public sealed class ValidOperationalDateAttribute : ValidationAttribute
{
    public int MaxPastYears { get; set; } = 5;
    public int MaxFutureYears { get; set; } = 2;

    protected override ValidationResult? IsValid(object? value, ValidationContext validationContext)
    {
        if (value is null)
            return ValidationResult.Success;

        DateOnly date;
        if (value is DateOnly d)
            date = d;
        else if (value is DateTime dt)
            date = DateOnly.FromDateTime(dt);
        else
            return new ValidationResult("Invalid date format.");

        var today = DateOnly.FromDateTime(DateTime.UtcNow);
        var minDate = today.AddYears(-MaxPastYears);
        var maxDate = today.AddYears(MaxFutureYears);

        if (date < minDate)
            return new ValidationResult($"Date cannot be more than {MaxPastYears} years in the past.");

        if (date > maxDate)
            return new ValidationResult($"Date cannot be more than {MaxFutureYears} years in the future.");

        return ValidationResult.Success;
    }
}
