using System.Numerics;

// Three.js computes in doubles and rounds once, on the way to the GPU. The same precision here
// keeps the two renderers equal down to the pixel.

internal readonly struct Point3(double x, double y, double z)
{
    public readonly double X = x, Y = y, Z = z;

    public static Point3 operator -(Point3 a, Point3 b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
    public static Point3 operator *(Point3 a, double k) => new(a.X * k, a.Y * k, a.Z * k);
    public static implicit operator Vector3(Point3 p) => new((float)p.X, (float)p.Y, (float)p.Z);

    public double Dot(Point3 b) => X * b.X + Y * b.Y + Z * b.Z;
    public double Length => Math.Sqrt(Dot(this));
    public Point3 Unit => Length is > 0 and var length ? this * (1 / length) : this;
}

/// <summary>Affine or projective transform, column by column like the elements of a Three.js matrix.</summary>
internal unsafe struct Matrix
{
    public fixed double E[16];

    public static Matrix operator *(in Matrix a, in Matrix b)
    {
        Matrix product = default;
        for (int column = 0; column < 16; column += 4)
        for (int row = 0; row < 4; row++)
            product.E[column + row] = a.E[row] * b.E[column] + a.E[row + 4] * b.E[column + 1] + a.E[row + 8] * b.E[column + 2] + a.E[row + 12] * b.E[column + 3];
        return product;
    }

    public Point3 Column(int index) => new(E[index * 4], E[index * 4 + 1], E[index * 4 + 2]);

    public Point3 Point(Point3 p) => new(
        E[0] * p.X + E[4] * p.Y + E[8] * p.Z + E[12], E[1] * p.X + E[5] * p.Y + E[9] * p.Z + E[13], E[2] * p.X + E[6] * p.Y + E[10] * p.Z + E[14]);

    public Point3 Direction(Point3 p) => new Point3(
        E[0] * p.X + E[4] * p.Y + E[8] * p.Z, E[1] * p.X + E[5] * p.Y + E[9] * p.Z, E[2] * p.X + E[6] * p.Y + E[10] * p.Z).Unit;

    /// <summary>True when the transform turns a shape into its mirror image.</summary>
    public bool Mirrors => E[0] * (E[5] * E[10] - E[6] * E[9]) - E[4] * (E[1] * E[10] - E[2] * E[9]) + E[8] * (E[1] * E[6] - E[2] * E[5]) < 0;

    public void CopyTo(float* target)
    {
        for (int i = 0; i < 16; i++) target[i] = (float)E[i];
    }

    /// <summary>Writes the matrix that turns normals: the inverse transpose of the upper left 3×3 part.</summary>
    public void CopyNormalTo(float* target)
    {
        double a = E[0], b = E[1], c = E[2], d = E[4], e = E[5], f = E[6], g = E[8], h = E[9], i = E[10];
        double p = i * e - f * h, q = f * g - i * d, r = h * d - e * g, determinant = a * p + b * q + c * r;
        double scale = determinant == 0 ? 0 : 1 / determinant;
        target[0] = (float)(p * scale);
        target[1] = (float)(q * scale);
        target[2] = (float)(r * scale);
        target[3] = (float)((c * h - i * b) * scale);
        target[4] = (float)((i * a - c * g) * scale);
        target[5] = (float)((b * g - h * a) * scale);
        target[6] = (float)((f * b - c * e) * scale);
        target[7] = (float)((c * d - f * a) * scale);
        target[8] = (float)((e * a - b * d) * scale);
    }
}
