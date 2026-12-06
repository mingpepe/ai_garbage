using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace PicoWasmHost.Models;

public sealed class WorkflowDocument
{
    [JsonPropertyName("name")]
    public string Name { get; set; } = "Unnamed Workflow";

    [JsonPropertyName("steps")]
    public List<WorkflowStep> Steps { get; set; } = [];
}

public sealed class WorkflowStep
{
    [JsonPropertyName("op")]
    public string Op { get; set; } = string.Empty;

    [JsonPropertyName("addr")]
    public JsonElement? Addr { get; set; }

    [JsonPropertyName("reg")]
    public JsonElement? Reg { get; set; }

    [JsonPropertyName("value")]
    public JsonElement? Value { get; set; }

    [JsonPropertyName("from_var")]
    public string? FromVar { get; set; }

    [JsonPropertyName("save_as")]
    public string? SaveAs { get; set; }

    [JsonPropertyName("ms")]
    public int? Ms { get; set; }

    [JsonPropertyName("name")]
    public string? Name { get; set; }

    [JsonPropertyName("target")]
    public string? Target { get; set; }

    [JsonPropertyName("lhs")]
    public string? Lhs { get; set; }

    [JsonPropertyName("alu")]
    public string? Alu { get; set; }

    [JsonPropertyName("rhs")]
    public JsonElement? Rhs { get; set; }

    [JsonPropertyName("tag")]
    public int? Tag { get; set; }

    [JsonPropertyName("var")]
    public string? Var { get; set; }

    [JsonPropertyName("condition")]
    public WorkflowCondition? Condition { get; set; }

    [JsonPropertyName("then")]
    public List<WorkflowStep>? Then { get; set; }

    [JsonPropertyName("else")]
    public List<WorkflowStep>? Else { get; set; }
}

public sealed class WorkflowCondition
{
    [JsonPropertyName("lhs")]
    public string Lhs { get; set; } = string.Empty;

    [JsonPropertyName("cmp")]
    public string Cmp { get; set; } = "eq";

    [JsonPropertyName("rhs")]
    public JsonElement Rhs { get; set; }
}

public static class NumericParser
{
    public static int ParseInt(JsonElement? elem, string fieldName)
    {
        if (elem is null || elem.Value.ValueKind == JsonValueKind.Undefined || elem.Value.ValueKind == JsonValueKind.Null)
        {
            throw new FormatException($"Missing required numeric field '{fieldName}'.");
        }
        return ParseInt(elem.Value, fieldName);
    }

    public static int ParseInt(JsonElement elem, string fieldName)
    {
        if (elem.ValueKind == JsonValueKind.Number)
        {
            return elem.GetInt32();
        }
        if (elem.ValueKind == JsonValueKind.String)
        {
            string s = elem.GetString()!.Trim();
            if (s.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
            {
                return int.Parse(s.AsSpan(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            }
            return int.Parse(s, CultureInfo.InvariantCulture);
        }
        throw new FormatException($"Invalid numeric value for '{fieldName}': {elem}");
    }
}
