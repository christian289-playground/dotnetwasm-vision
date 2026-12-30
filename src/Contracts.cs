using System.Text.Json.Serialization;

/// <summary>User ranges. Lengths are millimetres here and metres in the plan.</summary>
public sealed record Settings(
    uint Seed, int[] Families, int[] Parts, double DefectRate, double[] SizeError, double[] ChipSize, double Occlusion,
    double[] Distance, double[] Tilt, double[] Light, double[] Kelvin, double[] Noise, CameraPose? FixedCamera = null);

/// <summary>Amount is percent for a size error and millimetres for a broken edge.</summary>
public sealed record PartPose(int Family, int Kind, int Variant, int Amount, int Finish, double X, double Z, double Yaw);
public sealed record PropPose(string Model, double X, double Z, double Yaw, double Pitch);
public sealed record CameraPose(double[] Position, double[] Right, double[] Up, double[] Back, double FovY, double Distance, double Tilt);
public sealed record Lighting(double[] Position, double[] Color, double Intensity, double Ambient, double Kelvin);
public sealed record Shot(int Index, int Attempt, string Split, PartPose[] Parts, PropPose[] Props, CameraPose Camera, Lighting Light, double Noise);

/// <summary>Box is x, y, width, height in pixels from the top left. Counts is the COCO column-major run length.</summary>
public sealed record Label(
    int Id, int Kind, int[] Box, int Area, double Visible, bool Truncated, int DefectPixels, int[]? DefectBox, int[] Counts);
public sealed record Truth(string? Rejected, Label[] Labels, double Near, double Far);

// Native plane addresses are serialized only on resize, never into a dataset.
internal sealed record PlaneAddresses(uint Surface, uint Light, uint Defect, uint OutlineA, uint OutlineB, uint Depth, uint Rgb, uint Mask);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(Settings))]
[JsonSerializable(typeof(Shot))]
[JsonSerializable(typeof(Truth))]
[JsonSerializable(typeof(PlaneAddresses))]
internal sealed partial class Json : JsonSerializerContext;
