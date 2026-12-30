using System.Runtime.InteropServices;

// A single reusable arena. Keep plane offsets here; JS receives named addresses,
// not a second copy of the packing rules. The two outline passes store four IDs each.
internal sealed unsafe class FrameBuffer
{
    byte* arena;
    public int Width { get; private set; }
    public int Height { get; private set; }
    public int Pixels => Width * Height;
    public float* Surface => (float*)arena;
    public ushort* Light => (ushort*)(arena + Pixels * 16);
    public byte* Defect => arena + Pixels * 24;
    public byte* OutlineA => arena + Pixels * 28;
    public byte* OutlineB => arena + Pixels * 32;
    public byte* Depth => arena + Pixels * 36;
    public byte* Rgb => arena + Pixels * 38;
    public byte* Mask => arena + Pixels * 41;

    public PlaneAddresses Resize(int w, int h)
    {
        if (w is < 16 or > 2048 || h is < 16 or > 2048 || w % 4 != 0) throw new ArgumentException("지원하지 않는 해상도입니다.");
        NativeMemory.AlignedFree(arena);
        (Width, Height) = (w, h);
        arena = (byte*)NativeMemory.AlignedAlloc((nuint)(Pixels * 42), 16);
        return new((uint)Surface, (uint)Light, (uint)Defect, (uint)OutlineA,
            (uint)OutlineB, (uint)Depth, (uint)Rgb, (uint)Mask);
    }
}
