using System.Runtime.InteropServices.JavaScript;

public static partial class Host
{
    public static void Main() { }

    [JSExport]
    public static string Runtime() => $".NET {Environment.Version} · WebAssembly";
}
