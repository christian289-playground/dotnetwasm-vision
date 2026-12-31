using System.Runtime.InteropServices;

// Silk.NET calls OpenGL through function pointers. The WebAssembly build only emits
// interpreter thunks for the native signatures it finds, so every shape is declared here.
internal static class Signatures
{
    private const CallingConvention C = CallingConvention.Cdecl;
    [UnmanagedFunctionPointer(C)] private delegate int I0();
    [UnmanagedFunctionPointer(C)] private delegate int I1(int a);
    [UnmanagedFunctionPointer(C)] private delegate int I2(int a, int b);
    [UnmanagedFunctionPointer(C)] private delegate void V1(int a);
    [UnmanagedFunctionPointer(C)] private delegate void V2(int a, int b);
    [UnmanagedFunctionPointer(C)] private delegate void V3(int a, int b, int c);
    [UnmanagedFunctionPointer(C)] private delegate void V4(int a, int b, int c, int d);
    [UnmanagedFunctionPointer(C)] private delegate void V5(int a, int b, int c, int d, int e);
    [UnmanagedFunctionPointer(C)] private delegate void V6(int a, int b, int c, int d, int e, int f);
    [UnmanagedFunctionPointer(C)] private delegate void V7(int a, int b, int c, int d, int e, int f, int g);
    [UnmanagedFunctionPointer(C)] private delegate void V9(int a, int b, int c, int d, int e, int f, int g, int h, int i);
    [UnmanagedFunctionPointer(C)] private delegate void V10(int a, int b, int c, int d, int e, int f, int g, int h, int i, int j);
    [UnmanagedFunctionPointer(C)] private delegate void F2(float a, float b);
    [UnmanagedFunctionPointer(C)] private delegate void F4(float a, float b, float c, float d);
    [UnmanagedFunctionPointer(C)] private delegate void TexParameter(int a, int b, float c);

    // Naming the types keeps them through trimming.
    public static readonly Type[] All =
    [
        typeof(I0), typeof(I1), typeof(I2), typeof(V1), typeof(V2), typeof(V3), typeof(V4), typeof(V5), typeof(V6), typeof(V7),
        typeof(V9), typeof(V10), typeof(F2), typeof(F4), typeof(TexParameter)
    ];
}
