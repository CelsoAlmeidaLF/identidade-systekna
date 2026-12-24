using System.Text.Json;

namespace Stk.Guardian.Domain;

/// <summary>Hostile-input JSON reader: duplicate or unknown properties and wrong types are rejected.</summary>
public static class StrictJson
{
    private static readonly JsonDocumentOptions Options = new() { AllowDuplicateProperties = false, MaxDepth = 8 };

    public static bool TryParse(ReadOnlyMemory<byte> utf8, out JsonElement root)
    {
        root = default;
        try
        {
            using var document = JsonDocument.Parse(utf8, Options);
            root = document.RootElement.Clone();
            return root.ValueKind == JsonValueKind.Object;
        }
        catch (JsonException) { return false; }
    }

    public static bool HasOnly(JsonElement element, params ReadOnlySpan<string> names)
    {
        if (element.ValueKind != JsonValueKind.Object) return false;
        foreach (var property in element.EnumerateObject())
            if (!names.Contains(property.Name)) return false;
        return true;
    }

    /// <summary>False when the property is missing (and required) or is not a string.</summary>
    public static bool TryString(JsonElement element, string name, out string? value, bool optional = false)
    {
        value = null;
        if (element.ValueKind != JsonValueKind.Object) return false;
        if (!element.TryGetProperty(name, out var property)) return optional;
        if (property.ValueKind == JsonValueKind.Null) return optional;
        if (property.ValueKind != JsonValueKind.String) return false;
        try { value = property.GetString(); }
        catch (InvalidOperationException) { return false; }
        return value is not null;
    }
}
