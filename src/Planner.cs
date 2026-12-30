using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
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

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(Settings))]
[JsonSerializable(typeof(Shot))]
[JsonSerializable(typeof(Truth))]
internal sealed partial class Json : JsonSerializerContext;

/// <summary>SplitMix64: a fixed sequence on every runtime, unlike the unspecified System.Random.</summary>
public struct Rng(ulong state)
{
    ulong state = state;

    public static Rng For(uint seed, int index, int attempt, uint stream)
    {
        var mixer = new Rng(((ulong)seed << 32) | (uint)index);
        return new Rng(mixer.Next() ^ (((ulong)stream << 32) | (uint)attempt) * 0xD6E8FEB86659FD93UL);
    }

    public ulong Next()
    {
        var z = state += 0x9E3779B97F4A7C15UL;
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9UL;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBUL;
        return z ^ (z >> 31);
    }

    public double Unit() => (Next() >> 11) * (1.0 / (1UL << 53));
    public double Range(double min, double max) => min + (max - min) * Unit();
    public double Range(double[] range) => Range(range[0], range[1]);
    public int Int(int count) => (int)(Unit() * count);
    public int Whole(double[] range) => (int)range[0] + Int((int)range[1] - (int)range[0] + 1);
}

public static partial class Vision
{
    // Bounding radius and top height of each family, and the highest point near its centre (metres).
    static readonly double[] Radius = [.062, .043, .047];
    static readonly double[] Rim = [.009, .008, .042];
    static readonly double[] BossRadius = [0, .021, 0];
    static readonly double[] BossTop = [0, .021, 0];
    const double ToolLength = .15, FovY = 35;

    [JSExport]
    public static string Plan(string optionsJson, int index, int attempt)
    {
        var o = JsonSerializer.Deserialize(optionsJson, Json.Default.Settings)!;
        Check(o);
        var rng = Rng.For(o.Seed, index, attempt, 1);
        var parts = PlaceParts(o, ref rng);
        var props = PlaceProps(o, parts, ref rng);
        var camera = Aim(o, parts, ref rng);
        var kelvin = rng.Range(o.Kelvin);
        var azimuth = rng.Range(-Math.PI, 0);
        var elevation = rng.Range(.75, 1.2);
        const double reach = 1.15;
        var light = new Lighting(
            [reach * Math.Cos(elevation) * Math.Cos(azimuth), reach * Math.Sin(elevation), reach * Math.Cos(elevation) * Math.Sin(azimuth)],
            Blackbody(kelvin), rng.Range(o.Light), rng.Range(.75, 1.15), kelvin);
        // The split depends on the frame alone, so more frames never move an existing one.
        var split = Rng.For(o.Seed, index, 0, 7).Unit() < .2 ? "val" : "train";
        return JsonSerializer.Serialize(new Shot(index, attempt, split, parts, props, camera, light, rng.Range(o.Noise)), Json.Default.Shot);
    }

    static void Check(Settings o)
    {
        static void Span(double[] range, double low, double high, string name)
        {
            if (range is not [var a, var b] || !(a >= low && b <= high && a <= b)) throw new ArgumentException($"{name} 범위가 올바르지 않습니다.");
        }
        if (o.Families.Length == 0 || o.Families.Any(f => f is < 0 or > 2)) throw new ArgumentException("부품을 하나 이상 선택하세요.");
        Span([o.Parts[0], o.Parts[1]], 1, 6, "부품 수");
        Span([0, o.DefectRate], 0, 1, "불량 비율");
        Span([0, o.Occlusion], 0, 1, "가림 확률");
        Span(o.SizeError, 3, 12, "치수 오차");
        Span(o.ChipSize, 5, 13, "파손 크기");
        Span(o.Distance, 450, 1200, "촬영 거리");
        Span(o.Tilt, 0, 55, "카메라 기울기");
        Span(o.Light, .2, 3, "조명 세기");
        Span(o.Kelvin, 2700, 7500, "색온도");
        Span(o.Noise, 0, 20, "센서 잡음");
    }

    static PartPose[] PlaceParts(Settings o, ref Rng rng)
    {
        var count = rng.Whole([o.Parts[0], o.Parts[1]]);
        var parts = new List<PartPose>(count);
        for (var i = 0; i < count; i++)
        {
            var family = o.Families[rng.Int(o.Families.Length)];
            var kind = rng.Unit() < o.DefectRate ? 1 + rng.Int(3) : 0;
            var variant = kind == 0 ? 0 : rng.Int(2);
            var amount = kind switch { 2 => rng.Whole(o.SizeError), 3 => rng.Whole(o.ChipSize), _ => 0 };
            var finish = rng.Int(4);
            // A crowded mat ends up with fewer parts rather than intersecting ones.
            for (var tries = 0; tries < 80; tries++)
            {
                double x = rng.Range(-.215, .215), z = rng.Range(-.14, .14);
                if (parts.Any(p => Distance(p.X - x, p.Z - z) < Radius[p.Family] + Radius[family] + .006)) continue;
                parts.Add(new(family, kind, variant, amount, finish, x, z, rng.Range(-Math.PI, Math.PI)));
                break;
            }
        }
        return [.. parts];
    }

    static PropPose[] PlaceProps(Settings o, PartPose[] parts, ref Rng rng)
    {
        var props = new List<PropPose>();
        foreach (var model in (string[])["wrench", "screwdriver"])
        {
            var leaning = rng.Unit() < o.Occlusion;
            for (var tries = 0; tries < 60; tries++)
            {
                var yaw = rng.Range(-Math.PI, Math.PI);
                double dx = Math.Cos(yaw), dz = -Math.Sin(yaw), x, z, pitch = 0;
                PartPose? support = null;
                if (leaning)
                {
                    support = parts[rng.Int(parts.Length)];
                    if (support.Family == 2) continue;
                    // One end on the mat, the shaft resting on the part: the tilt clears its rim and its boss.
                    var run = rng.Range(.092, .122);
                    var f = support.Family;
                    pitch = Math.Max(Math.Atan(Rim[f] / (run - Radius[f])), Math.Atan(BossTop[f] / (run - BossRadius[f])));
                    var side = rng.Range(-.02, .02);
                    x = support.X - dx * run - dz * side;
                    z = support.Z - dz * run + dx * side;
                }
                else
                {
                    x = rng.Range(-.27, .27);
                    z = rng.Range(-.19, .19);
                }
                if (!Clear(x, z, dx, dz, support)) continue;
                props.Add(new(model, x, z, yaw, pitch));
                break;
            }
        }
        for (var i = rng.Int(5); i > 0; i--)
        {
            double x = rng.Range(-.26, .26), z = rng.Range(-.18, .18);
            if (parts.Any(p => Distance(p.X - x, p.Z - z) < Radius[p.Family] + .016)) continue;
            if (props.Any(p => ToSegment(p, x, z) < .034)) continue;
            props.Add(new("bearing", x, z, rng.Range(-Math.PI, Math.PI), 0));
        }
        return [.. props];

        bool Clear(double x, double z, double dx, double dz, PartPose? support)
        {
            for (var t = 0.0; t <= ToolLength; t += .015)
            {
                double px = x + dx * t, pz = z + dz * t;
                if (Math.Abs(px) > .29 || Math.Abs(pz) > .2) return false;
                if (parts.Any(p => !ReferenceEquals(p, support) && Distance(p.X - px, p.Z - pz) < Radius[p.Family] + .02)) return false;
                if (props.Any(p => ToSegment(p, px, pz) < .045)) return false;
            }
            return true;
        }
    }

    static double ToSegment(PropPose p, double x, double z)
    {
        double dx = Math.Cos(p.Yaw), dz = -Math.Sin(p.Yaw);
        var length = p.Model == "bearing" ? 0 : ToolLength;
        var t = Math.Clamp((x - p.X) * dx + (z - p.Z) * dz, 0, length);
        return Distance(x - p.X - dx * t, z - p.Z - dz * t);
    }

    static double Distance(double x, double y) => Math.Sqrt(x * x + y * y);

    static CameraPose Aim(Settings o, PartPose[] parts, ref Rng rng)
    {
        var distance = rng.Range(o.Distance) / 1000;
        var degrees = rng.Range(o.Tilt);
        var turn = rng.Range(-1.0, 1.0);
        double offsetX = rng.Range(-.03, .03), offsetZ = rng.Range(-.03, .03);
        // Consume the same five draws in either mode so changing the camera never changes lighting or noise.
        if (o.FixedCamera is { } fixedCamera) return fixedCamera;
        var tilt = degrees * Math.PI / 180;
        double tx = parts.Average(p => p.X) + offsetX, tz = parts.Average(p => p.Z) + offsetZ;
        // An explicit basis stays defined for a camera looking straight down.
        double s = Math.Sin(turn), c = Math.Cos(turn), st = Math.Sin(tilt), ct = Math.Cos(tilt);
        double[] back = [s * st, ct, c * st], right = [c, 0, -s], up = [-s * ct, st, -c * ct];
        return new([tx + back[0] * distance, back[1] * distance, tz + back[2] * distance], right, up, back, FovY, distance, degrees);
    }

    /// <summary>Tanner Helland's blackbody fit, converted to linear light and normalised to equal luminance.</summary>
    static double[] Blackbody(double kelvin)
    {
        var t = kelvin / 100;
        double[] srgb =
        [
            t <= 66 ? 255 : 329.698727446 * Math.Pow(t - 60, -.1332047592),
            t <= 66 ? 99.4708025861 * Math.Log(t) - 161.1195681661 : 288.1221695283 * Math.Pow(t - 60, -.0755148492),
            t >= 66 ? 255 : 138.5177312231 * Math.Log(t - 10) - 305.0447927307
        ];
        var rgb = Array.ConvertAll(srgb, v => Math.Pow(Math.Clamp(v / 255, 0, 1), 2.2));
        var luminance = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
        return Array.ConvertAll(rgb, v => v / luminance);
    }
}
