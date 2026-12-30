internal static unsafe class Annotations
{
    const int MinPartPixels = 80, MinDefectPixels = 12;
    const double MinVisible = .2;

    /// <summary>Derives every label from pixels that survived the depth test, so occluders and background never count.</summary>
    public static Truth Measure(FrameBuffer frame, int[] kinds)
    {
        int width = frame.Width, height = frame.Height;
        var count = kinds.Length;
        Span<int> area = stackalloc int[count], outline = stackalloc int[count], defect = stackalloc int[count];
        var box = new Bounds[count];
        var flaw = new Bounds[count];
        float near = float.MaxValue, far = 0;
        for (var y = 0; y < height; y++)
        {
            var row = (height - 1 - y) * width;
            var surface = frame.Surface + row * 4;
            var outlineA = frame.OutlineA + row * 4;
            var outlineB = frame.OutlineB + row * 4;
            var flaws = frame.Defect + row * 4;
            var mask = frame.Mask + y * width;
            var depth = frame.Depth + y * width * 2;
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
                located ? defect[k] : 0, located && defect[k] > 0 ? flaw[k].ToArray() : null, RunLengths(frame, k + 1, b)));
        }
        if (labels.Count == 0) rejected ??= "화면에 부품 없음";
        return new Truth(rejected, [.. labels], labels.Count == 0 ? 0 : near, far);
    }

    static int[] RunLengths(FrameBuffer frame, int id, Bounds b)
    {
        int width = frame.Width, height = frame.Height;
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
                if ((frame.Mask[y * width + x] == id ? 1 : 0) != inside) Turn(x * height + y);
            // Only a box spanning the full height can continue into the next column.
            if (inside == 1 && !(b.Top == 0 && b.Bottom == height - 1)) Turn(x * height + b.Bottom + 1);
        }
        if (inside == 1 && (b.Right + 1) * height < frame.Pixels) Turn((b.Right + 1) * height);
        counts.Add(frame.Pixels - start);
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
}
