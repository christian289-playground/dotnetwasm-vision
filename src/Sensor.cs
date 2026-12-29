using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;

/// <summary>Box is x, y, width, height in pixels from the top left. Counts is the COCO column-major run length.</summary>
public sealed record Label(
    int Id, int Kind, int[] Box, int Area, double Visible, bool Truncated, int DefectPixels, int[]? DefectBox, int[] Counts);
public sealed record Truth(string? Rejected, Label[] Labels, double Near, double Far);

public static unsafe partial class Vision
{
    const int MinPartPixels = 80, MinDefectPixels = 12;
    const double MinVisible = .2;

    static byte* arena;
    static int width, height;
    static readonly float[] HalfTable = MakeHalfTable();
    static readonly byte[] Tone = MakeTone();
    static readonly float[] Gauss = MakeGauss();

    // WebGL reads straight into these planes, widest element first so that each stays aligned:
    // surface RGBA32F (part number, depth) | light RGBA16F | defect, outline A, outline B RGBA8 | depth U16 | rgb | mask
    static int Pixels => width * height;
    static float* Surface => (float*)arena;
    static ushort* Light => (ushort*)(arena + Pixels * 16);
    static byte* Defect => arena + Pixels * 24;
    static byte* Outlines => arena + Pixels * 28;
    static byte* Depth => arena + Pixels * 36;
    static byte* Rgb => arena + Pixels * 38;
    static byte* Mask => arena + Pixels * 41;

    [JSExport]
    public static int Allocate(int w, int h)
    {
        if (w is < 16 or > 2048 || h is < 16 or > 2048 || w % 4 != 0) throw new ArgumentException("지원하지 않는 해상도입니다.");
        NativeMemory.AlignedFree(arena);
        (width, height) = (w, h);
        arena = (byte*)NativeMemory.AlignedAlloc((nuint)(w * h * 42), 16);
        return (int)arena;
    }

    /// <summary>Turns linear scene light into 8-bit sRGB with lens falloff, shot noise and read noise.</summary>
    [JSExport]
    public static void Expose(int seed, int index, int attempt, double noise)
    {
        var rng = Rng.For((uint)seed, index, attempt, 2);
        var sigma = (float)(noise / 255);
        var floor = sigma * .3f;
        float cx = (width - 1) / 2f, cy = (height - 1) / 2f, corner = 1 / (cx * cx + cy * cy);
        for (var y = 0; y < height; y++)
        {
            var source = Light + (height - 1 - y) * width * 4;
            var target = Rgb + y * width * 3;
            for (var x = 0; x < width; x++, source += 4, target += 3)
            {
                var falloff = 1 - .22f * ((x - cx) * (x - cx) + (y - cy) * (y - cy)) * corner;
                var bits = rng.Next();
                for (var c = 0; c < 3; c++)
                {
                    var light = HalfTable[source[c]] * falloff;
                    var spread = floor + sigma * MathF.Sqrt(light);
                    var value = light + spread * Gauss[(int)(bits >> (c * 16)) & 0xFFFF];
                    target[c] = Tone[(int)Math.Clamp(value * 4096, 0, Tone.Length - 1)];
                }
            }
        }
    }

    /// <summary>Derives every label from pixels that survived the depth test, so occluders and background never count.</summary>
    [JSExport]
    public static string Annotate(int[] kinds)
    {
        var count = kinds.Length;
        Span<int> area = stackalloc int[count], outline = stackalloc int[count], defect = stackalloc int[count];
        var box = new Bounds[count];
        var flaw = new Bounds[count];
        float near = float.MaxValue, far = 0;
        for (var y = 0; y < height; y++)
        {
            var row = (height - 1 - y) * width;
            var surface = Surface + row * 4;
            var outlineA = Outlines + row * 4;
            var outlineB = outlineA + Pixels * 4;
            var flaws = Defect + row * 4;
            var mask = Mask + y * width;
            var depth = Depth + y * width * 2;
            for (var x = 0; x < width; x++, surface += 4, outlineA += 4, outlineB += 4, flaws += 4, depth += 2)
            {
                var z = surface[1];
                // PNG stores 16-bit samples big-endian; 0 means nothing was hit.
                var mm = (int)Math.Min(z * 1000 + .5f, 65535);
                depth[0] = (byte)(mm >> 8);
                depth[1] = (byte)mm;
                var id = (int)(surface[0] + .5f);
                mask[x] = (byte)id;
                for (var k = 0; k < count; k++)
                    if ((k < 4 ? outlineA[k] : outlineB[k - 4]) != 0) outline[k]++;
                if (id != 0)
                {
                    area[id - 1]++;
                    box[id - 1].Add(x, y);
                    if (z < near) near = z;
                    if (z > far) far = z;
                }
                if (flaws[0] != 0)
                {
                    defect[flaws[0] - 1]++;
                    flaw[flaws[0] - 1].Add(x, y);
                }
            }
        }

        string? rejected = null;
        var labels = new List<Label>(count);
        for (var k = 0; k < count; k++)
        {
            if (area[k] == 0)
            {
                if (outline[k] > 0) rejected ??= "완전히 가려진 부품";
                continue;
            }
            var visible = Math.Min(1, (double)area[k] / Math.Max(1, outline[k]));
            // A label must be learnable from the picture: no slivers and no defect hidden from the camera.
            if (area[k] < MinPartPixels || visible < MinVisible) rejected ??= "너무 적게 보이는 부품";
            var located = kinds[k] is 1 or 3;
            if (located && defect[k] < MinDefectPixels) rejected ??= "가려진 결함";
            var b = box[k];
            labels.Add(new(k + 1, kinds[k], b.ToArray(), area[k], visible,
                b.Left == 0 || b.Top == 0 || b.Right == width - 1 || b.Bottom == height - 1,
                located ? defect[k] : 0, located && defect[k] > 0 ? flaw[k].ToArray() : null, RunLengths(k + 1, b)));
        }
        if (labels.Count == 0) rejected ??= "화면에 부품 없음";
        return JsonSerializer.Serialize(new Truth(rejected, [.. labels], labels.Count == 0 ? 0 : near, far), Json.Default.Truth);
    }

    static int[] RunLengths(int id, Bounds b)
    {
        var counts = new List<int>();
        int start = 0, inside = 0;
        void Turn(int position)
        {
            counts.Add(position - start);
            start = position;
            inside ^= 1;
        }
        for (var x = b.Left; x <= b.Right; x++)
        {
            for (var y = b.Top; y <= b.Bottom; y++)
                if ((Mask[y * width + x] == id ? 1 : 0) != inside) Turn(x * height + y);
            // Only a box spanning the full height can continue into the next column.
            if (inside == 1 && !(b.Top == 0 && b.Bottom == height - 1)) Turn(x * height + b.Bottom + 1);
        }
        if (inside == 1 && (b.Right + 1) * height < Pixels) Turn((b.Right + 1) * height);
        counts.Add(Pixels - start);
        return [.. counts];
    }

    struct Bounds
    {
        public int Left, Top, Right, Bottom;
        bool seen;
        public void Add(int x, int y)
        {
            if (!seen) (seen, Left, Top, Right) = (true, x, y, x);
            if (x < Left) Left = x;
            if (x > Right) Right = x;
            Bottom = y; // rows arrive in order
        }
        public readonly int[] ToArray() => [Left, Top, Right - Left + 1, Bottom - Top + 1];
    }

    static float[] MakeHalfTable()
    {
        var table = new float[65536];
        for (var i = 0; i < table.Length; i++)
        {
            var value = (float)BitConverter.UInt16BitsToHalf((ushort)i);
            table[i] = float.IsNaN(value) ? 0 : Math.Clamp(value, 0, 64);
        }
        return table;
    }

    // Linear light 0..4 in 1/4096 steps: straight up to 0.7, then a soft shoulder, then the sRGB curve.
    static byte[] MakeTone()
    {
        var table = new byte[16384];
        for (var i = 0; i < table.Length; i++)
        {
            var x = (i + .5) / 4096;
            if (x > .7) x = .7 + .3 * (1 - Math.Exp((.7 - x) / .3));
            var srgb = x <= .0031308 ? 12.92 * x : 1.055 * Math.Pow(x, 1 / 2.4) - .055;
            table[i] = (byte)Math.Round(255 * srgb);
        }
        return table;
    }

    static float[] MakeGauss()
    {
        var rng = new Rng(20260417);
        var table = new float[65536];
        for (var i = 0; i < table.Length; i += 2)
        {
            var radius = Math.Sqrt(-2 * Math.Log(1 - rng.Unit()));
            var angle = 2 * Math.PI * rng.Unit();
            table[i] = (float)(radius * Math.Cos(angle));
            table[i + 1] = (float)(radius * Math.Sin(angle));
        }
        return table;
    }
}
