// The sensor response is independent of the scene planner and object labelling.
internal static unsafe class Sensor
{
    static readonly float[] HalfTable = MakeHalfTable();
    static readonly byte[] Tone = MakeTone();
    static readonly float[] Gauss = MakeGauss();

    /// <summary>Turns linear scene light into 8-bit sRGB with lens falloff, shot noise and read noise.</summary>
    public static void Expose(FrameBuffer frame, int seed, int index, int attempt, double noise)
    {
        int width = frame.Width, height = frame.Height;
        var rng = Rng.For((uint)seed, index, attempt, 2);
        var sigma = (float)(noise / 255);
        var floor = sigma * .3f;
        float cx = (width - 1) / 2f, cy = (height - 1) / 2f, corner = 1 / (cx * cx + cy * cy);
        for (var y = 0; y < height; y++)
        {
            var source = frame.Light + (height - 1 - y) * width * 4;
            var target = frame.Rgb + y * width * 3;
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
