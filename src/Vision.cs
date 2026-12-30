using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;

// Single-threaded JS boundary. Computation works with typed records and the shared frame.
public static partial class Vision
{
    static readonly FrameBuffer Frame = new();

    [JSExport]
    public static string Plan(string optionsJson, int index, int attempt)
    {
        var settings = JsonSerializer.Deserialize(optionsJson, Json.Default.Settings)!;
        return JsonSerializer.Serialize(Planner.Create(settings, index, attempt), Json.Default.Shot);
    }

    [JSExport]
    public static string Allocate(int width, int height) =>
        JsonSerializer.Serialize(Frame.Resize(width, height), Json.Default.PlaneAddresses);

    [JSExport]
    public static void Expose(int seed, int index, int attempt, double noise) =>
        Sensor.Expose(Frame, seed, index, attempt, noise);

    [JSExport]
    public static string Annotate(int[] kinds) =>
        JsonSerializer.Serialize(Annotations.Measure(Frame, kinds), Json.Default.Truth);
}
